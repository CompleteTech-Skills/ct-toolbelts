import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";
import { calculateRecurringMixedBatchCapacities } from "../packages/core/src/score-recurring-mixed-batches.ts";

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

function expectedLevel(display) {
  const value = Number(display);
  if (value >= 75) return "strong-warning";
  if (value >= 50) return "slow-down";
  if (value >= 25) return "warning";
  return "good";
}

function replayWithExplicitAdditions(initialInput, batch, repetitions) {
  const addedItems = Array.from({ length: repetitions }, () =>
    batch.map((item) => ({
      ...item,
      resident: false,
      residentTokens: undefined,
    })),
  ).flat();
  return calculateLoadScore({
    ...initialInput,
    items: [...initialInput.items, ...addedItems],
  });
}

function assertForecastMatchesDirectAdditions(
  label,
  checkpointInput,
  batch,
  expectedCapacity,
  expectedResidentTokens,
) {
  const baseline = calculateLoadScore(checkpointInput);
  assert.equal(
    calculateResidentTokenTotal(checkpointInput),
    expectedResidentTokens,
    `${label}: resident token total`,
  );
  assert.equal(
    baseline.contextCapacity,
    expectedCapacity,
    `${label}: baseline capacity`,
  );

  const forecasts = calculateRecurringMixedBatchCapacities(
    checkpointInput,
    batch,
  );
  assert.deepEqual(
    forecasts.map((row) => row.threshold),
    [25, 50, 75],
    `${label}: default thresholds`,
  );

  const batchItemCount = batch.length;
  const batchTokens = batch.reduce((sum, item) => sum + item.tokens, 0);

  for (const row of forecasts) {
    assert.equal(
      row.status,
      "possible",
      `${label} threshold ${row.threshold}: expected possible`,
    );
    assert.equal(typeof row.repetitions, "number");

    const explicitLast = replayWithExplicitAdditions(
      checkpointInput,
      batch,
      row.repetitions,
    );
    const explicitFirst = replayWithExplicitAdditions(
      checkpointInput,
      batch,
      row.repetitions + 1,
    );

    assert.deepEqual(
      row.lastFittingScore,
      explicitLast,
      `${label} threshold ${row.threshold}: last fitting score`,
    );
    assert.deepEqual(
      row.firstCrossingScore,
      explicitFirst,
      `${label} threshold ${row.threshold}: first crossing score`,
    );

    // Check item counts, token totals, capacities, and displayed levels independently.
    assert.equal(
      row.lastFittingScore.itemCount,
      baseline.itemCount + row.repetitions * batchItemCount,
      `${label} threshold ${row.threshold}: last fitting itemCount`,
    );
    assert.equal(
      row.firstCrossingScore.itemCount,
      baseline.itemCount + (row.repetitions + 1) * batchItemCount,
      `${label} threshold ${row.threshold}: first crossing itemCount`,
    );
    assert.equal(
      row.lastFittingScore.tokensUsed,
      baseline.tokensUsed + row.repetitions * batchTokens,
      `${label} threshold ${row.threshold}: last fitting tokensUsed`,
    );
    assert.equal(
      row.firstCrossingScore.tokensUsed,
      baseline.tokensUsed + (row.repetitions + 1) * batchTokens,
      `${label} threshold ${row.threshold}: first crossing tokensUsed`,
    );
    assert.equal(
      row.lastFittingScore.contextCapacity,
      expectedCapacity,
      `${label} threshold ${row.threshold}: last fitting capacity`,
    );
    assert.equal(
      row.firstCrossingScore.contextCapacity,
      expectedCapacity,
      `${label} threshold ${row.threshold}: first crossing capacity`,
    );

    assert.equal(
      row.lastFittingScore.level,
      expectedLevel(row.lastFittingScore.display),
      `${label} threshold ${row.threshold}: last fitting displayed level`,
    );
    assert.equal(
      row.firstCrossingScore.level,
      expectedLevel(row.firstCrossingScore.display),
      `${label} threshold ${row.threshold}: first crossing displayed level`,
    );
    assert.ok(
      Number(row.lastFittingScore.display) < row.threshold,
      `${label} threshold ${row.threshold}: last fitting display below threshold`,
    );
    assert.ok(
      Number(row.firstCrossingScore.display) >= row.threshold,
      `${label} threshold ${row.threshold}: first crossing display at or above threshold`,
    );
  }

  return forecasts;
}

test("recurring batch forecasts match direct additions across retain, clear, and fresh measurement", () => {
  const initialMeasurement = { freeContext: 28_000 };
  const skillItem = skill(1_200, { resident: true });
  const toolItem = tool(800, { resident: true });
  const recurringBatch = [tool(600), skill(900)];

  const trace = calculateLoadScoreMixedSequence({
    initial: initialMeasurement,
    items: [
      { key: "resident-skill", item: skillItem },
      { key: "resident-tool", item: toolItem },
    ],
    batches: [{ removals: ["resident-skill"] }, { clears: ["resident-skill"] }],
  });

  // Checkpoint 0: both resident items loaded and counted.
  const initialDirect = {
    ...initialMeasurement,
    items: [
      { ...skillItem, residentTokens: 1_200 },
      { ...toolItem, residentTokens: 800 },
    ],
  };
  assert.deepEqual(trace.initial, calculateLoadScore(initialDirect));
  assert.equal(trace.initial.itemCount, 2);
  assert.equal(trace.initial.tokensUsed, 2_000);
  assert.equal(trace.initial.contextCapacity, 30_000);
  assert.equal(trace.initial.level, "good");

  // Checkpoint 1: unloaded skill text is retained in context; counts and capacity stay unchanged.
  const retainedDirect = {
    ...initialMeasurement,
    items: [
      { ...skillItem, loaded: false, inContext: true, residentTokens: 1_200 },
      { ...toolItem, residentTokens: 800 },
    ],
  };
  assert.deepEqual(trace.steps[0].score, calculateLoadScore(retainedDirect));
  assert.equal(trace.steps[0].score.itemCount, 2);
  assert.equal(trace.steps[0].score.tokensUsed, 2_000);
  assert.equal(trace.steps[0].score.contextCapacity, 30_000);
  assert.equal(trace.steps[0].score.level, "good");

  // Checkpoint 2: cleared skill leaves counted text while measured capacity remains 30,000.
  const clearedStaleDirect = {
    ...initialMeasurement,
    items: [
      { ...skillItem, loaded: false, inContext: false, residentTokens: 1_200 },
      { ...toolItem, residentTokens: 800 },
    ],
  };
  assert.deepEqual(
    trace.steps[1].score,
    calculateLoadScore(clearedStaleDirect),
  );
  assert.equal(trace.steps[1].score.itemCount, 1);
  assert.equal(trace.steps[1].score.tokensUsed, 800);
  assert.equal(trace.steps[1].score.contextCapacity, 30_000);
  assert.equal(trace.steps[1].score.level, "good");

  const initialForecasts = assertForecastMatchesDirectAdditions(
    "initial",
    initialDirect,
    recurringBatch,
    30_000,
    2_000,
  );
  const retainedForecasts = assertForecastMatchesDirectAdditions(
    "retained",
    retainedDirect,
    recurringBatch,
    30_000,
    2_000,
  );
  const clearedStaleForecasts = assertForecastMatchesDirectAdditions(
    "cleared-stale-measurement",
    clearedStaleDirect,
    recurringBatch,
    30_000,
    2_000,
  );

  // Retaining an unloaded skill yields identical forecasts to initial.
  assert.deepEqual(retainedForecasts, initialForecasts);

  // Clearing the skill frees counted text under the same measured capacity, gaining one batch per threshold.
  assert.deepEqual(
    initialForecasts.map((row) => row.repetitions),
    [0, 2, 4],
  );
  assert.deepEqual(
    clearedStaleForecasts.map((row) => row.repetitions),
    [1, 3, 5],
  );

  // Fresh measurement after clearance with the same freeContext only sees toolItem as resident.
  const freshAfterClear = {
    freeContext: 28_000,
    items: [{ ...toolItem, resident: true, residentTokens: 800 }],
  };
  const freshScore = calculateLoadScore(freshAfterClear);
  assert.equal(freshScore.itemCount, trace.steps[1].score.itemCount);
  assert.equal(freshScore.tokensUsed, trace.steps[1].score.tokensUsed);
  assert.equal(freshScore.contextCapacity, 28_800);
  assert.notEqual(
    freshScore.contextCapacity,
    trace.steps[1].score.contextCapacity,
  );
  assert.equal(freshScore.level, "good");

  const freshForecasts = assertForecastMatchesDirectAdditions(
    "fresh-after-clear",
    freshAfterClear,
    recurringBatch,
    28_800,
    800,
  );

  // Same current counted text, smaller measured occupancy reduces the strong-warning batch headroom.
  assert.deepEqual(
    freshForecasts.map((row) => row.repetitions),
    [1, 3, 4],
  );
  assert.equal(clearedStaleForecasts[2].lastFittingScore.level, "slow-down");
  assert.equal(freshForecasts[2].firstCrossingScore.level, "strong-warning");
  assert.equal(freshForecasts[2].firstCrossingScore.itemCount, 11);
  assert.equal(freshForecasts[2].firstCrossingScore.tokensUsed, 8_300);
  assert.equal(clearedStaleForecasts[2].lastFittingScore.itemCount, 11);
  assert.equal(clearedStaleForecasts[2].lastFittingScore.tokensUsed, 8_300);
});

test("re-measuring freed space as freeContext matches the pre-clear capacity with lower resident occupancy", () => {
  const freshReclaimed = {
    freeContext: 29_200,
    items: [tool(800, { resident: true, residentTokens: 800 })],
  };
  const staleCleared = {
    freeContext: 28_000,
    items: [
      skill(1_200, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 1_200,
      }),
      tool(800, { resident: true, residentTokens: 800 }),
    ],
  };
  const recurringBatch = [tool(600), skill(900)];

  assert.equal(calculateResidentTokenTotal(staleCleared), 2_000);
  assert.equal(calculateResidentTokenTotal(freshReclaimed), 800);
  assert.deepEqual(
    calculateLoadScore(freshReclaimed),
    calculateLoadScore(staleCleared),
  );
  assert.deepEqual(
    calculateRecurringMixedBatchCapacities(freshReclaimed, recurringBatch),
    calculateRecurringMixedBatchCapacities(staleCleared, recurringBatch),
  );
});
