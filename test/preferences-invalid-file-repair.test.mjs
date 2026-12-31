import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

const validSettings = {
  warning: 20,
  slowDown: 30,
  strongWarning: 40,
  multiplier: 10,
};

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get writes() {
      return [...writes];
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

function flowFor(file, loadInput) {
  return createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: true,
  });
}

const initialLoad = {
  items: Array.from({ length: 2 }, () => ({
    kind: "tool",
    tokens: 1_500,
    loaded: true,
  })),
  totalContext: 100_000,
};

const reopenedLoad = {
  items: Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 900,
    loaded: true,
  })),
  totalContext: 200_000,
};

const damagedDocuments = [
  {
    name: "truncated text",
    text: '{"warning":25,',
    problem: /not valid JSON; using defaults/i,
  },
  {
    name: "incomplete settings object",
    text: '{"warning":25,"slowDown":50}',
    problem:
      /invalid:.*strong warning limit is missing.*multiplier is missing.*using defaults/i,
  },
  {
    name: "full object with out-of-order levels",
    text: '{"warning":60,"slowDown":50,"strongWarning":75,"multiplier":5}',
    problem:
      /invalid:.*warning limit must be lower than slow down limit.*using defaults/i,
  },
];

function assertInitialPreview(state, expectedProblem) {
  assert.deepEqual(state.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(state.score.display, "8.5");
  assert.equal(state.warning.level, "good");
  assert.equal(state.warning.confirm, "none");
  assert.equal(state.warning.message, null);
  assert.equal(state.problems.length, 1);
  assert.match(state.problems[0], expectedProblem);
  assert.equal(state.view.announcement, state.problems.join(" "));
}

test("repairs damaged settings only after a successful user action", async (t) => {
  for (const damaged of damagedDocuments) {
    await t.test(damaged.name, async () => {
      const file = memoryFile(damaged.text);
      const flow = flowFor(file, initialLoad);

      const opened = await flow.open();
      assertInitialPreview(opened, damaged.problem);
      assert.deepEqual(file.writes, []);
      assert.equal(file.content, damaged.text);

      const rejected = await flow.handle({
        action: ["save-levels"],
        warning: ["40"],
        slowDown: ["40"],
        strongWarning: ["60"],
        multiplier: ["5"],
      });
      assert.deepEqual(rejected.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(rejected.score.display, "8.5");
      assert.equal(rejected.warning.level, "good");
      assert.match(rejected.problems.join(" "), /lower than slow down limit/i);
      assert.deepEqual(file.writes, []);
      assert.equal(file.content, damaged.text);

      const saved = await flow.handle({
        action: ["save-levels"],
        warning: ["20"],
        slowDown: ["30"],
        strongWarning: ["40"],
        multiplier: ["10"],
      });
      assert.deepEqual(saved.settings, validSettings);
      assert.deepEqual(saved.problems, []);
      assert.deepEqual(file.writes, [
        JSON.stringify(validSettings, null, 2) + "\n",
      ]);
      assert.deepEqual(JSON.parse(file.content), validSettings);

      const reopened = await flowFor(file, reopenedLoad).open();
      assert.deepEqual(reopened.settings, validSettings);
      assert.equal(reopened.score.display, "55");
      assert.equal(reopened.score.level, "strong-warning");
      assert.equal(reopened.warning.score, "55");
      assert.equal(reopened.warning.level, "strong-warning");
      assert.equal(reopened.warning.label, "Strong warning");
      assert.equal(reopened.warning.confirm, "click");
      assert.deepEqual(reopened.problems, []);
      assert.equal(file.writes.length, 1);
    });
  }
});

test("explicitly restores defaults from damaged settings only when restore succeeds", async (t) => {
  for (const damaged of damagedDocuments) {
    await t.test(damaged.name, async () => {
      const file = memoryFile(damaged.text);
      const flow = flowFor(file, initialLoad);

      const opened = await flow.open();
      assertInitialPreview(opened, damaged.problem);

      const restored = await flow.handle({ action: ["reset-levels"] });
      assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(restored.score.display, "8.5");
      assert.equal(restored.warning.level, "good");
      assert.equal(restored.warning.confirm, "none");
      assert.deepEqual(restored.problems, []);
      assert.deepEqual(file.writes, [
        JSON.stringify(DEFAULT_SCORE_SETTINGS, null, 2) + "\n",
      ]);
      assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

      const reopened = await flowFor(file, reopenedLoad).open();
      assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(reopened.score.display, "32.5");
      assert.equal(reopened.warning.level, "warning");
      assert.equal(reopened.warning.label, "Warning");
      assert.equal(reopened.warning.confirm, "none");
      assert.deepEqual(reopened.problems, []);
      assert.equal(file.writes.length, 1);
    });
  }
});
