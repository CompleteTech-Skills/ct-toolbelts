import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import { calculateRecurringMixedBatchCapacities } from "../packages/core/src/score-recurring-mixed-batches.ts";

const UNCHANGED_RESIDENTS = [
  { kind: "tool", tokens: 250, loaded: true, resident: true },
  { kind: "skill", tokens: 150, loaded: true, resident: true },
  { kind: "tool", tokens: 0, loaded: true, resident: true },
  { kind: "skill", tokens: 0, loaded: true, resident: true },
];
const UNCHANGED_COUNT = UNCHANGED_RESIDENTS.length;
const UNCHANGED_TOKENS = UNCHANGED_RESIDENTS.reduce(
  (sum, item) => sum + item.tokens,
  0,
);

const EXPANDED_SKILL = {
  kind: "skill",
  tokens: 600,
  loaded: true,
  resident: true,
  residentTokens: 200,
};

const RETAINED_UNLOADED_TOOL = {
  kind: "tool",
  tokens: 100,
  loaded: false,
  inContext: true,
  resident: true,
  residentTokens: 100,
};

const MEASURED_RESIDENT_TOKENS =
  UNCHANGED_TOKENS +
  EXPANDED_SKILL.residentTokens +
  RETAINED_UNLOADED_TOOL.residentTokens;

const MIXED_BATCH = [
  { kind: "tool", tokens: 300, loaded: true, definitionInContext: true },
  { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
  { kind: "skill", tokens: 500, loaded: true },
];

function makeInitial(freeContext, representation) {
  const shared = [EXPANDED_SKILL, RETAINED_UNLOADED_TOOL];
  if (representation === "explicit") {
    return {
      items: [...UNCHANGED_RESIDENTS, ...shared],
      freeContext,
    };
  }
  return {
    items: shared,
    freeContext,
    residentCount: UNCHANGED_COUNT,
    residentTokens: UNCHANGED_TOKENS,
  };
}

function explicitLoadAt(initial, batch, repetitions) {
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

function expectedScore(initial, batch, repetitions) {
  const score = explicitLoadAt(initial, batch, repetitions);
  const countedPerBatch = batch.filter(
    (item) =>
      (item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
  const batchTokens = countedPerBatch.reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  const expectedCount =
    UNCHANGED_COUNT + 2 + repetitions * countedPerBatch.length;
  const expectedTokens =
    UNCHANGED_TOKENS +
    EXPANDED_SKILL.tokens +
    RETAINED_UNLOADED_TOOL.tokens +
    repetitions * batchTokens;
  const expectedCapacity = initial.freeContext + MEASURED_RESIDENT_TOKENS;

  assert.equal(score.itemCount, expectedCount);
  assert.equal(score.tokensUsed, expectedTokens);
  assert.equal(score.contextCapacity, expectedCapacity);
  return score;
}

test("explicit and omitted unchanged residents match across all warning thresholds after partial growth", () => {
  const freeContext = 19_300;
  const expectedCapacity = 20_000;
  const explicitInitial = makeInitial(freeContext, "explicit");
  const omittedInitial = makeInitial(freeContext, "omitted");

  assert.equal(
    calculateResidentTokenTotal(explicitInitial),
    MEASURED_RESIDENT_TOKENS,
  );
  assert.equal(
    calculateResidentTokenTotal(omittedInitial),
    MEASURED_RESIDENT_TOKENS,
  );

  const explicitBaseline = calculateLoadScore(explicitInitial);
  const omittedBaseline = calculateLoadScore(omittedInitial);
  assert.deepEqual(explicitBaseline, omittedBaseline);
  assert.equal(explicitBaseline.itemCount, 6);
  assert.equal(explicitBaseline.tokensUsed, 1_100);
  assert.equal(explicitBaseline.contextCapacity, expectedCapacity);
  assert.equal(explicitBaseline.display, "16.8");

  const explicitRows = calculateRecurringMixedBatchCapacities(
    explicitInitial,
    MIXED_BATCH,
  );
  const omittedRows = calculateRecurringMixedBatchCapacities(
    omittedInitial,
    MIXED_BATCH,
  );
  assert.deepEqual(explicitRows, omittedRows);
  assert.deepEqual(
    explicitRows.map((row) => row.threshold),
    [25, 50, 75],
  );

  const expectedRepetitions = new Map([
    [25, 0],
    [50, 3],
    [75, 5],
  ]);

  for (const row of explicitRows) {
    assert.equal(row.status, "possible");

    let enumeratedFitting = 0;
    while (
      Number(
        explicitLoadAt(explicitInitial, MIXED_BATCH, enumeratedFitting + 1)
          .display,
      ) < row.threshold
    ) {
      enumeratedFitting += 1;
    }

    assert.equal(row.repetitions, expectedRepetitions.get(row.threshold));
    assert.equal(row.repetitions, enumeratedFitting);

    const lastExplicit = expectedScore(
      explicitInitial,
      MIXED_BATCH,
      row.repetitions,
    );
    const firstExplicit = expectedScore(
      explicitInitial,
      MIXED_BATCH,
      row.repetitions + 1,
    );
    const lastOmitted = expectedScore(
      omittedInitial,
      MIXED_BATCH,
      row.repetitions,
    );
    const firstOmitted = expectedScore(
      omittedInitial,
      MIXED_BATCH,
      row.repetitions + 1,
    );

    assert.deepEqual(row.lastFittingScore, lastExplicit);
    assert.deepEqual(row.lastFittingScore, lastOmitted);
    assert.deepEqual(row.firstCrossingScore, firstExplicit);
    assert.deepEqual(row.firstCrossingScore, firstOmitted);
    assert.ok(Number(row.lastFittingScore.display) < row.threshold);
    assert.ok(Number(row.firstCrossingScore.display) >= row.threshold);
  }

  assert.equal(MIXED_BATCH[1].definitionInContext, false);
});

test("already-reached threshold stays equivalent across explicit and omitted resident representations", () => {
  const freeContext = 9_300;
  const expectedCapacity = 10_000;
  const explicitInitial = makeInitial(freeContext, "explicit");
  const omittedInitial = makeInitial(freeContext, "omitted");

  const explicitBaseline = calculateLoadScore(explicitInitial);
  const omittedBaseline = calculateLoadScore(omittedInitial);
  assert.deepEqual(explicitBaseline, omittedBaseline);
  assert.equal(explicitBaseline.contextCapacity, expectedCapacity);
  assert.equal(explicitBaseline.display, "30.5");

  const explicitRows = calculateRecurringMixedBatchCapacities(
    explicitInitial,
    MIXED_BATCH,
  );
  const omittedRows = calculateRecurringMixedBatchCapacities(
    omittedInitial,
    MIXED_BATCH,
  );
  assert.deepEqual(explicitRows, omittedRows);

  assert.equal(explicitRows[0].threshold, 25);
  assert.equal(explicitRows[0].status, "already-reached");
  assert.equal(explicitRows[0].repetitions, null);
  assert.equal(explicitRows[0].lastFittingScore, null);
  assert.deepEqual(explicitRows[0].firstCrossingScore, explicitBaseline);

  for (const row of explicitRows.slice(1)) {
    assert.equal(row.status, "possible");
    const lastExplicit = expectedScore(
      explicitInitial,
      MIXED_BATCH,
      row.repetitions,
    );
    const firstExplicit = expectedScore(
      explicitInitial,
      MIXED_BATCH,
      row.repetitions + 1,
    );
    assert.deepEqual(row.lastFittingScore, lastExplicit);
    assert.deepEqual(row.firstCrossingScore, firstExplicit);
    assert.equal(lastExplicit.contextCapacity, expectedCapacity);
    assert.equal(firstExplicit.contextCapacity, expectedCapacity);
  }
});

test("occupied resident space is added back only once across repeated batches even when batch items carry resident fields", () => {
  const freeContext = 19_300;
  const expectedCapacity = freeContext + MEASURED_RESIDENT_TOKENS;
  const explicitInitial = makeInitial(freeContext, "explicit");
  const omittedInitial = makeInitial(freeContext, "omitted");
  const taggedBatch = [
    {
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
    {
      kind: "tool",
      tokens: 900,
      loaded: true,
      definitionInContext: false,
      resident: true,
      residentTokens: 900,
    },
    {
      kind: "skill",
      tokens: 500,
      loaded: true,
      resident: true,
      residentTokens: 500,
    },
  ];

  const explicitRows = calculateRecurringMixedBatchCapacities(
    explicitInitial,
    taggedBatch,
  );
  const omittedRows = calculateRecurringMixedBatchCapacities(
    omittedInitial,
    taggedBatch,
  );
  const baselineRows = calculateRecurringMixedBatchCapacities(
    explicitInitial,
    MIXED_BATCH,
  );

  assert.deepEqual(explicitRows, omittedRows);
  assert.deepEqual(explicitRows, baselineRows);

  for (const row of explicitRows) {
    assert.equal(row.status, "possible");
    assert.equal(row.lastFittingScore.contextCapacity, expectedCapacity);
    assert.equal(row.firstCrossingScore.contextCapacity, expectedCapacity);
    assert.deepEqual(
      row.lastFittingScore,
      explicitLoadAt(explicitInitial, MIXED_BATCH, row.repetitions),
    );
    assert.deepEqual(
      row.firstCrossingScore,
      explicitLoadAt(explicitInitial, MIXED_BATCH, row.repetitions + 1),
    );
  }

  for (let repetitions = 0; repetitions <= 6; repetitions += 1) {
    const explicitScore = expectedScore(
      explicitInitial,
      MIXED_BATCH,
      repetitions,
    );
    const omittedScore = expectedScore(
      omittedInitial,
      MIXED_BATCH,
      repetitions,
    );
    assert.deepEqual(explicitScore, omittedScore);
    assert.equal(explicitScore.contextCapacity, expectedCapacity);
  }
});
