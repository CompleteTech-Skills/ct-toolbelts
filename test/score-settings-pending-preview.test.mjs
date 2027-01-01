import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("queued invalid edit keeps committed settings across load snapshots", async () => {
  let finishReplace;
  let signalReplaceStarted;
  const replaceStarted = new Promise((resolve) => {
    signalReplaceStarted = resolve;
  });
  const writes = [];
  let content;
  const file = {
    async read() {
      return content;
    },
    replace(text) {
      writes.push(text);
      if (writes.length > 1) {
        content = text;
        return Promise.resolve();
      }
      signalReplaceStarted();
      return new Promise((resolve) => {
        finishReplace = () => {
          content = text;
          resolve();
        };
      });
    },
  };
  const firstSnapshot = {
    items: loadedTools(20, 900),
    totalContext: 200_000,
  };
  const secondSnapshot = {
    items: loadedTools(20, 300),
    totalContext: 200_000,
  };
  const flow = createScorePreferencesFlow({
    file,
    loadInput: firstSnapshot,
    estimate: false,
    personPresent: false,
  });

  const initial = await flow.open();
  assert.equal(initial.score.display, "32.5");
  assert.equal(initial.warning.level, "warning");

  const saving = flow.handle({
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["40"],
    strongWarning: ["75"],
    multiplier: ["8"],
  });
  const invalid = flow.handle({
    action: ["save-levels"],
    warning: ["40"],
    slowDown: ["40"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });

  await replaceStarted;
  assert.equal(writes.length, 1);
  assert.equal(content, undefined);
  assert.equal(typeof finishReplace, "function");
  finishReplace();

  const committed = await saving;
  assert.deepEqual(committed.settings, {
    warning: 25,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 8,
  });
  assert.equal(committed.score.display, "46");
  assert.equal(committed.warning.score, "46");
  assert.equal(committed.warning.level, "slow-down");

  const rejected = await invalid;
  assert.deepEqual(rejected.settings, committed.settings);
  assert.deepEqual(rejected.score, committed.score);
  assert.deepEqual(rejected.warning, committed.warning);
  assert.match(rejected.problems[0], /lower than slow down limit/i);
  assert.equal(rejected.view.announcement, rejected.problems.join(" "));
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(content), committed.settings);

  const secondFlow = createScorePreferencesFlow({
    file,
    loadInput: secondSnapshot,
    estimate: false,
    personPresent: false,
  });
  const second = await secondFlow.open();
  assert.deepEqual(second.settings, committed.settings);
  assert.equal(second.score.display, "22");
  assert.equal(second.warning.score, "22");
  assert.equal(second.warning.level, "good");
  assert.equal(second.warning.message, null);

  const restored = await secondFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.display, "17.5");
  assert.equal(restored.warning.score, "17.5");
  assert.equal(restored.warning.level, "good");
  assert.deepEqual(JSON.parse(content), DEFAULT_SCORE_SETTINGS);
});
