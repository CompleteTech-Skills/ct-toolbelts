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
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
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

test("independent preference flows refresh shared settings after save, invalid submit, and reset", async () => {
  const file = memoryFile(undefined);
  const loadInput = { items: loadedTools(20, 900), totalContext: 200_000 };
  const firstFlow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: true,
  });
  const secondFlow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: true,
  });

  const firstInitial = await firstFlow.open();
  const secondInitial = await secondFlow.open();
  assert.deepEqual(firstInitial.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(secondInitial.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(firstInitial.score.display, "32.5");
  assert.equal(secondInitial.score.display, "32.5");

  const saved = await firstFlow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["10"],
  });
  const changedSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 10,
  };
  assert.deepEqual(saved.settings, changedSettings);
  assert.equal(saved.score.display, "55");
  assert.equal(saved.warning.level, "slow-down");

  const secondReopened = await secondFlow.open();
  assert.deepEqual(secondReopened.settings, changedSettings);
  assert.equal(secondReopened.score.display, "55");
  assert.equal(secondReopened.warning.level, "slow-down");
  const changedHtml = renderPage(secondReopened.view);
  assert.match(changedHtml, /name="warning"[^>]*value="20"/);
  assert.match(changedHtml, /name="slowDown"[^>]*value="40"/);
  assert.match(changedHtml, /name="strongWarning"[^>]*value="60"/);
  assert.match(changedHtml, /name="multiplier"[^>]*value="10"/);

  const contentBeforeInvalid = file.content;
  const writesBeforeInvalid = file.writes.length;
  const invalid = await secondFlow.handle({
    action: ["save-levels"],
    warning: ["60"],
    slowDown: ["40"],
    strongWarning: ["75"],
    multiplier: ["2"],
  });
  assert.deepEqual(invalid.settings, changedSettings);
  assert.equal(invalid.score.display, "55");
  assert.equal(invalid.warning.level, "slow-down");
  assert.ok(invalid.problems.length > 0);
  assert.match(invalid.problems.join(" "), /lower than slow down limit/i);
  assert.equal(file.content, contentBeforeInvalid);
  assert.equal(file.writes.length, writesBeforeInvalid);

  const reset = await secondFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(reset.score.display, "32.5");
  assert.equal(reset.warning.level, "warning");

  const firstReopened = await firstFlow.open();
  assert.deepEqual(firstReopened.settings, {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.equal(firstReopened.score.display, "32.5");
  assert.equal(firstReopened.warning.level, "warning");
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  const defaultsHtml = renderPage(firstReopened.view);
  assert.match(defaultsHtml, /name="warning"[^>]*value="25"/);
  assert.match(defaultsHtml, /name="slowDown"[^>]*value="50"/);
  assert.match(defaultsHtml, /name="strongWarning"[^>]*value="75"/);
  assert.match(defaultsHtml, /name="multiplier"[^>]*value="5"/);
});
