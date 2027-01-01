import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function itemIsPresent(item) {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

/**
 * Independently replays a mixed sequence by rebuilding a fresh Map and calling
 * calculateLoadScore directly at every step.
 */
function referenceSequence(input) {
  const map = new Map();
  for (const entry of input.items) {
    const cloned = { ...entry.item };
    map.set(entry.key, {
      ...cloned,
      ...(cloned.resident && cloned.residentTokens === undefined
        ? { residentTokens: itemIsPresent(cloned) ? cloned.tokens : 0 }
        : {}),
    });
  }

  const initial = calculateLoadScore({
    ...input.initial,
    items: [...map.values()],
  });
  const steps = [];

  for (let i = 0; i < input.batches.length; i += 1) {
    const batch = input.batches[i];
    for (const entry of batch.additions ?? []) {
      map.set(entry.key, {
        ...entry.item,
        resident: false,
        residentTokens: undefined,
      });
    }
    for (const entry of batch.changes ?? []) {
      const current = map.get(entry.key);
      map.set(entry.key, {
        ...entry.item,
        inContext: entry.item.inContext ?? current.inContext,
        definitionInContext:
          entry.item.definitionInContext ?? current.definitionInContext,
        resident: current.resident,
        residentTokens: current.residentTokens,
      });
    }
    for (const key of batch.removals ?? []) {
      const current = map.get(key);
      map.set(key, {
        ...current,
        loaded: false,
        ...(itemIsPresent(current) ? { inContext: true } : {}),
      });
    }
    for (const key of batch.clears ?? []) {
      const current = map.get(key);
      map.set(key, {
        ...current,
        loaded: false,
        inContext: false,
      });
    }
    steps.push({
      step: i + 1,
      score: calculateLoadScore({
        ...input.initial,
        items: [...map.values()],
      }),
    });
  }
  return { initial, steps };
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test("matches independently rebuilt calculateLoadScore for all five documented examples", () => {
  const examples = [
    { initial: { totalContext: 1_000_000 }, tokens: 900, expected: "14.5" },
    { initial: { totalContext: 200_000 }, tokens: 300, expected: "17.5" },
    { initial: { totalContext: 200_000 }, tokens: 900, expected: "32.5" },
    { initial: { totalContext: 32_000 }, tokens: 300, expected: "56.9" },
    { initial: { freeContext: 60_000 }, tokens: 900, expected: "85" },
  ];

  for (const example of examples) {
    const input = {
      initial: example.initial,
      items: Array.from({ length: 10 }, (_, i) => ({
        key: `init-${i}`,
        item: i % 2 === 0 ? tool(example.tokens) : skill(example.tokens),
      })),
      batches: [
        {
          additions: Array.from({ length: 10 }, (_, i) => ({
            key: `add-${i}`,
            item: i % 2 === 0 ? tool(example.tokens) : skill(example.tokens),
          })),
        },
        {
          additions: [
            {
              key: "hidden-tool",
              item: tool(example.tokens, { definitionInContext: false }),
            },
          ],
        },
        { removals: ["add-0"] },
        { clears: ["add-0"] },
        {
          changes: [
            {
              key: "hidden-tool",
              item: tool(example.tokens, { definitionInContext: true }),
            },
          ],
        },
      ],
    };

    const actual = calculateLoadScoreMixedSequence(input);
    const expected = referenceSequence(input);

    assert.equal(actual.steps[0].score.display, example.expected);
    assert.deepEqual(actual.initial, expected.initial);
    for (let i = 0; i < expected.steps.length; i += 1) {
      assert.deepEqual(actual.steps[i].score, expected.steps[i].score);
    }
  }
});

test("retains initial resident contribution exactly once across growth, unload, clear, and redisclosure", () => {
  const input = {
    initial: {
      freeContext: 26_000,
      residentCount: 10,
      residentTokens: 3_000,
    },
    items: [
      ...Array.from({ length: 8 }, (_, i) => ({
        key: `res-${i}`,
        item: tool(300, { resident: true }),
      })),
      {
        key: "res-explicit",
        item: tool(400, { resident: true, residentTokens: 300 }),
      },
      {
        key: "res-last",
        item: skill(300, { resident: true }),
      },
      {
        key: "res-absent",
        item: tool(700, { resident: true, loaded: false, inContext: false }),
      },
      {
        key: "res-hidden",
        item: tool(500, { resident: true, definitionInContext: false }),
      },
    ],
    batches: [
      // Growth: adjust explicit resident item size and add new item.
      {
        additions: [{ key: "extra", item: tool(600) }],
        changes: [{ key: "res-explicit", item: tool(300) }],
      },
      // Unload keeps text in context and keeps resident capacity once.
      { removals: ["res-0", "extra"] },
      // Clear removes count and occupied tokens while preserving initial resident capacity.
      { clears: ["res-0", "res-last", "extra"] },
      // Redisclosure restores items without double-counting initial resident capacity.
      {
        changes: [
          { key: "res-0", item: tool(450, { inContext: true }) },
          { key: "res-absent", item: tool(700, { inContext: true }) },
          {
            key: "res-hidden",
            item: tool(500, { definitionInContext: true }),
          },
        ],
      },
      // Hide definition again.
      {
        changes: [
          {
            key: "res-hidden",
            item: tool(500, { definitionInContext: false }),
          },
        ],
      },
    ],
  };

  const actual = calculateLoadScoreMixedSequence(input);
  const expected = referenceSequence(input);

  assert.deepEqual(actual.initial, expected.initial);
  assert.equal(actual.initial.contextCapacity, 32_000);
  // After growth: 10 omitted + 10 listed = 20 resident + 1 extra = 21 items.
  for (let i = 0; i < expected.steps.length; i += 1) {
    assert.deepEqual(actual.steps[i].score, expected.steps[i].score);
    assert.equal(actual.steps[i].score.contextCapacity, 32_000);
  }
  // Confirm initial 56.9 slow-down example with exact 20 tools of 300 tokens.
  const exact569 = calculateLoadScoreMixedSequence({
    initial: { freeContext: 26_000, residentCount: 10, residentTokens: 3_000 },
    items: Array.from({ length: 10 }, (_, i) => ({
      key: `r${i}`,
      item: tool(300, { resident: true }),
    })),
    batches: [{ removals: ["r0"] }, { clears: ["r0"] }],
  });
  assert.equal(exact569.initial.itemCount, 20);
  assert.equal(exact569.initial.tokensUsed, 6_000);
  assert.equal(exact569.initial.contextCapacity, 32_000);
  assert.equal(exact569.initial.display, "56.9");
  assert.equal(exact569.initial.level, "slow-down");
  assert.equal(exact569.steps[0].score.display, "56.9");
  assert.equal(exact569.steps[1].score.itemCount, 19);
  assert.equal(exact569.steps[1].score.tokensUsed, 5_700);
  assert.equal(exact569.steps[1].score.contextCapacity, 32_000);
});

test("handles zero and unknown capacity and different initial multipliers", () => {
  const scenarios = [
    { initial: { totalContext: 0 } },
    { initial: { freeContext: 0 } },
    { initial: {} },
    { initial: { totalContext: 100_000, multiplier: 0 } },
    { initial: { totalContext: 100_000, multiplier: 2.5 } },
    { initial: { freeContext: 80_000, multiplier: 5 } },
    { initial: { totalContext: 100_000, multiplier: 10 } },
  ];

  for (const scenario of scenarios) {
    const input = {
      initial: scenario.initial,
      items: [
        { key: "a", item: tool(2_000, { resident: true }) },
        { key: "b", item: skill(1_000) },
      ],
      batches: [
        { additions: [{ key: "c", item: tool(3_000) }] },
        { changes: [{ key: "b", item: skill(4_000) }] },
        { removals: ["a"] },
        { clears: ["a", "c"] },
      ],
    };

    const actual = calculateLoadScoreMixedSequence(input);
    const expected = referenceSequence(input);

    assert.deepEqual(actual.initial, expected.initial);
    for (let i = 0; i < expected.steps.length; i += 1) {
      assert.deepEqual(actual.steps[i].score, expected.steps[i].score);
    }
  }
});

test("reports half-up level crossings in both directions", () => {
  const input = {
    initial: { totalContext: 100_000 },
    items: [{ key: "base", item: tool(9_779) }],
    batches: [
      { additions: [{ key: "warn", item: tool(16) }] },
      { additions: [{ key: "slow", item: tool(9_795) }] },
      { additions: [{ key: "strong", item: tool(9_800) }] },
      { clears: ["strong"] },
      { clears: ["slow"] },
      { clears: ["warn"] },
    ],
  };

  const actual = calculateLoadScoreMixedSequence(input);
  const expected = referenceSequence(input);

  for (let i = 0; i < expected.steps.length; i += 1) {
    assert.deepEqual(actual.steps[i].score, expected.steps[i].score);
  }
  assert.deepEqual(actual.steps[0].crossings, {
    upward: ["warning"],
    downward: [],
  });
  assert.deepEqual(actual.steps[1].crossings, {
    upward: ["slow-down"],
    downward: [],
  });
  assert.deepEqual(actual.steps[2].crossings, {
    upward: ["strong-warning"],
    downward: [],
  });
  assert.deepEqual(actual.steps[3].crossings, {
    upward: [],
    downward: ["strong-warning"],
  });
  assert.deepEqual(actual.steps[4].crossings, {
    upward: [],
    downward: ["slow-down"],
  });
  assert.deepEqual(actual.steps[5].crossings, {
    upward: [],
    downward: ["warning"],
  });
});

test("falls back to full scoring for fractional tokens, unsafe sums, and non-integer measurements", () => {
  const fractionalMidSequence = {
    initial: { freeContext: 10_000 },
    items: [
      { key: "r", item: tool(100, { resident: true }) },
      { key: "a", item: tool(200) },
    ],
    batches: [
      { changes: [{ key: "a", item: tool(200.5) }] },
      { additions: [{ key: "b", item: tool(0.25) }] },
      { clears: ["r"] },
      { changes: [{ key: "r", item: tool(50.75, { inContext: true }) }] },
    ],
  };

  const unsafeSum = {
    initial: { totalContext: 10_000 },
    items: [{ key: "big", item: tool(Number.MAX_SAFE_INTEGER) }],
    batches: [
      { additions: [{ key: "one", item: tool(1) }] },
      { clears: ["one"] },
    ],
  };

  const nonIntegerMeasurement = {
    initial: { freeContext: 10_000.5, residentCount: 1, residentTokens: 100.5 },
    items: [{ key: "x", item: tool(200) }],
    batches: [
      { additions: [{ key: "y", item: tool(300) }] },
      { clears: ["x"] },
    ],
  };

  for (const input of [
    fractionalMidSequence,
    unsafeSum,
    nonIntegerMeasurement,
  ]) {
    const actual = calculateLoadScoreMixedSequence(input);
    const expected = referenceSequence(input);
    assert.deepEqual(actual.initial, expected.initial);
    for (let i = 0; i < expected.steps.length; i += 1) {
      assert.deepEqual(actual.steps[i].score, expected.steps[i].score);
    }
  }
});

test("uses deterministic O(1) map traversal work per single-edit batch on a large set", () => {
  const itemCount = 2_000;
  const editCount = 500;
  const items = Array.from({ length: itemCount }, (_, i) => ({
    key: `k-${i}`,
    item: tool(100, { resident: i < 50 }),
  }));
  const batches = Array.from({ length: editCount }, (_, i) => ({
    changes: [{ key: `k-${i % itemCount}`, item: tool(100 + (i % 7) * 10) }],
  }));
  const input = {
    initial: { freeContext: 500_000, residentCount: 10, residentTokens: 1_000 },
    items,
    batches,
  };

  const origValues = Map.prototype.values;
  const origEntries = Map.prototype.entries;
  const origIterator = Map.prototype[Symbol.iterator];
  const origForEach = Map.prototype.forEach;

  let mapValuesCalls = 0;
  let mapEntriesCalls = 0;
  let mapIteratorCalls = 0;
  let mapForEachCalls = 0;

  Map.prototype.values = function () {
    mapValuesCalls += 1;
    return origValues.call(this);
  };
  Map.prototype.entries = function () {
    mapEntriesCalls += 1;
    return origEntries.call(this);
  };
  Map.prototype[Symbol.iterator] = function () {
    mapIteratorCalls += 1;
    return origIterator.call(this);
  };
  Map.prototype.forEach = function (...args) {
    mapForEachCalls += 1;
    return origForEach.apply(this, args);
  };

  let actual;
  try {
    actual = calculateLoadScoreMixedSequence(input);
  } finally {
    Map.prototype.values = origValues;
    Map.prototype.entries = origEntries;
    Map.prototype[Symbol.iterator] = origIterator;
    Map.prototype.forEach = origForEach;
  }

  // Only the initial score traverses the map; none of the 500 batches copy or rescan it.
  assert.equal(mapValuesCalls, 1);
  assert.equal(mapEntriesCalls, 0);
  assert.equal(mapIteratorCalls, 0);
  assert.equal(mapForEachCalls, 0);

  assert.equal(actual.steps.length, editCount);
  assert.equal(actual.initial.itemCount, itemCount + 10);
  assert.equal(actual.initial.contextCapacity, 500_000 + 1_000 + 50 * 100);
  // Spot-check the final step against an independent calculateLoadScore call.
  const finalItems = items.map((entry, idx) => {
    const tokens = idx < editCount ? 100 + (idx % 7) * 10 : 100;
    return idx < 50
      ? tool(tokens, { resident: true, residentTokens: 100 })
      : tool(tokens);
  });
  assert.deepEqual(
    actual.steps[editCount - 1].score,
    calculateLoadScore({
      ...input.initial,
      items: finalItems,
    }),
  );
});

test("preserves errors and input immutability", () => {
  const validInput = deepFreeze({
    initial: { freeContext: 10_000, residentCount: 1, residentTokens: 500 },
    items: [
      { key: "r", item: tool(500, { resident: true }) },
      { key: "a", item: tool(300) },
    ],
    batches: [
      { additions: [{ key: "b", item: tool(200) }] },
      { removals: ["a"] },
      { clears: ["a"] },
    ],
  });

  const result = calculateLoadScoreMixedSequence(validInput);
  assert.equal(result.steps.length, 3);

  // Duplicate key in batch.
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [{ key: "a", item: tool(100) }],
        batches: [
          {
            additions: [{ key: "b", item: tool(50) }],
            changes: [{ key: "b", item: tool(60) }],
          },
        ],
      }),
    /duplicate edit/,
  );

  // Unknown key in batch after a valid addition.
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [{ key: "a", item: tool(100) }],
        batches: [
          {
            additions: [{ key: "b", item: tool(50) }],
            clears: ["missing"],
          },
        ],
      }),
    /unknown key/,
  );

  // Invalid token value throws canonical RangeError.
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [{ key: "a", item: tool(100) }],
        batches: [{ changes: [{ key: "a", item: tool(-5) }] }],
      }),
    /finite non-negative/,
  );

  // Mismatched residentCount / residentTokens.
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { freeContext: 10_000, residentCount: 2 },
        items: [],
        batches: [],
      }),
    /must be given together/,
  );

  // Non-zero residentTokens with zero residentCount.
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { freeContext: 10_000, residentCount: 0, residentTokens: 10 },
        items: [],
        batches: [],
      }),
    /must be zero/,
  );

  // Missing array slot in batches.
  const sparseBatches = [];
  sparseBatches[1] = {};
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [],
        batches: sparseBatches,
      }),
    /batches\[0\] is missing/,
  );

  // Invalid item kind and loaded type.
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [
          { key: "bad", item: { kind: "other", tokens: 1, loaded: true } },
        ],
        batches: [],
      }),
    /kind must be skill or tool/,
  );
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [
          { key: "bad", item: { kind: "tool", tokens: 1, loaded: "yes" } },
        ],
        batches: [],
      }),
    /loaded must be a boolean/,
  );
});
