import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let reads = 0;
  let failRead = false;
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    get reads() {
      return reads;
    },
    set failRead(value) {
      failRead = value;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      reads += 1;
      if (failRead) {
        throw new Error("EIO: temporary read failure");
      }
      return content;
    },
    async replace(text) {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
      writes.push(text);
      content = text;
    },
  };
}

const DEFAULT_LOAD_INPUT = {
  items: loadedTools(20, 900),
  totalContext: 200_000,
};

const CUSTOM_SETTINGS = {
  warning: 20,
  slowDown: 40,
  strongWarning: 60,
  multiplier: 10,
};

const RECOVERY_CASES = [
  {
    name: "malformed JSON",
    initial: "{not valid json",
    failReadInitially: false,
    expectedProblem: /not valid json/i,
  },
  {
    name: "valid object with descending levels",
    initial:
      JSON.stringify(
        { warning: 75, slowDown: 50, strongWarning: 25, multiplier: 5 },
        null,
        2,
      ) + "\n",
    failReadInitially: false,
    expectedProblem: /lower than/i,
  },
  {
    name: "transient read failure",
    initial:
      JSON.stringify(
        { warning: 15, slowDown: 30, strongWarning: 45, multiplier: 8 },
        null,
        2,
      ) + "\n",
    failReadInitially: true,
    expectedProblem: /could not read/i,
  },
];

test("recovers from unreadable or invalid saved settings via explicit restore", async (t) => {
  for (const scenario of RECOVERY_CASES) {
    await t.test(scenario.name, async () => {
      const file = memoryFile(scenario.initial);
      file.failRead = scenario.failReadInitially;

      const editor = createScorePreferencesFlow({
        file,
        loadInput: DEFAULT_LOAD_INPUT,
        estimate: false,
        personPresent: true,
      });

      // Open shows a problem and the default preview without overwriting the store.
      const opened = await editor.open();
      assert.deepEqual(opened.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(opened.score.display, "32.5");
      assert.equal(opened.score.level, "warning");
      assert.equal(opened.warning.level, "warning");
      assert.equal(opened.warning.confirm, "none");
      assert.equal(opened.warning.note, null);
      assert.equal(opened.problems.length, 1);
      assert.match(opened.problems[0], scenario.expectedProblem);
      assert.equal(opened.view.announcement, opened.problems[0]);
      assert.match(renderPage(opened.view), /role="alert"/);
      assert.equal(file.writes.length, 0);
      assert.equal(file.content, scenario.initial);

      // Failed explicit restore keeps defaults, reports the error, and does not overwrite.
      file.failReplace = true;
      const failedRestore = await editor.handle({
        action: ["reset-levels"],
      });
      assert.deepEqual(failedRestore.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(failedRestore.score.display, "32.5");
      assert.equal(failedRestore.score.level, "warning");
      assert.equal(failedRestore.warning.level, "warning");
      assert.equal(failedRestore.warning.confirm, "none");
      assert.equal(failedRestore.problems.length, 1);
      assert.match(failedRestore.problems[0], /could not restore/i);
      assert.equal(failedRestore.view.announcement, failedRestore.problems[0]);
      assert.equal(file.writes.length, 0);
      assert.equal(file.content, scenario.initial);

      // Retrying explicit restore succeeds once the store is writable and readable again.
      file.failReplace = false;
      file.failRead = false;
      const restored = await editor.handle({ action: ["reset-levels"] });
      assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(restored.score.display, "32.5");
      assert.equal(restored.score.level, "warning");
      assert.equal(restored.warning.level, "warning");
      assert.equal(restored.warning.confirm, "none");
      assert.deepEqual(restored.problems, []);
      assert.equal(restored.view.announcement, null);
      assert.equal(file.writes.length, 1);
      assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

      // Reopen on the same store and verify stored defaults, preview score, and cleared problems.
      const reopenedEditor = createScorePreferencesFlow({
        file,
        loadInput: DEFAULT_LOAD_INPUT,
        estimate: false,
        personPresent: true,
      });
      const reopened = await reopenedEditor.open();
      assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(reopened.score.display, "32.5");
      assert.equal(reopened.score.level, "warning");
      assert.equal(reopened.warning.level, "warning");
      assert.equal(reopened.warning.confirm, "none");
      assert.deepEqual(reopened.problems, []);
      assert.equal(reopened.view.announcement, null);

      // Submit a valid custom set to confirm the editor remains usable.
      const customized = await reopenedEditor.handle({
        action: ["save-levels"],
        warning: [String(CUSTOM_SETTINGS.warning)],
        slowDown: [String(CUSTOM_SETTINGS.slowDown)],
        strongWarning: [String(CUSTOM_SETTINGS.strongWarning)],
        multiplier: [String(CUSTOM_SETTINGS.multiplier)],
      });
      assert.deepEqual(customized.settings, CUSTOM_SETTINGS);
      assert.equal(customized.score.display, "55");
      assert.equal(customized.score.level, "slow-down");
      assert.equal(customized.warning.level, "slow-down");
      assert.equal(customized.warning.confirm, "none");
      assert.deepEqual(customized.problems, []);
      assert.equal(customized.view.announcement, null);
      assert.equal(file.writes.length, 2);
      assert.deepEqual(JSON.parse(file.content), CUSTOM_SETTINGS);
    });
  }
});
