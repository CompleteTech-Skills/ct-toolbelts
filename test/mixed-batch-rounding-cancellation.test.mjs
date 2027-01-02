import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

const CAPACITY = 100_000n;
const MULTIPLIER = 5n;
const ITEM_COUNT = 10;

function roundHalfUpTenths(numerator, denominator) {
  return (20n * numerator + denominator) / (2n * denominator);
}

function exactTenths(
  count,
  tokens,
  capacity = CAPACITY,
  multiplier = MULTIPLIER,
) {
  const numerator =
    BigInt(count) * capacity + 100n * multiplier * BigInt(tokens);
  const denominator = 2n * capacity;
  return Number(roundHalfUpTenths(numerator, denominator));
}

function expectedRowSumTenths(
  items,
  capacity = CAPACITY,
  multiplier = MULTIPLIER,
) {
  let total = 0;
  for (const item of items) {
    if (
      item.inContext === false ||
      !(item.loaded || item.resident || item.inContext) ||
      (item.kind === "tool" && item.definitionInContext === false)
    ) {
      continue;
    }
    total += exactTenths(1, item.tokens, capacity, multiplier);
  }
  return total;
}

function formatTenths(tenths) {
  const whole = Math.floor(tenths / 10);
  const fractional = tenths % 10;
  return fractional === 0 ? `${whole}` : `${whole}.${fractional}`;
}

function expectedLevel(tenths) {
  if (tenths >= 750) return "strong-warning";
  if (tenths >= 500) return "slow-down";
  if (tenths >= 250) return "warning";
  return "good";
}

function tool(tokens, extra = {}) {
  return {
    kind: "tool",
    tokens,
    loaded: true,
    definitionInContext: true,
    ...extra,
  };
}

function buildKeyedDistribution(tokenList, residentFlags = []) {
  return tokenList.map((tokens, index) => ({
    key: `k${index}`,
    item: tool(tokens, residentFlags[index] ? { resident: true } : {}),
  }));
}

function applyBatchToMap(items, batch) {
  const next = new Map(items);
  for (const entry of batch.additions ?? []) {
    next.set(entry.key, { ...entry.item, resident: false });
  }
  for (const entry of batch.changes ?? []) {
    const current = next.get(entry.key);
    next.set(entry.key, {
      ...entry.item,
      inContext: entry.item.inContext ?? current.inContext,
      definitionInContext:
        entry.item.definitionInContext ?? current.definitionInContext,
      resident: current.resident,
      residentTokens: current.residentTokens,
    });
  }
  for (const key of batch.removals ?? []) {
    const current = next.get(key);
    next.set(key, { ...current, loaded: false, inContext: true });
  }
  for (const key of batch.clears ?? []) {
    const current = next.get(key);
    next.set(key, { ...current, loaded: false, inContext: false });
  }
  return next;
}

function assertStepResiduals(measurement, itemsMap, expectedAuthTenths) {
  const items = [...itemsMap.values()];
  const expectedRows = expectedRowSumTenths(items);
  const actual = calculateScoreRoundingResiduals({ ...measurement, items });
  assert.deepEqual(actual, {
    roundedRowsTenths: expectedRows,
    authoritativeTotalTenths: expectedAuthTenths,
    differenceTenths: expectedRows - expectedAuthTenths,
  });
  return actual;
}

// With capacity = 100_000, multiplier = 5, count = 10:
//   raw = (10 + tokens / 200) / 2 = 5 + tokens / 400
//   tenths = 50 + tokens / 40
// A single row's half-up transition sits at tokens === 20 (mod 40).
// Nine rows at 20 (mod 40) round up (+0.5 each) while nine rows at 19 (mod 40)
// round down (-0.475 each), giving opposite residuals for identical totals.
const THRESHOLD_CASES = [
  {
    threshold: 25,
    belowTotal: 7_979,
    atTotal: 7_980,
    belowLevel: "good",
    atLevel: "warning",
    crossing: "warning",
    positiveBase: 780, // 780 % 40 === 20 -> rounds up (+0.5 tenths/row)
    negativeBase: 779, // 779 % 40 === 19 -> rounds down (-0.475 tenths/row)
  },
  {
    threshold: 50,
    belowTotal: 17_979,
    atTotal: 17_980,
    belowLevel: "warning",
    atLevel: "slow-down",
    crossing: "slow-down",
    positiveBase: 1_780, // 1780 % 40 === 20
    negativeBase: 1_779, // 1779 % 40 === 19
  },
  {
    threshold: 75,
    belowTotal: 27_979,
    atTotal: 27_980,
    belowLevel: "slow-down",
    atLevel: "strong-warning",
    crossing: "strong-warning",
    positiveBase: 2_780, // 2780 % 40 === 20
    negativeBase: 2_779, // 2779 % 40 === 19
  },
];

function splitTen(base, total) {
  return [...Array(9).fill(base), total - 9 * base];
}

test("opposite row rounding residuals cannot create warnings just below 25, 50, and 75", () => {
  for (const scenario of THRESHOLD_CASES) {
    const posTokens = splitTen(scenario.positiveBase, scenario.belowTotal);
    const negTokens = splitTen(scenario.negativeBase, scenario.belowTotal);
    const residentTokens = posTokens[0] + posTokens[1];
    const measurement = { freeContext: Number(CAPACITY) - residentTokens };
    const residentFlags = [true, true];

    const initialItems = buildKeyedDistribution(posTokens, residentFlags);
    const batches = [
      // Step 1: identical total tokens & count, opposite row rounding errors.
      {
        changes: negTokens.map((tokens, index) => ({
          key: `k${index}`,
          item: tool(tokens),
        })),
      },
      // Step 2: retained unload keeps text in context and score unchanged.
      { removals: ["k9"] },
      // Step 3: hidden code-mode tool definition is excluded from score.
      {
        additions: [
          {
            key: "hidden-tool",
            item: tool(5_000, { definitionInContext: false }),
          },
        ],
      },
      // Step 4: edit one definition by +1 token to cross the half-up transition.
      {
        changes: [
          {
            key: "k9",
            item: tool(negTokens[9] + 1, { inContext: true }),
          },
        ],
      },
      // Step 5: reverse that edit back below the half-up transition.
      {
        changes: [
          {
            key: "k9",
            item: tool(negTokens[9], { inContext: true }),
          },
        ],
      },
    ];

    const result = calculateLoadScoreMixedSequence({
      initial: measurement,
      items: initialItems,
      batches,
    });

    const belowTenths = exactTenths(ITEM_COUNT, scenario.belowTotal);
    const atTenths = exactTenths(ITEM_COUNT, scenario.atTotal);
    assert.equal(belowTenths, scenario.threshold * 10 - 1);
    assert.equal(atTenths, scenario.threshold * 10);

    // Track state independently to cross-check residuals at every step.
    const state = new Map(
      initialItems.map(({ key, item }) => [
        key,
        item.resident ? { ...item, residentTokens: item.tokens } : { ...item },
      ]),
    );

    assert.equal(result.initial.itemCount, ITEM_COUNT);
    assert.equal(result.initial.tokensUsed, scenario.belowTotal);
    assert.equal(result.initial.contextCapacity, Number(CAPACITY));
    assert.equal(result.initial.display, formatTenths(belowTenths));
    assert.equal(result.initial.level, scenario.belowLevel);
    const initialResidual = assertStepResiduals(
      measurement,
      state,
      belowTenths,
    );
    assert.ok(
      initialResidual.roundedRowsTenths >= scenario.threshold * 10,
      `expected rounded rows (${initialResidual.roundedRowsTenths}) to overshoot threshold ${scenario.threshold * 10}`,
    );
    assert.ok(initialResidual.differenceTenths > 0);

    const expectedSteps = [
      {
        tokens: scenario.belowTotal,
        tenths: belowTenths,
        level: scenario.belowLevel,
        crossings: { upward: [], downward: [] },
      },
      {
        tokens: scenario.belowTotal,
        tenths: belowTenths,
        level: scenario.belowLevel,
        crossings: { upward: [], downward: [] },
      },
      {
        tokens: scenario.belowTotal,
        tenths: belowTenths,
        level: scenario.belowLevel,
        crossings: { upward: [], downward: [] },
      },
      {
        tokens: scenario.atTotal,
        tenths: atTenths,
        level: scenario.atLevel,
        crossings: { upward: [scenario.crossing], downward: [] },
      },
      {
        tokens: scenario.belowTotal,
        tenths: belowTenths,
        level: scenario.belowLevel,
        crossings: { upward: [], downward: [scenario.crossing] },
      },
    ];

    let stepState = state;
    for (let i = 0; i < batches.length; i += 1) {
      stepState = applyBatchToMap(stepState, batches[i]);
      const step = result.steps[i];
      const expected = expectedSteps[i];

      assert.equal(step.step, i + 1);
      assert.equal(step.score.itemCount, ITEM_COUNT);
      assert.equal(step.score.tokensUsed, expected.tokens);
      assert.equal(step.score.contextCapacity, Number(CAPACITY));
      assert.equal(step.score.display, formatTenths(expected.tenths));
      assert.equal(step.score.level, expected.level);
      assert.equal(expectedLevel(expected.tenths), expected.level);
      assert.deepEqual(step.crossings, expected.crossings);

      const residual = assertStepResiduals(
        measurement,
        stepState,
        expected.tenths,
      );
      if (i === 0) {
        assert.ok(residual.differenceTenths < 0);
      }
    }
  }
});

test("opposite row rounding residuals at exact half-up transitions stay flat until moved and reversed", () => {
  for (const scenario of THRESHOLD_CASES) {
    const posTokens = splitTen(scenario.positiveBase, scenario.atTotal);
    const negTokens = splitTen(scenario.negativeBase, scenario.atTotal);
    const residentTokens = posTokens[0] + posTokens[1];
    const measurement = { freeContext: Number(CAPACITY) - residentTokens };
    const initialItems = buildKeyedDistribution(posTokens, [true, true]);

    const batches = [
      // Opposite row rounding errors with identical total tokens & count.
      {
        changes: negTokens.map((tokens, index) => ({
          key: `k${index}`,
          item: tool(tokens),
        })),
      },
      // Drop by 1 token to cross downward.
      { changes: [{ key: "k9", item: tool(negTokens[9] - 1) }] },
      // Reverse back to exact transition to cross upward again.
      { changes: [{ key: "k9", item: tool(negTokens[9]) }] },
    ];

    const result = calculateLoadScoreMixedSequence({
      initial: measurement,
      items: initialItems,
      batches,
    });

    const atTenths = exactTenths(ITEM_COUNT, scenario.atTotal);
    const belowTenths = exactTenths(ITEM_COUNT, scenario.belowTotal);

    assert.equal(result.initial.display, formatTenths(atTenths));
    assert.equal(result.initial.level, scenario.atLevel);

    assert.equal(result.steps[0].score.display, formatTenths(atTenths));
    assert.equal(result.steps[0].score.level, scenario.atLevel);
    assert.deepEqual(result.steps[0].crossings, { upward: [], downward: [] });

    assert.equal(result.steps[1].score.display, formatTenths(belowTenths));
    assert.equal(result.steps[1].score.level, scenario.belowLevel);
    assert.deepEqual(result.steps[1].crossings, {
      upward: [],
      downward: [scenario.crossing],
    });

    assert.equal(result.steps[2].score.display, formatTenths(atTenths));
    assert.equal(result.steps[2].score.level, scenario.atLevel);
    assert.deepEqual(result.steps[2].crossings, {
      upward: [scenario.crossing],
      downward: [],
    });

    let stepState = new Map(
      initialItems.map(({ key, item }) => [
        key,
        item.resident ? { ...item, residentTokens: item.tokens } : { ...item },
      ]),
    );
    const initialResidual = assertStepResiduals(
      measurement,
      stepState,
      atTenths,
    );
    assert.ok(initialResidual.differenceTenths > 0);

    stepState = applyBatchToMap(stepState, batches[0]);
    const flippedResidual = assertStepResiduals(
      measurement,
      stepState,
      atTenths,
    );
    assert.ok(flippedResidual.differenceTenths < 0);
  }
});

test("replays all five documented examples with retained unloads and hidden definitions", () => {
  const examples = [
    {
      name: "14.5",
      context: { totalContext: 1_000_000 },
      tokensEach: 900,
      capacity: 1_000_000,
      authoritativeTenths: 145,
      roundedRowsTenths: 140,
      level: "good",
    },
    {
      name: "17.5",
      context: { totalContext: 200_000 },
      tokensEach: 300,
      capacity: 200_000,
      authoritativeTenths: 175,
      roundedRowsTenths: 180,
      level: "good",
    },
    {
      name: "32.5",
      context: { totalContext: 200_000 },
      tokensEach: 900,
      capacity: 200_000,
      authoritativeTenths: 325,
      roundedRowsTenths: 320,
      level: "warning",
    },
    {
      name: "56.9",
      context: { freeContext: 32_000 },
      tokensEach: 300,
      capacity: 32_000,
      authoritativeTenths: 569,
      roundedRowsTenths: 560,
      level: "slow-down",
    },
    {
      name: "85",
      context: { freeContext: 60_000 },
      tokensEach: 900,
      capacity: 60_000,
      authoritativeTenths: 850,
      roundedRowsTenths: 860,
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const initialItems = Array.from({ length: 20 }, (_, index) => ({
      key: `t${index}`,
      item: tool(example.tokensEach),
    }));

    const batches = [
      // Retained unload leaves text in context and keeps the score identical.
      { removals: ["t0"] },
      // Adding a hidden code-mode tool definition must not change the score.
      {
        additions: [
          {
            key: "hidden",
            item: tool(4_000, { definitionInContext: false }),
          },
        ],
      },
    ];

    const result = calculateLoadScoreMixedSequence({
      initial: example.context,
      items: initialItems,
      batches,
    });

    const expectedTenths = exactTenths(
      20,
      20 * example.tokensEach,
      BigInt(example.capacity),
    );
    assert.equal(expectedTenths, example.authoritativeTenths, example.name);

    assert.equal(result.initial.display, formatTenths(expectedTenths));
    assert.equal(result.initial.level, example.level);
    assert.equal(result.initial.contextCapacity, example.capacity);

    assert.deepEqual(
      calculateScoreRoundingResiduals({
        ...example.context,
        items: initialItems.map(({ item }) => item),
      }),
      {
        roundedRowsTenths: example.roundedRowsTenths,
        authoritativeTotalTenths: example.authoritativeTenths,
        differenceTenths:
          example.roundedRowsTenths - example.authoritativeTenths,
      },
    );

    for (const step of result.steps) {
      assert.equal(step.score.itemCount, 20);
      assert.equal(step.score.tokensUsed, 20 * example.tokensEach);
      assert.equal(step.score.contextCapacity, example.capacity);
      assert.equal(step.score.display, formatTenths(expectedTenths));
      assert.equal(step.score.level, example.level);
      assert.deepEqual(step.crossings, { upward: [], downward: [] });
    }
  }
});

test("preserves measured free space plus resident occupancy across edits and clears", () => {
  const measurement = {
    freeContext: 96_000,
    residentCount: 1,
    residentTokens: 2_000,
  };
  const initialItems = [
    { key: "r0", item: tool(2_000, { resident: true }) },
    { key: "a0", item: tool(1_000) },
  ];

  // Measured capacity = 96_000 (free) + 2_000 (unlisted) + 2_000 (r0) = 100_000.
  const result = calculateLoadScoreMixedSequence({
    initial: measurement,
    items: initialItems,
    batches: [
      // Edit listed resident item's tokens; measured capacity remains 100_000.
      { changes: [{ key: "r0", item: tool(3_000) }] },
      // Clear retained item; measured capacity still includes r0's initial 2_000.
      { clears: ["r0"] },
    ],
  });

  assert.equal(result.initial.contextCapacity, 100_000);
  assert.equal(result.initial.itemCount, 3);
  assert.equal(result.initial.tokensUsed, 5_000);
  assert.equal(result.initial.display, formatTenths(exactTenths(3, 5_000)));
  assert.equal(result.initial.level, "good");

  assert.equal(result.steps[0].score.contextCapacity, 100_000);
  assert.equal(result.steps[0].score.itemCount, 3);
  assert.equal(result.steps[0].score.tokensUsed, 6_000);
  assert.equal(
    result.steps[0].score.display,
    formatTenths(exactTenths(3, 6_000)),
  );
  assert.equal(result.steps[0].score.level, "good");
  assert.deepEqual(result.steps[0].crossings, { upward: [], downward: [] });

  assert.equal(result.steps[1].score.contextCapacity, 100_000);
  assert.equal(result.steps[1].score.itemCount, 2);
  assert.equal(result.steps[1].score.tokensUsed, 3_000);
  assert.equal(
    result.steps[1].score.display,
    formatTenths(exactTenths(2, 3_000)),
  );
  assert.equal(result.steps[1].score.level, "good");
  assert.deepEqual(result.steps[1].crossings, { upward: [], downward: [] });
});
