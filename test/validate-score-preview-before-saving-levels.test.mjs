import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

const previous = {
  warning: 30,
  slowDown: 60,
  strongWarning: 90,
  multiplier: 2,
};
const proposed = {
  warning: 10,
  slowDown: 20,
  strongWarning: 25,
  multiplier: 4,
};
const edit = {
  action: ["save-levels"],
  warning: ["10"],
  slowDown: ["20"],
  strongWarning: ["25"],
  multiplier: ["4"],
};
const reset = { action: ["reset-levels"] };

function preferencesInput() {
  let content = JSON.stringify(previous);
  return {
    file: {
      writes: 0,
      fail: false,
      async read() {
        return content;
      },
      async replace(text) {
        this.writes++;
        if (this.fail) throw new Error("Write failed");
        content = text;
      },
    },
    loadInput: {
      items: [{ kind: "tool", tokens: 10_975, loaded: true }],
      totalContext: 100_000,
    },
    estimate: false,
    personPresent: false,
  };
}

test("a valid edit cannot write when the resident count lacks a token total", async () => {
  const input = preferencesInput();
  const flow = createScorePreferencesFlow(input);
  const before = await flow.open();
  input.loadInput.residentCount = 1;
  await assert.rejects(flow.handle(edit), /residentTokens and residentCount/);
  assert.equal(input.file.writes, 0);

  delete input.loadInput.residentCount;
  const invalid = await flow.handle({ ...edit, warning: ["20"] });
  assert.deepEqual(invalid.settings, previous);
  assert.deepEqual(invalid.score, before.score);
  assert.match(invalid.view.announcement, /lower than slow down limit/);
  assert.match(renderPage(invalid.view), /id="score-setting-warning-error"/);
  assert.deepEqual(await createScorePreferencesFlow(input).open(), before);
  assert.equal(input.file.writes, 0);
});

test("an invalid item size leaves custom levels intact on reset", async () => {
  const input = preferencesInput();
  const flow = createScorePreferencesFlow(input);
  const before = await flow.open();
  const item = input.loadInput.items[0];
  item.tokens = -1;
  await assert.rejects(flow.handle(reset), /item tokens/);
  assert.equal(input.file.writes, 0);

  item.tokens = 10_975;
  assert.deepEqual(await createScorePreferencesFlow(input).open(), before);
  const restored = await flow.handle(reset);
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(await createScorePreferencesFlow(input).open(), restored);
  assert.equal(input.file.writes, 1);
});

test("a queued correction writes once and uses its captured load at the displayed boundary", async () => {
  const input = preferencesInput();
  const flow = createScorePreferencesFlow(input);
  input.loadInput.residentTokens = 1_000;
  const rejected = assert.rejects(
    flow.handle(edit),
    /residentTokens and residentCount/,
  );
  input.loadInput.residentCount = 1;
  const saving = flow.handle(edit);
  input.loadInput.items[0].tokens = 0;
  input.personPresent = true;

  const [, saved] = await Promise.all([rejected, saving]);
  assert.equal(input.file.writes, 1);
  assert.deepEqual(saved.settings, proposed);
  // (2 items + 4 × 11.975 percent) / 2 rounds from 24.95 to 25.
  assert.ok(Math.abs(saved.score.rawScore - 24.95) < 1e-12);
  assert.equal(saved.score.display, "25");
  assert.equal(saved.score.level, "strong-warning");
  assert.equal(saved.warning.score, "25");
  assert.equal(saved.warning.level, "strong-warning");
  assert.equal(saved.warning.confirm, "waiting");
  assert.deepEqual(saved.problems, []);
  assert.match(renderPage(saved.view), /name="multiplier"[^>]*value="4"/);
  const reopened = await createScorePreferencesFlow(input).open();
  assert.deepEqual(reopened.settings, proposed);
});

test("unknown context permits both saving and restoring levels", async () => {
  const input = preferencesInput();
  delete input.loadInput.totalContext;
  const flow = createScorePreferencesFlow(input);

  for (const [action, settings] of [
    [edit, proposed],
    [reset, DEFAULT_SCORE_SETTINGS],
  ]) {
    const state = await flow.handle(action);
    assert.deepEqual(state.settings, settings);
    assert.equal(state.score.display, "unknown");
    assert.equal(state.score.level, null);
    assert.equal(state.warning.level, null);
    assert.deepEqual(state.problems, []);
    assert.deepEqual(await createScorePreferencesFlow(input).open(), state);
  }
  assert.equal(input.file.writes, 2);
});

test("storage failures show inline feedback with the previous score and levels", async () => {
  const input = preferencesInput();
  const flow = createScorePreferencesFlow(input);
  const before = await flow.open();
  input.file.fail = true;

  for (const [action, message] of [
    [edit, /Could not save/],
    [reset, /Could not restore/],
  ]) {
    const failed = await flow.handle(action);
    assert.match(failed.view.announcement, message);
    assert.deepEqual(failed.settings, previous);
    assert.deepEqual(failed.score, before.score);
    assert.deepEqual(failed.warning, before.warning);
  }
  assert.equal(input.file.writes, 2);
  assert.deepEqual(await createScorePreferencesFlow(input).open(), before);
});
