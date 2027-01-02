import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRecurringMixedBatchCapacities } from "../packages/core/src/score-recurring-mixed-batches.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});
const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const decisionsExamples = [
  {
    name: "20 tools of 900 tokens in 1M at start",
    initial: {
      items: Array.from({ length: 20 }, () => tool(900)),
      totalContext: 1_000_000,
    },
    expected: "14.5",
  },
  {
    name: "20 tools of 300 tokens in 200K at start",
    initial: {
      items: Array.from({ length: 20 }, () => tool(300)),
      totalContext: 200_000,
    },
    expected: "17.5",
  },
  {
    name: "20 tools of 900 tokens in 200K at start",
    initial: {
      items: Array.from({ length: 20 }, () => tool(900)),
      totalContext: 200_000,
    },
    expected: "32.5",
  },
  {
    name: "20 tools of 300 tokens in 32K at start",
    initial: {
      items: Array.from({ length: 20 }, () => tool(300)),
      freeContext: 32_000,
    },
    expected: "56.9",
  },
  {
    name: "20 tools of 900 tokens with 60K free later in a session",
    initial: {
      items: Array.from({ length: 20 }, () => tool(900)),
      freeContext: 60_000,
    },
    expected: "85",
  },
];

function explicitExpandedScore(initial, batch, repetitions) {
  return calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...Array.from({ length: repetitions }, () =>
        batch.map((item) => ({
          ...item,
          resident: false,
          residentTokens: undefined,
        })),
      ).flat(),
    ],
  });
}

function assertPublicShape(results) {
  assert.deepEqual(
    results.map((row) => row.threshold),
    [25, 50, 75],
  );
  for (const row of results) {
    assert.deepEqual(Object.keys(row).sort(), [
      "firstCrossingScore",
      "lastFittingScore",
      "repetitions",
      "status",
      "threshold",
    ]);
  }
}

test("matches explicit small expansions for all five decisions.md starting states", () => {
  const mixedBatch = [
    tool(300),
    tool(900, { definitionInContext: false }),
    skill(500),
  ];

  for (const { name, initial, expected } of decisionsExamples) {
    const baseline = calculateLoadScore(initial);
    assert.equal(baseline.display, expected, name);

    const results = calculateRecurringMixedBatchCapacities(initial, mixedBatch);
    assertPublicShape(results);

    for (const row of results) {
      if (Number(baseline.display) >= row.threshold) {
        assert.equal(
          row.status,
          "already-reached",
          `${name} @ ${row.threshold}`,
        );
        assert.equal(row.repetitions, null);
        assert.equal(row.lastFittingScore, null);
        assert.deepEqual(row.firstCrossingScore, baseline);
        continue;
      }

      assert.equal(row.status, "possible", `${name} @ ${row.threshold}`);
      assert.ok(Number.isSafeInteger(row.repetitions) && row.repetitions >= 0);
      assert.deepEqual(
        row.lastFittingScore,
        explicitExpandedScore(initial, mixedBatch, row.repetitions),
        `${name} lastFitting @ ${row.threshold}`,
      );
      assert.deepEqual(
        row.firstCrossingScore,
        explicitExpandedScore(initial, mixedBatch, row.repetitions + 1),
        `${name} firstCrossing @ ${row.threshold}`,
      );
      assert.ok(Number(row.lastFittingScore.display) < row.threshold);
      assert.ok(Number(row.firstCrossingScore.display) >= row.threshold);
    }
  }
});

test("preserves decimal half-up boundaries and zero-repetition fits", () => {
  // 20 items of 29.9 in 10,000 -> (20 + 5 * 598 / 100) / 2 = (20 + 29.9) / 2 = 24.95 -> displays "25"
  const exactTieInitial = {
    items: Array.from({ length: 20 }, () => tool(29.9)),
    totalContext: 10_000,
  };
  assert.equal(calculateLoadScore(exactTieInitial).display, "25");
  const tieResults = calculateRecurringMixedBatchCapacities(exactTieInitial, [
    skill(1),
  ]);
  assertPublicShape(tieResults);
  assert.equal(tieResults[0].status, "already-reached");
  assert.equal(tieResults[0].firstCrossingScore.display, "25");

  // 40 items of 4.45 in 10,000 -> (40 + 5 * 1.78) / 2 = 24.45 -> displays "24.5"; +1 zero-token item -> 24.95 -> "25"
  const decimalStepInitial = {
    items: Array.from({ length: 40 }, () => tool(4.45)),
    totalContext: 10_000,
  };
  const zeroTokenBatch = [skill(0)];
  const stepResults = calculateRecurringMixedBatchCapacities(
    decimalStepInitial,
    zeroTokenBatch,
  );
  assert.equal(stepResults[0].status, "possible");
  assert.equal(stepResults[0].repetitions, 0);
  assert.deepEqual(
    stepResults[0].lastFittingScore,
    explicitExpandedScore(decimalStepInitial, zeroTokenBatch, 0),
  );
  assert.deepEqual(
    stepResults[0].firstCrossingScore,
    explicitExpandedScore(decimalStepInitial, zeroTokenBatch, 1),
  );
  assert.equal(stepResults[0].lastFittingScore.display, "24.5");
  assert.equal(stepResults[0].firstCrossingScore.display, "25");

  // Repeated decimal tokens avoid binary floating-point drift (0.1 + 0.2 = 0.3)
  const decimalInitial = {
    items: [],
    totalContext: 100,
    multiplier: 5,
  };
  const decimalBatch = [skill(0.1), tool(0.2)];
  const decimalResults = calculateRecurringMixedBatchCapacities(
    decimalInitial,
    decimalBatch,
  );
  for (const row of decimalResults) {
    assert.equal(row.status, "possible");
    assert.deepEqual(
      row.lastFittingScore,
      explicitExpandedScore(decimalInitial, decimalBatch, row.repetitions),
    );
    assert.deepEqual(
      row.firstCrossingScore,
      explicitExpandedScore(decimalInitial, decimalBatch, row.repetitions + 1),
    );
  }
});

test("preserves measured residents and ignores resident metadata on repeated batch items", () => {
  const initial = {
    items: [
      { ...tool(80), resident: true, residentTokens: 240 },
      skill(100, { loaded: false, inContext: true }),
      tool(400, { loaded: false, definitionInContext: false }),
    ],
    freeContext: 760,
    residentTokens: 200,
    residentCount: 2,
    multiplier: 3,
  };
  // Measured capacity: freeContext (760) + item residentTokens (240) + unlisted residentTokens (200) = 1200
  assert.equal(calculateLoadScore(initial).contextCapacity, 1200);

  const batch = [
    tool(125, { resident: true, residentTokens: 9999 }),
    tool(900, { loaded: false, resident: true, residentTokens: 500 }),
    skill(50, { loaded: false, inContext: true }),
  ];
  const baseline = calculateLoadScore(initial);
  const results = calculateRecurringMixedBatchCapacities(initial, batch);
  assertPublicShape(results);
  assert.equal(results[0].status, "already-reached");
  assert.deepEqual(results[0].firstCrossingScore, baseline);
  for (const row of results.slice(1)) {
    assert.equal(row.status, "possible");
    assert.equal(row.lastFittingScore.contextCapacity, 1200);
    assert.equal(row.firstCrossingScore.contextCapacity, 1200);
    assert.deepEqual(
      row.lastFittingScore,
      explicitExpandedScore(initial, batch, row.repetitions),
    );
    assert.deepEqual(
      row.firstCrossingScore,
      explicitExpandedScore(initial, batch, row.repetitions + 1),
    );
  }
});

test("keeps unknown capacity distinct from already-reached and no-effect", () => {
  const unknown = calculateRecurringMixedBatchCapacities(
    { items: [tool(100)] },
    [skill(50)],
  );
  assertPublicShape(unknown);
  assert.ok(unknown.every((row) => row.status === "unknown"));
  assert.ok(unknown.every((row) => row.repetitions === null));
  assert.ok(unknown.every((row) => row.lastFittingScore === null));
  assert.ok(unknown.every((row) => row.firstCrossingScore === null));

  const zeroCapacity = calculateRecurringMixedBatchCapacities(
    { items: [tool(100)], freeContext: 0 },
    [skill(50)],
  );
  assert.ok(zeroCapacity.every((row) => row.status === "unknown"));

  const countReachedWithUnknownSpace = calculateRecurringMixedBatchCapacities(
    { items: Array.from({ length: 50 }, () => tool(0)) },
    [skill(10)],
  );
  assert.equal(countReachedWithUnknownSpace[0].status, "already-reached");
  assert.equal(countReachedWithUnknownSpace[0].firstCrossingScore, null);
  assert.equal(countReachedWithUnknownSpace[1].status, "unknown");
  assert.equal(countReachedWithUnknownSpace[2].status, "unknown");

  const emptyBatch = calculateRecurringMixedBatchCapacities(
    { items: [skill(10)], totalContext: 10_000 },
    [],
  );
  assert.ok(emptyBatch.every((row) => row.status === "no-effect"));
  assert.ok(emptyBatch.every((row) => row.repetitions === null));
  assert.ok(emptyBatch.every((row) => row.firstCrossingScore === null));
  assert.ok(emptyBatch.every((row) => row.lastFittingScore.display === "0.8"));

  const hiddenOnlyBatch = calculateRecurringMixedBatchCapacities(
    { items: [skill(10)], totalContext: 10_000 },
    [tool(900, { definitionInContext: false }), skill(500, { loaded: false })],
  );
  assert.ok(hiddenOnlyBatch.every((row) => row.status === "no-effect"));
});

test("handles a large sparse batch with a deterministic linear read bound", () => {
  const hiddenCount = 5_000;
  const rawInitialItems = Array.from({ length: 20 }, () =>
    Object.freeze(tool(300)),
  );
  const rawSparseBatch = [
    ...Array.from({ length: hiddenCount }, () =>
      Object.freeze(tool(900, { definitionInContext: false })),
    ),
    Object.freeze(skill(500)),
  ];

  let initialReads = 0;
  let batchReads = 0;
  const trackedInitial = Object.freeze({
    items: new Proxy(rawInitialItems, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) initialReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    }),
    totalContext: 200_000,
  });
  const trackedBatch = new Proxy(rawSparseBatch, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) batchReads += 1;
      return Reflect.get(target, prop, receiver);
    },
  });

  const sparseResults = calculateRecurringMixedBatchCapacities(
    trackedInitial,
    trackedBatch,
  );
  const singleVisibleResults = calculateRecurringMixedBatchCapacities(
    { items: rawInitialItems, totalContext: 200_000 },
    [skill(500)],
  );

  assertPublicShape(sparseResults);
  assert.deepEqual(sparseResults, singleVisibleResults);

  // Deterministic work bound: each batch item is scanned once regardless of
  // thresholds or trial counts; initial items are scanned at most twice.
  assert.equal(batchReads, rawSparseBatch.length);
  assert.ok(
    initialReads <= rawInitialItems.length * 2,
    `expected initialReads (${initialReads}) <= ${rawInitialItems.length * 2}`,
  );
});

test("rejects invalid token values in hidden batch items without side effects", () => {
  const initial = Object.freeze({
    items: Object.freeze([Object.freeze(skill(10))]),
    totalContext: 10_000,
  });
  const badBatch = Object.freeze([
    Object.freeze(tool(-1, { definitionInContext: false })),
  ]);
  assert.throws(
    () => calculateRecurringMixedBatchCapacities(initial, badBatch),
    RangeError,
  );
});
