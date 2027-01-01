import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
  let writes = 0;
  let rejectNextWrite = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    rejectNextWrite() {
      rejectNextWrite = true;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes += 1;
      if (rejectNextWrite) {
        rejectNextWrite = false;
        throw new Error("in-memory settings write rejected");
      }
      content = text;
    },
  };
}

function makeFlow(file, tokens = 8_120) {
  return createScorePreferencesFlow({
    file,
    loadInput: {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: tokens / 20,
        loaded: true,
      })),
      totalContext: 200_000,
    },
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

async function assertScore(file, tokens, display, level) {
  const state = await makeFlow(file, tokens).open();
  assert.equal(state.score.display, display);
  assert.equal(state.warning.level, level);
  return state;
}

test("reopening after rejected restore keeps saved thresholds and multiplier", async () => {
  const file = memoryFile();
  const flow = makeFlow(file);
  await flow.open();

  const custom = {
    warning: 30.3,
    slowDown: 40.7,
    strongWarning: 60.9,
    multiplier: 10,
  };
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["30.3"],
    slowDown: ["40.7"],
    strongWarning: ["60.9"],
    multiplier: ["10"],
  });
  assert.deepEqual(saved.settings, custom);
  assert.deepEqual(JSON.parse(file.content), custom);
  assert.equal(file.writes, 1);

  const contentBeforeInvalidSubmission = file.content;
  const invalid = await flow.handle({
    action: ["save-levels"],
    warning: ["30.3"],
    slowDown: ["30.3"],
    strongWarning: ["60.9"],
    multiplier: ["10"],
  });
  assert.deepEqual(invalid.settings, custom);
  assert.notDeepEqual(invalid.problems, []);
  assert.equal(file.writes, 1);
  assert.equal(file.content, contentBeforeInvalidSubmission);

  file.rejectNextWrite();
  const failedRestore = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(failedRestore.settings, custom);
  assert.match(
    failedRestore.problems[0],
    /could not restore default score settings\. previous values were kept\./i,
  );
  assert.equal(
    failedRestore.view.announcement,
    failedRestore.problems.join(" "),
  );
  assert.match(renderPage(failedRestore.view), /role="alert"/);
  assertSettingsView(failedRestore, custom);
  assert.equal(file.writes, 2);
  assert.deepEqual(JSON.parse(file.content), custom);

  const reopenedCustomFlow = makeFlow(file);
  const reopenedCustom = await reopenedCustomFlow.open();
  assert.deepEqual(reopenedCustom.settings, custom);
  assertSettingsView(reopenedCustom, custom);
  assert.deepEqual(reopenedCustom.problems, []);
  await assertScore(file, 8_080, "30.2", "good");
  await assertScore(file, 8_120, "30.3", "warning");

  const restored = await reopenedCustomFlow.handle({
    action: ["reset-levels"],
  });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assertSettingsView(restored, DEFAULT_SCORE_SETTINGS);
  assert.equal(file.writes, 3);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

  const reopenedDefaultsFlow = makeFlow(file);
  const reopenedDefaults = await reopenedDefaultsFlow.open();
  assert.deepEqual(reopenedDefaults.settings, DEFAULT_SCORE_SETTINGS);
  assertSettingsView(reopenedDefaults, DEFAULT_SCORE_SETTINGS);
  await assertScore(file, 11_920, "24.9", "good");
  await assertScore(file, 12_000, "25", "warning");
});
