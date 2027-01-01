import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const SETTINGS_AT_BOUNDARY = {
  warning: 2.1,
  slowDown: 2.2,
  strongWarning: 2.3,
  multiplier: 5,
};

const SETTINGS_WITH_CHANGED_MULTIPLIER = {
  ...SETTINGS_AT_BOUNDARY,
  multiplier: 6,
};

const WORKLOADS = [
  {
    name: "rounds to the warning boundary while raw score is below it",
    loadInput: {
      items: Array.from({ length: 2 }, () => ({
        kind: "tool",
        tokens: 26.5,
        loaded: true,
      })),
      totalContext: 12_500,
    },
    initialDisplay: "2.1",
    initialRawScore: 2.06,
    initialLevel: "warning",
  },
  {
    name: "crosses the warning boundary only after the multiplier changes",
    loadInput: {
      items: Array.from({ length: 2 }, () => ({
        kind: "tool",
        tokens: 25,
        loaded: true,
      })),
      totalContext: 12_500,
    },
    initialDisplay: "2",
    initialRawScore: 2,
    initialLevel: "good",
    changedDisplay: "2.2",
    changedRawScore: 2.2,
    changedLevel: "slow-down",
  },
];

function memorySettingsFile() {
  let content;
  let writes = 0;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
      writes += 1;
    },
    snapshot() {
      return { content, writes };
    },
  };
}

function flowFor(file, workload) {
  return createScorePreferencesFlow({
    file,
    loadInput: workload.loadInput,
    estimate: false,
    personPresent: true,
  });
}

function actionFor(settings) {
  return {
    action: ["save-levels"],
    warning: [String(settings.warning)],
    slowDown: [String(settings.slowDown)],
    strongWarning: [String(settings.strongWarning)],
    multiplier: [String(settings.multiplier)],
  };
}

function assertWorkloadState(
  state,
  workload,
  settings,
  expected,
  expectedProblems = [],
) {
  const score = scoreWithSettings(workload.loadInput, settings);
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });

  assert.deepEqual(state.settings, settings, workload.name);
  assert.deepEqual(state.score, score, workload.name);
  assert.deepEqual(state.warning, warning, workload.name);
  assert.deepEqual(state.problems, expectedProblems, workload.name);
  assert.equal(state.score.display, expected.display, workload.name);
  assert.ok(
    Math.abs(state.score.rawScore - expected.rawScore) < 1e-12,
    `${workload.name}: raw score ${state.score.rawScore} differs from ${expected.rawScore}`,
  );
  assert.equal(state.warning.level, expected.level, workload.name);
}

async function assertReopened(file, settings, expectedFor) {
  const states = [];
  for (const [index, workload] of WORKLOADS.entries()) {
    const state = await flowFor(file, workload).open();
    assertWorkloadState(
      state,
      workload,
      settings,
      expectedFor(workload, index),
    );
    states.push(state);
  }
  return states;
}

test("fractional score settings survive reopen, multiplier edits, rejection, and reset", async () => {
  const file = memorySettingsFile();
  const firstFlows = WORKLOADS.map((workload) => flowFor(file, workload));

  for (const [index, workload] of WORKLOADS.entries()) {
    const opened = await firstFlows[index].open();
    assert.deepEqual(opened.settings, DEFAULT_SCORE_SETTINGS);
  }
  assert.equal(file.snapshot().writes, 0);

  const firstSave = await firstFlows[0].handle(actionFor(SETTINGS_AT_BOUNDARY));
  assert.deepEqual(firstSave.settings, SETTINGS_AT_BOUNDARY);
  assert.equal(file.snapshot().writes, 1);
  assertWorkloadState(firstSave, WORKLOADS[0], SETTINGS_AT_BOUNDARY, {
    display: "2.1",
    rawScore: 2.06,
    level: "warning",
  });

  const reopenedAtBoundary = await assertReopened(
    file,
    SETTINGS_AT_BOUNDARY,
    (_workload, index) =>
      index === 0
        ? { display: "2.1", rawScore: 2.06, level: "warning" }
        : { display: "2", rawScore: 2, level: "good" },
  );
  assert.ok(
    reopenedAtBoundary[0].score.rawScore < SETTINGS_AT_BOUNDARY.warning,
  );
  assert.equal(reopenedAtBoundary[1].score.display, "2");
  assert.equal(reopenedAtBoundary[1].warning.level, "good");

  const editorFlow = flowFor(file, WORKLOADS[1]);
  await editorFlow.open();
  const beforeInvalid = file.snapshot();
  const invalid = await editorFlow.handle({
    action: ["save-levels"],
    warning: ["2.2"],
    slowDown: ["2.1"],
    strongWarning: ["2.3"],
    multiplier: ["5"],
  });
  assert.match(invalid.problems[0], /lower than slow down limit/i);
  assert.deepEqual(invalid.settings, SETTINGS_AT_BOUNDARY);
  assertWorkloadState(
    invalid,
    WORKLOADS[1],
    SETTINGS_AT_BOUNDARY,
    {
      display: "2",
      rawScore: 2,
      level: "good",
    },
    invalid.problems,
  );
  assert.deepEqual(file.snapshot(), beforeInvalid);
  await assertReopened(file, SETTINGS_AT_BOUNDARY, (_workload, index) =>
    index === 0
      ? { display: "2.1", rawScore: 2.06, level: "warning" }
      : { display: "2", rawScore: 2, level: "good" },
  );

  const multiplierEdit = await editorFlow.handle(
    actionFor(SETTINGS_WITH_CHANGED_MULTIPLIER),
  );
  assertWorkloadState(
    multiplierEdit,
    WORKLOADS[1],
    SETTINGS_WITH_CHANGED_MULTIPLIER,
    { display: "2.2", rawScore: 2.2, level: "slow-down" },
  );
  const changedReopen = await assertReopened(
    file,
    SETTINGS_WITH_CHANGED_MULTIPLIER,
    (workload) =>
      workload.changedDisplay === undefined
        ? { display: "2.3", rawScore: 2.272, level: "strong-warning" }
        : {
            display: workload.changedDisplay,
            rawScore: workload.changedRawScore,
            level: workload.changedLevel,
          },
  );
  assert.ok(Math.abs(changedReopen[0].score.rawScore - 2.272) < 1e-12);
  assert.equal(changedReopen[1].warning.level, "slow-down");

  const reset = await firstFlows[0].handle({ action: ["reset-levels"] });
  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(reset.problems, []);
  assert.deepEqual(JSON.parse(file.snapshot().content), DEFAULT_SCORE_SETTINGS);
  await assertReopened(file, DEFAULT_SCORE_SETTINGS, (_workload, index) =>
    index === 0
      ? { display: "2.1", rawScore: 2.06, level: "good" }
      : { display: "2", rawScore: 2, level: "good" },
  );
});
