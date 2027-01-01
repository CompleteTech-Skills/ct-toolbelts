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

test("replays additions, changes, removals, and clears atomically by key", () => {
  const result = calculateLoadScoreMixedSequence({
    initial: { freeContext: 10_000 },
    items: [
      { key: "resident", item: tool(900, { resident: true }) },
      { key: "retained", item: tool(400, { loaded: false, inContext: true }) },
    ],
    batches: [
      { additions: [{ key: "new", item: tool(500) }] },
      { changes: [{ key: "resident", item: tool(300) }], removals: ["new"] },
      { clears: ["retained", "new"] },
    ],
  });

  assert.equal(result.initial.itemCount, 2);
  assert.equal(result.steps[0].score.itemCount, 3);
  assert.equal(result.steps[1].score.itemCount, 3);
  assert.equal(result.steps[1].score.tokensUsed, 1_200);
  assert.equal(result.steps[1].score.contextCapacity, 10_900);
  assert.equal(result.steps[2].score.itemCount, 1);
  assert.equal(result.steps[2].score.tokensUsed, 300);
  assert.equal(result.steps[2].score.contextCapacity, 10_900);
});

test("matches the five documented starting examples and preserves one measurement", () => {
  const cases = [
    { capacity: 1_000_000, tokens: 900, expected: "14.5" },
    { capacity: 200_000, tokens: 300, expected: "17.5" },
    { capacity: 200_000, tokens: 900, expected: "32.5" },
    { capacity: 32_000, tokens: 300, expected: "56.9" },
    { freeContext: 60_000, tokens: 900, expected: "85" },
  ];

  for (const example of cases) {
    const result = calculateLoadScoreMixedSequence({
      initial: {
        totalContext: example.capacity,
        freeContext: example.freeContext,
      },
      items: [],
      batches: [
        {
          additions: Array.from({ length: 20 }, (_, i) => ({
            key: `k${i}`,
            item: tool(example.tokens),
          })),
        },
      ],
    });
    assert.equal(result.steps[0].score.display, example.expected);
    assert.deepEqual(
      result.steps[0].score,
      calculateLoadScore({
        items: Array.from({ length: 20 }, () =>
          tool(example.tokens, { resident: false }),
        ),
        totalContext: example.capacity,
        freeContext: example.freeContext,
      }),
    );
  }
});

test("reports crossings in both directions at displayed half-up boundaries", () => {
  const result = calculateLoadScoreMixedSequence({
    initial: { totalContext: 100_000 },
    items: [{ key: "base", item: tool(9_779) }],
    batches: [
      { additions: [{ key: "cross", item: tool(16) }] },
      { clears: ["cross"] },
    ],
  });

  assert.equal(result.steps[0].score.display, "25.5");
  assert.deepEqual(result.steps[0].crossings, {
    upward: ["warning"],
    downward: [],
  });
  assert.equal(result.steps[1].score.display, "24.9");
  assert.deepEqual(result.steps[1].crossings, {
    upward: [],
    downward: ["warning"],
  });
});

test("rejects duplicate keys and supports reversed additions in later batches", () => {
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 10_000 },
        items: [],
        batches: [
          {
            additions: [
              { key: "same", item: tool(1) },
              { key: "same", item: tool(2) },
            ],
          },
        ],
      }),
    /duplicate (edit|key)/,
  );

  const result = calculateLoadScoreMixedSequence({
    initial: { totalContext: 10_000 },
    items: [],
    batches: [
      { additions: [{ key: "x", item: tool(500) }] },
      { clears: ["x"] },
      { additions: [{ key: "y", item: tool(500) }] },
    ],
  });
  assert.equal(result.steps[0].score.tokensUsed, 500);
  assert.equal(result.steps[1].score.tokensUsed, 0);
  assert.equal(result.steps[2].score.tokensUsed, 500);
});

test("handles unknown capacity, key reuse after removal, and invalid edits", () => {
  const unknown = calculateLoadScoreMixedSequence({
    initial: {},
    items: [],
    batches: [
      {
        additions: [
          { key: "x", item: tool(20, { definitionInContext: false }) },
        ],
      },
    ],
  });
  assert.equal(unknown.steps[0].score.display, "unknown");
  assert.deepEqual(unknown.steps[0].crossings, { upward: [], downward: [] });

  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 1_000 },
        items: [],
        batches: [{ changes: [{ key: "missing", item: tool(2) }] }],
      }),
    /unknown key/,
  );
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 1_000 },
        items: [{ key: "x", item: tool(2) }],
        batches: [{ additions: [{ key: "x", item: tool(3) }] }],
      }),
    /duplicate key/,
  );
  assert.throws(
    () =>
      calculateLoadScoreMixedSequence({
        initial: { totalContext: 1_000 },
        items: [{ key: "x", item: tool(2) }],
        batches: [{ changes: [{ key: "x", item: tool(-1) }] }],
      }),
    /finite non-negative/,
  );
});

test("preserves context state when a retained item changes size", () => {
  const afterRemoval = calculateLoadScoreMixedSequence({
    initial: { totalContext: 10_000 },
    items: [{ key: "a", item: tool(400) }],
    batches: [
      { removals: ["a"] },
      { changes: [{ key: "a", item: tool(500, { loaded: false }) }] },
    ],
  });
  assert.equal(afterRemoval.steps[0].score.itemCount, 1);
  assert.equal(afterRemoval.steps[0].score.tokensUsed, 400);
  assert.equal(afterRemoval.steps[1].score.itemCount, 1);
  assert.equal(afterRemoval.steps[1].score.tokensUsed, 500);

  const afterClear = calculateLoadScoreMixedSequence({
    initial: { freeContext: 10_000 },
    items: [{ key: "r", item: tool(400, { resident: true }) }],
    batches: [{ clears: ["r"] }, { changes: [{ key: "r", item: tool(500) }] }],
  });
  assert.equal(afterClear.steps[0].score.itemCount, 0);
  assert.equal(afterClear.steps[0].score.tokensUsed, 0);
  assert.equal(afterClear.steps[1].score.itemCount, 0);
  assert.equal(afterClear.steps[1].score.tokensUsed, 0);
  assert.equal(afterClear.steps[1].score.contextCapacity, 10_400);

  const explicitRestore = calculateLoadScoreMixedSequence({
    initial: { totalContext: 10_000 },
    items: [{ key: "restored", item: tool(400) }],
    batches: [
      { clears: ["restored"] },
      {
        changes: [
          {
            key: "restored",
            item: tool(500, { inContext: true }),
          },
        ],
      },
    ],
  });
  assert.equal(explicitRestore.steps[1].score.itemCount, 1);
  assert.equal(explicitRestore.steps[1].score.tokensUsed, 500);

  const hiddenDefinition = calculateLoadScoreMixedSequence({
    initial: { totalContext: 10_000 },
    items: [
      {
        key: "hidden",
        item: tool(400, { definitionInContext: false }),
      },
    ],
    batches: [
      {
        changes: [
          {
            key: "hidden",
            item: { kind: "tool", tokens: 460, loaded: true },
          },
        ],
      },
    ],
  });
  assert.equal(hiddenDefinition.steps[0].score.itemCount, 0);
  assert.equal(hiddenDefinition.steps[0].score.tokensUsed, 0);

  const explicitlyShownDefinition = calculateLoadScoreMixedSequence({
    initial: { totalContext: 10_000 },
    items: [
      {
        key: "hidden",
        item: tool(400, { definitionInContext: false }),
      },
    ],
    batches: [
      {
        changes: [
          {
            key: "hidden",
            item: tool(460, { definitionInContext: true }),
          },
        ],
      },
    ],
  });
  assert.equal(explicitlyShownDefinition.steps[0].score.itemCount, 1);
  assert.equal(explicitlyShownDefinition.steps[0].score.tokensUsed, 460);
});

test("freezes only resident tokens present at the initial measurement", () => {
  for (const [resident, shown] of [
    [
      tool(400, { resident: true, loaded: false, inContext: false }),
      tool(460, { resident: true, inContext: true }),
    ],
    [
      tool(400, { resident: true, definitionInContext: false }),
      tool(460, { resident: true, definitionInContext: true }),
    ],
  ]) {
    const added = tool(1_000);
    const result = calculateLoadScoreMixedSequence({
      initial: { freeContext: 10_000 },
      items: [{ key: "resident", item: resident }],
      batches: [
        { additions: [{ key: "new", item: added }] },
        { changes: [{ key: "resident", item: shown }] },
      ],
    });
    assert.deepEqual(
      result.steps[0].score,
      calculateLoadScore({ freeContext: 10_000, items: [resident, added] }),
    );
    assert.equal(result.steps[0].score.contextCapacity, 10_000);
    assert.equal(result.steps[0].score.itemCount, 1);
    assert.equal(result.steps[1].score.contextCapacity, 10_000);
    assert.equal(result.steps[1].score.itemCount, 2);
    assert.equal(result.steps[1].score.tokensUsed, 1_460);
  }
});

test("removing an item that was already absent does not add its text", () => {
  const result = calculateLoadScoreMixedSequence({
    initial: { totalContext: 10_000 },
    items: [{ key: "absent", item: tool(900, { loaded: false }) }],
    batches: [{ removals: ["absent"] }],
  });
  assert.equal(result.initial.itemCount, 0);
  assert.equal(result.initial.tokensUsed, 0);
  assert.equal(result.steps[0].score.itemCount, 0);
  assert.equal(result.steps[0].score.tokensUsed, 0);
});
