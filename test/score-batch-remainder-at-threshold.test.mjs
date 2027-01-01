import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRecurringMixedBatchCapacities } from "../packages/core/src/score-recurring-mixed-batches.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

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

function repeatBatch(initial, batch, repetitions) {
  return {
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
  };
}

function appendRepeatedTools(input, tokensEach, count) {
  return {
    ...input,
    items: [
      ...input.items,
      ...Array.from({ length: count }, () => tool(tokensEach)),
    ],
  };
}

function assertMatchesRepeatedCapacity({
  label,
  initial,
  batch,
  countedPerBatch,
  tokensEach,
}) {
  const baseline = calculateLoadScore(initial);
  const once = calculateLoadScore(repeatBatch(initial, batch, 1));
  assert.equal(
    once.itemCount - baseline.itemCount,
    countedPerBatch,
    `${label}: batch must add exactly ${countedPerBatch} counted items`,
  );
  assert.equal(
    once.tokensUsed - baseline.tokensUsed,
    countedPerBatch * tokensEach,
    `${label}: batch must add exactly ${countedPerBatch * tokensEach} tokens`,
  );

  const batched = calculateRecurringMixedBatchCapacities(initial, batch);
  const repeated = calculateRepeatedItemCapacities(initial, tokensEach);

  assert.deepEqual(
    batched.map((row) => row.threshold),
    [25, 50, 75],
    `${label}: default thresholds must be checked in order`,
  );
  assert.deepEqual(
    repeated.map((row) => row.threshold),
    [25, 50, 75],
    `${label}: repeated thresholds must match defaults`,
  );

  for (let i = 0; i < batched.length; i++) {
    const batchRow = batched[i];
    const itemRow = repeated[i];
    const threshold = batchRow.threshold;
    const context = `${label} @ ${threshold}`;

    assert.equal(
      batchRow.status,
      "possible",
      `${context}: expected possible batch status`,
    );
    assert.equal(
      itemRow.status,
      "possible",
      `${context}: expected possible repeated status`,
    );

    const expectedRepetitions = Math.floor(
      itemRow.additionalItems / countedPerBatch,
    );
    const expectedRemainder = itemRow.additionalItems % countedPerBatch;

    assert.equal(
      batchRow.repetitions,
      expectedRepetitions,
      `${context}: whole batch count must equal floor(additionalItems / k)`,
    );
    assert.ok(
      expectedRemainder >= 0 && expectedRemainder < countedPerBatch,
      `${context}: remainder must be in [0, k)`,
    );

    // Rebuild the last fitting and first crossing whole-batch loads directly.
    const lastBatchInput = repeatBatch(initial, batch, batchRow.repetitions);
    const nextBatchInput = repeatBatch(
      initial,
      batch,
      batchRow.repetitions + 1,
    );
    const rebuiltLastBatch = calculateLoadScore(lastBatchInput);
    const rebuiltNextBatch = calculateLoadScore(nextBatchInput);

    assert.deepEqual(
      batchRow.lastFittingScore,
      rebuiltLastBatch,
      `${context}: lastFittingScore must match direct calculateLoadScore`,
    );
    assert.deepEqual(
      batchRow.firstCrossingScore,
      rebuiltNextBatch,
      `${context}: firstCrossingScore must match direct calculateLoadScore`,
    );
    assert.ok(
      Number(rebuiltLastBatch.display) < threshold,
      `${context}: last fitting batch must display below threshold`,
    );
    assert.ok(
      Number(rebuiltNextBatch.display) >= threshold,
      `${context}: first crossing batch must display at or above threshold`,
    );

    // Individual additions that still fit after all whole batches must equal the remainder.
    const remainderRow = calculateRepeatedItemCapacities(
      lastBatchInput,
      tokensEach,
    )[i];
    assert.equal(
      remainderRow.status,
      "possible",
      `${context}: remainder status`,
    );
    assert.equal(
      remainderRow.additionalItems,
      expectedRemainder,
      `${context}: post-batch individual additions must equal remainder`,
    );

    // Rebuild the exact last fitting and first crossing individual loads directly.
    const lastRemainderScore = calculateLoadScore(
      appendRepeatedTools(lastBatchInput, tokensEach, expectedRemainder),
    );
    const firstCrossingAfterRemainder = calculateLoadScore(
      appendRepeatedTools(lastBatchInput, tokensEach, expectedRemainder + 1),
    );
    const lastRepeatedScore = calculateLoadScore(
      appendRepeatedTools(initial, tokensEach, itemRow.additionalItems),
    );
    const firstCrossingRepeatedScore = calculateLoadScore(
      appendRepeatedTools(initial, tokensEach, itemRow.additionalItems + 1),
    );

    assert.deepEqual(
      lastRemainderScore,
      lastRepeatedScore,
      `${context}: batches + remainder must match repeated last fitting load`,
    );
    assert.deepEqual(
      firstCrossingAfterRemainder,
      firstCrossingRepeatedScore,
      `${context}: batches + remainder + 1 must match repeated first crossing load`,
    );
    assert.ok(
      Number(lastRemainderScore.display) < threshold,
      `${context}: last fitting individual load must display below threshold`,
    );
    assert.ok(
      Number(firstCrossingAfterRemainder.display) >= threshold,
      `${context}: first crossing individual load must display at or above threshold`,
    );
  }
}

test("matches repeated equal-sized capacity for a mixed group with hidden definitions and retained text", () => {
  const initial = {
    items: [
      tool(120, { resident: true, residentTokens: 200 }),
      skill(80, { loaded: false, inContext: true }),
      tool(500, { definitionInContext: false }),
    ],
    freeContext: 12_000,
    residentTokens: 300,
    residentCount: 2,
  };

  // Exactly k = 3 counted items of 150 tokens each, plus hidden/excluded items.
  const batch = [
    tool(150, { definitionInContext: true }),
    skill(150, { loaded: true }),
    tool(150, { loaded: false, inContext: true }),
    tool(900, { definitionInContext: false }),
    skill(750, { loaded: false }),
    skill(600, { loaded: true, inContext: false }),
  ];

  assertMatchesRepeatedCapacity({
    label: "mixed with hidden definitions and retained text",
    initial,
    batch,
    countedPerBatch: 3,
    tokensEach: 150,
  });
});

test("matches repeated capacity when counted items in the mixed batch are zero-sized", () => {
  const initial = {
    items: [
      tool(40, { resident: true }),
      skill(60, { loaded: false, inContext: true }),
    ],
    freeContext: 5_000,
  };

  // Exactly k = 4 zero-sized counted items alongside large uncounted definitions.
  const batch = [
    tool(0, { definitionInContext: true }),
    skill(0, { loaded: true }),
    tool(0, { loaded: false, inContext: true }),
    skill(0, { loaded: false, inContext: true }),
    tool(1_200, { definitionInContext: false }),
    skill(800, { loaded: false }),
  ];

  assertMatchesRepeatedCapacity({
    label: "zero-sized counted items with large hidden definitions",
    initial,
    batch,
    countedPerBatch: 4,
    tokensEach: 0,
  });
});

test("preserves equivalence across varied resident baselines and fractional multipliers with half-up boundaries", () => {
  const scenarios = [
    {
      label: "resident baseline with multiplier 2.5",
      initial: {
        items: [
          tool(90, { resident: true, residentTokens: 150 }),
          skill(50, { loaded: false, inContext: true }),
          tool(400, { definitionInContext: false }),
        ],
        freeContext: 4_850,
        multiplier: 2.5,
      },
      batch: [
        tool(100),
        skill(100, { loaded: false, inContext: true }),
        tool(600, { definitionInContext: false }),
      ],
      countedPerBatch: 2,
      tokensEach: 100,
    },
    {
      label: "unlisted resident baseline with multiplier 3.75",
      initial: {
        items: [skill(40, { resident: true })],
        freeContext: 3_760,
        residentTokens: 200,
        residentCount: 1,
        multiplier: 3.75,
      },
      batch: [
        tool(80, { definitionInContext: true }),
        skill(80),
        tool(80, { loaded: false, inContext: true }),
        skill(500, { loaded: false }),
      ],
      countedPerBatch: 3,
      tokensEach: 80,
    },
    {
      label:
        "resident baseline with unlisted resident items and multiplier 4.5",
      initial: {
        items: [
          tool(40, { resident: true, residentTokens: 60 }),
          skill(40, { resident: true }),
        ],
        freeContext: 900,
        residentTokens: 18,
        residentCount: 2,
        multiplier: 4.5,
      },
      batch: [
        tool(2),
        skill(2, { loaded: false, inContext: true }),
        tool(300, { definitionInContext: false }),
      ],
      countedPerBatch: 2,
      tokensEach: 2,
    },
  ];

  // Exact half-up crossing: capacity = 1000, itemCount = 4, tokens = 102
  // rawScore = (4 + 4.5 * 10.2) / 2 = 24.95 -> display "25"
  const exactTieInput = {
    items: [
      tool(20, { resident: true }),
      skill(30, { resident: true }),
      tool(42, { loaded: false, inContext: true }),
    ],
    freeContext: 950,
    multiplier: 4.5,
  };
  const exactTieScore = calculateLoadScore(
    appendRepeatedTools(exactTieInput, 10, 1),
  );
  // capacity = 1000, itemCount = 4, tokens = 102, rawScore = (4 + 4.5 * 10.2) / 2 = 24.95 -> "25"
  assert.equal(exactTieScore.contextCapacity, 1_000);
  assert.equal(exactTieScore.itemCount, 4);
  assert.equal(exactTieScore.tokensUsed, 102);
  assert.equal(exactTieScore.rawScore, 24.95);
  assert.equal(exactTieScore.display, "25");

  const exactTieBatch = [
    tool(10, { definitionInContext: true }),
    tool(250, { definitionInContext: false }),
  ];
  const exactTieBatched = calculateRecurringMixedBatchCapacities(
    exactTieInput,
    exactTieBatch,
  )[0];
  const exactTieRepeated = calculateRepeatedItemCapacities(
    exactTieInput,
    10,
  )[0];
  assert.equal(exactTieBatched.status, "possible");
  assert.equal(exactTieBatched.repetitions, 0);
  assert.equal(exactTieRepeated.status, "possible");
  assert.equal(exactTieRepeated.additionalItems, 0);
  assert.deepEqual(exactTieBatched.firstCrossingScore, exactTieScore);

  for (const scenario of scenarios) {
    assertMatchesRepeatedCapacity(scenario);
  }
});

test("keeps already-reached thresholds and unknown capacity distinct from zero headroom", () => {
  const mixedBatch = [
    tool(50, { definitionInContext: true }),
    skill(50, { loaded: false, inContext: true }),
    tool(300, { definitionInContext: false }),
  ];

  // Already reached via exact half-up rounding: (4 + 4.5 * 10.2) / 2 = 24.95 -> "25".
  const alreadyReachedByHalfUp = {
    items: [
      tool(20, { resident: true }),
      skill(30, { resident: true }),
      tool(42, { loaded: false, inContext: true }),
      tool(10, { definitionInContext: true }),
    ],
    freeContext: 950,
    multiplier: 4.5,
  };
  const reachedBaseline = calculateLoadScore(alreadyReachedByHalfUp);
  assert.equal(reachedBaseline.rawScore, 24.95);
  assert.equal(reachedBaseline.display, "25");

  const reachedBatched = calculateRecurringMixedBatchCapacities(
    alreadyReachedByHalfUp,
    mixedBatch,
  );
  const reachedRepeated = calculateRepeatedItemCapacities(
    alreadyReachedByHalfUp,
    50,
  );

  assert.equal(reachedBatched[0].status, "already-reached");
  assert.equal(reachedBatched[0].repetitions, null);
  assert.notEqual(reachedBatched[0].repetitions, 0);
  assert.equal(reachedBatched[0].lastFittingScore, null);
  assert.deepEqual(reachedBatched[0].firstCrossingScore, reachedBaseline);

  assert.equal(reachedRepeated[0].status, "impossible");
  assert.equal(reachedRepeated[0].additionalItems, null);
  assert.notEqual(reachedRepeated[0].additionalItems, 0);

  // Thresholds 50 and 75 remain possible and must still agree between APIs.
  for (const i of [1, 2]) {
    assert.equal(reachedBatched[i].status, "possible");
    assert.equal(reachedRepeated[i].status, "possible");
    assert.equal(
      reachedBatched[i].repetitions,
      Math.floor(reachedRepeated[i].additionalItems / 2),
    );
  }

  // Unknown context capacity below the count threshold.
  const unknownInput = {
    items: [tool(100), skill(50, { loaded: false, inContext: true })],
  };
  const unknownBatched = calculateRecurringMixedBatchCapacities(
    unknownInput,
    mixedBatch,
  );
  const unknownRepeated = calculateRepeatedItemCapacities(unknownInput, 50);
  assert.ok(unknownBatched.every((row) => row.status === "unknown"));
  assert.ok(unknownBatched.every((row) => row.repetitions === null));
  assert.ok(unknownBatched.every((row) => row.lastFittingScore === null));
  assert.ok(unknownBatched.every((row) => row.firstCrossingScore === null));
  assert.ok(unknownRepeated.every((row) => row.status === "unknown"));
  assert.ok(unknownRepeated.every((row) => row.additionalItems === null));

  // Unknown context capacity where the item count alone reaches threshold 25.
  const countReachedUnknown = {
    items: Array.from({ length: 50 }, () => tool(0)),
  };
  const countReachedBatched = calculateRecurringMixedBatchCapacities(
    countReachedUnknown,
    mixedBatch,
  );
  const countReachedRepeated = calculateRepeatedItemCapacities(
    countReachedUnknown,
    50,
  );

  assert.equal(countReachedBatched[0].status, "already-reached");
  assert.equal(countReachedBatched[0].repetitions, null);
  assert.equal(countReachedBatched[0].lastFittingScore, null);
  assert.equal(countReachedBatched[0].firstCrossingScore, null);
  assert.equal(countReachedRepeated[0].status, "impossible");
  assert.equal(countReachedRepeated[0].additionalItems, null);

  for (const i of [1, 2]) {
    assert.equal(countReachedBatched[i].status, "unknown");
    assert.equal(countReachedBatched[i].repetitions, null);
    assert.equal(countReachedRepeated[i].status, "unknown");
    assert.equal(countReachedRepeated[i].additionalItems, null);
  }
});
