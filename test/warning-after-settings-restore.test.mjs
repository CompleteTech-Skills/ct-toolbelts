import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const loadInput = {
  items: Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 900,
    loaded: true,
  })),
  totalContext: 200_000,
};

const customLevels = {
  warning: ["10"],
  slowDown: ["20"],
  strongWarning: ["30"],
  multiplier: ["5"],
};

function memoryFile() {
  let content;
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) throw new Error("EIO: in-memory write failed");
      content = text;
    },
  };
}

function assertWarning(state, expected) {
  assert.equal(state.score.display, "32.5");
  assert.equal(state.warning.score, "32.5");
  assert.equal(state.warning.level, expected.level);
  assert.equal(state.warning.label, expected.label);
  assert.equal(state.warning.symbol, expected.symbol);
  assert.equal(state.warning.message, expected.message);
  assert.equal(
    state.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.equal(state.warning.confirm, expected.confirm);
  assert.deepEqual(
    state.warning,
    describeScore(state.score, {
      estimate: true,
      personPresent: expected.confirm !== "waiting",
    }),
  );
  assert.equal(scoreWarningText(state.warning), expected.text);
}

test("restoring defaults drops the strong warning at the same score for present and absent viewers", async (t) => {
  for (const viewer of [
    {
      name: "present",
      personPresent: true,
      strongConfirm: "click",
    },
    {
      name: "absent",
      personPresent: false,
      strongConfirm: "waiting",
    },
  ]) {
    await t.test(viewer.name, async () => {
      const file = memoryFile();
      const flow = createScorePreferencesFlow({
        file,
        loadInput,
        estimate: true,
        personPresent: viewer.personPresent,
      });

      const initial = await flow.open();
      assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
      assertWarning(initial, {
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: "Results may suffer with this much loaded.",
        confirm: "none",
        text: "32.5 Warning Results may suffer with this much loaded. Estimate: the agent did not report its context size.",
      });

      const strong = await flow.handle({
        action: ["save-levels"],
        ...customLevels,
      });
      assert.deepEqual(strong.settings, {
        warning: 10,
        slowDown: 20,
        strongWarning: 30,
        multiplier: 5,
      });
      assertWarning(strong, {
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message:
          "Hey bro, slow down. This may not perform as well as you think.",
        confirm: viewer.strongConfirm,
        text: "32.5 Strong warning Hey bro, slow down. This may not perform as well as you think. Estimate: the agent did not report its context size.",
      });

      file.failReplace = true;
      const failedRestore = await flow.handle({ action: ["reset-levels"] });
      assert.deepEqual(failedRestore.settings, strong.settings);
      assert.deepEqual(failedRestore.warning, strong.warning);
      assert.equal(failedRestore.score.display, "32.5");
      assert.equal(failedRestore.problems.length, 1);
      assert.match(failedRestore.problems[0], /could not restore/i);
      assertWarning(failedRestore, {
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message:
          "Hey bro, slow down. This may not perform as well as you think.",
        confirm: viewer.strongConfirm,
        text: "32.5 Strong warning Hey bro, slow down. This may not perform as well as you think. Estimate: the agent did not report its context size.",
      });

      file.failReplace = false;
      const restored = await flow.handle({ action: ["reset-levels"] });
      assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
      assertWarning(restored, {
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: "Results may suffer with this much loaded.",
        confirm: "none",
        text: "32.5 Warning Results may suffer with this much loaded. Estimate: the agent did not report its context size.",
      });
      assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

      const reopenedFlow = createScorePreferencesFlow({
        file,
        loadInput,
        estimate: true,
        personPresent: viewer.personPresent,
      });
      const reopened = await reopenedFlow.open();
      assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);
      assertWarning(reopened, {
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: "Results may suffer with this much loaded.",
        confirm: "none",
        text: "32.5 Warning Results may suffer with this much loaded. Estimate: the agent did not report its context size.",
      });

      const subsequentStrong = await reopenedFlow.handle({
        action: ["save-levels"],
        ...customLevels,
      });
      assertWarning(subsequentStrong, {
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message:
          "Hey bro, slow down. This may not perform as well as you think.",
        confirm: viewer.strongConfirm,
        text: "32.5 Strong warning Hey bro, slow down. This may not perform as well as you think. Estimate: the agent did not report its context size.",
      });
    });
  }
});
