import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
  let failNextReplace = false;
  return {
    get content() {
      return content;
    },
    failNextReplace() {
      failNextReplace = true;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failNextReplace) {
        failNextReplace = false;
        throw new Error("EIO: in-memory write failed");
      }
      content = text;
    },
  };
}

const loadInput = {
  items: Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 900,
    loaded: true,
  })),
  totalContext: 200_000,
};

function makeFlow(file) {
  return createScorePreferencesFlow({
    file,
    loadInput,
    estimate: true,
    personPresent: true,
  });
}

function assertSettingsView(state, values) {
  const markup = renderPage(state.view);
  for (const [name, value] of Object.entries(values)) {
    assert.match(
      markup,
      new RegExp(`<input id="score-setting-${name}"[^>]*value="${value}">`),
    );
  }
}

test("failed default reset keeps saved preferences until a reopened flow retries successfully", async () => {
  const file = memoryFile();
  const firstFlow = makeFlow(file);
  const initial = await firstFlow.open();
  assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(initial.score.display, "32.5");
  assert.equal(initial.warning.level, "warning");
  assert.equal(initial.warning.confirm, "none");

  const custom = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 10,
  };
  const saved = await firstFlow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["10"],
  });
  assert.deepEqual(saved.settings, custom);
  assert.equal(saved.score.display, "55");
  assert.equal(saved.warning.level, "strong-warning");
  assert.equal(saved.warning.confirm, "click");
  assert.deepEqual(JSON.parse(file.content), custom);

  file.failNextReplace();
  const failed = await firstFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(failed.settings, custom);
  assert.equal(failed.settings.multiplier, 10);
  assert.equal(failed.score.display, "55");
  assert.equal(failed.warning.level, "strong-warning");
  assert.equal(failed.warning.confirm, "click");
  assert.equal(failed.problems.length, 1);
  assert.match(failed.problems[0], /could not restore default score settings/i);
  assert.equal(failed.view.announcement, failed.problems.join(" "));
  assert.match(renderPage(failed.view), /role="alert"/);
  assertSettingsView(failed, custom);
  assert.deepEqual(JSON.parse(file.content), custom);

  const reopenedFlow = makeFlow(file);
  const reopenedBeforeRetry = await reopenedFlow.open();
  assert.deepEqual(reopenedBeforeRetry.settings, custom);
  assert.equal(reopenedBeforeRetry.settings.multiplier, 10);
  assert.equal(reopenedBeforeRetry.score.display, "55");
  assert.equal(reopenedBeforeRetry.warning.level, "strong-warning");
  assert.equal(reopenedBeforeRetry.warning.confirm, "click");
  assert.deepEqual(reopenedBeforeRetry.problems, []);
  assertSettingsView(reopenedBeforeRetry, custom);

  const restored = await reopenedFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.display, "32.5");
  assert.equal(restored.warning.level, "warning");
  assert.equal(restored.warning.confirm, "none");
  assert.deepEqual(restored.problems, []);
  assert.equal(restored.view.announcement, null);
  assertSettingsView(restored, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

  const finalState = await makeFlow(file).open();
  assert.deepEqual(finalState.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(finalState.score.display, "32.5");
  assert.equal(finalState.warning.level, "warning");
  assert.equal(finalState.warning.confirm, "none");
  assert.deepEqual(finalState.problems, []);
  assert.equal(finalState.view.announcement, null);
});
