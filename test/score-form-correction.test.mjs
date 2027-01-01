import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) throw new Error("write failed");
      writes.push(text);
      content = text;
    },
  };
}

function input(file) {
  return createScorePreferencesFlow({
    file,
    loadInput: {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: 900,
        loaded: true,
      })),
      totalContext: 200_000,
    },
    estimate: true,
    personPresent: false,
  });
}

test("redisplays a single submitted correction while score and warning use saved settings", async () => {
  const file = memoryFile(undefined);
  const flow = input(file);
  const saved = await flow.open();

  const result = await flow.handle({
    action: ["save-levels"],
    warning: ["30"],
    slowDown: ["20"],
    strongWarning: ["80"],
    multiplier: ["9"],
  });

  assert.ok(result.problems.length > 0);
  assert.deepEqual(result.settings, saved.settings);
  assert.deepEqual(result.score, saved.score);
  assert.deepEqual(result.warning, saved.warning);
  assert.equal(file.writes.length, 0);
  const html = renderPage(result.view);
  assert.match(html, /name="warning"[^>]*value="30"/);
  assert.match(html, /name="slowDown"[^>]*value="20"/);
  assert.match(html, /name="multiplier"[^>]*value="9"/);

  const corrected = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["30"],
    strongWarning: ["80"],
    multiplier: ["9"],
  });
  assert.equal(corrected.settings.multiplier, 9);
  assert.equal(file.writes.length, 1);
});

test("preserves fields after failed save, resets to defaults, and reopens saved values", async () => {
  const file = memoryFile(undefined);
  const flow = input(file);
  await flow.open();
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["15"],
    slowDown: ["30"],
    strongWarning: ["50"],
    multiplier: ["5"],
  });

  file.failReplace = true;
  const failed = await flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["7"],
  });
  assert.deepEqual(failed.settings, saved.settings);
  assert.deepEqual(failed.score, saved.score);
  assert.deepEqual(failed.warning, saved.warning);
  assert.match(renderPage(failed.view), /name="multiplier"[^>]*value="7"/);

  file.failReplace = false;
  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.match(renderPage(restored.view), /name="multiplier"[^>]*value="5"/);

  const reopened = await input(file).open();
  assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);
});

test("ambiguous repeated fields fall back to saved values and invalid input writes nothing", async () => {
  const file = memoryFile(undefined);
  const flow = input(file);
  const saved = await flow.open();
  const result = await flow.handle({
    action: ["save-levels"],
    warning: ["1", "90"],
    slowDown: ["40"],
    strongWarning: ["80"],
    multiplier: ["not a number"],
  });

  assert.deepEqual(result.settings, saved.settings);
  assert.deepEqual(result.score, saved.score);
  assert.deepEqual(result.warning, saved.warning);
  assert.equal(file.writes.length, 0);
  const html = renderPage(result.view);
  assert.match(html, /name="warning"[^>]*value="25"/);
  assert.match(html, /name="slowDown"[^>]*value="40"/);
  assert.match(html, /name="multiplier"[^>]*value="not a number"/);

  const reopened = await input(file).open();
  assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);
});
