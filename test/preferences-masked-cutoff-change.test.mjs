import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { scoreSettingsSingleEditEffects } from "../packages/picker/src/score-settings-single-edit-effects.ts";

function tools(tokens) {
  return {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens,
      loaded: true,
    })),
    totalContext: 200_000,
  };
}

const load = tools(900);
const neighbor = tools(901);
const limits = { warning: 40, slowDown: 55.1, strongWarning: 85 };
const combined = { ...limits, multiplier: 10 };

function memoryFile(initial) {
  const writes = [];
  return {
    writes,
    async read() {
      return writes.at(-1) ?? JSON.stringify(initial);
    },
    async replace(text) {
      writes.push(text);
    },
  };
}

function preferences(file, loadInput = load) {
  return createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: true,
  });
}

function saveValues(settings) {
  return {
    action: ["save-levels"],
    warning: [String(settings.warning)],
    slowDown: [String(settings.slowDown)],
    strongWarning: [String(settings.strongWarning)],
    multiplier: [String(settings.multiplier)],
  };
}

function* inputs(nodes) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === "input" && node.attrs.type === "text") yield node.attrs;
    yield* inputs(node.children);
  }
}

function formValues(view, invalidNames = []) {
  const fields = [...inputs(view.body)];
  const invalid = fields.filter((field) => field["aria-invalid"] === "true");
  assert.deepEqual(invalid.map((field) => field.name).sort(), invalidNames);
  return {
    action: ["save-levels"],
    ...Object.fromEntries(fields.map(({ name, value }) => [name, [value]])),
  };
}

function checkScore(score, raw, display, level) {
  assert.equal(score.rawScore, raw);
  assert.equal(score.display, display);
  assert.equal(score.level, level);
}

function checkState(state, input, settings, raw, display, level, label) {
  assert.deepEqual(state.problems, []);
  assert.equal(state.view.announcement, null);
  assert.deepEqual(state.settings, settings);
  assert.deepEqual(formValues(state.view), saveValues(settings));
  assert.deepEqual(state.score, scoreWithSettings(input, settings));
  checkScore(state.score, raw, display, level);
  assert.equal(state.warning.score, display);
  assert.equal(state.warning.level, level);
  assert.equal(state.warning.label, label);
}

test("opposing edits keep Warning at 55 but move the next load to Slow down", async () => {
  const file = memoryFile();
  const flow = preferences(file);
  const initial = await flow.open();
  checkState(
    initial,
    load,
    DEFAULT_SCORE_SETTINGS,
    32.5,
    "32.5",
    "warning",
    "Warning",
  );
  const nextDefault = await preferences(file, neighbor).open();
  checkState(
    nextDefault,
    neighbor,
    DEFAULT_SCORE_SETTINGS,
    32.525,
    "32.5",
    "warning",
    "Warning",
  );

  const multiplierOnly = {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: combined.multiplier,
  };
  const limitsOnly = { ...DEFAULT_SCORE_SETTINGS, ...limits };
  checkScore(scoreWithSettings(load, multiplierOnly), 55, "55", "slow-down");
  checkScore(scoreWithSettings(load, limitsOnly), 32.5, "32.5", "good");

  const draft = saveValues(combined);
  const preview = scoreSettingsSingleEditEffects(initial.settings, draft, load);
  assert.equal(preview.valid, true);
  assert.deepEqual(preview.savedScore, initial.score);
  assert.deepEqual(preview.draftSettings, combined);
  checkScore(preview.draftScore, 55, "55", "warning");
  assert.equal(file.writes.length, 0);

  const saved = await flow.handle(draft);
  checkState(saved, load, combined, 55, "55", "warning", "Warning");
  assert.deepEqual(saved.score, preview.draftScore);
  assert.deepEqual(JSON.parse(await file.read()), combined);

  const reopened = preferences(file);
  assert.deepEqual(await reopened.open(), saved);
  // One extra token per tool rounds 55.05 up to the new cutoff.
  const next = await preferences(file, neighbor).open();
  checkState(next, neighbor, combined, 55.05, "55.1", "slow-down", "Slow down");
  assert.equal(file.writes.length, 1);

  const reset = await reopened.handle({ action: ["reset-levels"] });
  assert.deepEqual(reset, initial);
  assert.deepEqual(JSON.parse(await file.read()), DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(await preferences(file).open(), initial);
  assert.deepEqual(await preferences(file, neighbor).open(), nextDefault);
  assert.equal(file.writes.length, 2);
});

test("crossed limits keep the saved multiplier and thresholds until a corrected retry", async () => {
  const file = memoryFile(combined);
  const flow = preferences(file);
  const before = await flow.open();
  checkState(before, load, combined, 55, "55", "warning", "Warning");
  const stored = await file.read();
  const crossed = saveValues({
    warning: 48,
    slowDown: 45,
    strongWarning: 70,
    multiplier: 8,
  });
  const rejected = await flow.handle(crossed);
  const problem = "Warning limit must be lower than slow down limit.";
  assert.deepEqual(rejected.problems, [problem]);
  assert.equal(rejected.view.announcement, problem);
  assert.deepEqual(rejected.settings, combined);
  assert.deepEqual(rejected.score, before.score);
  assert.deepEqual(rejected.warning, before.warning);
  assert.equal(await file.read(), stored);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await preferences(file).open(), before);

  const shown = formValues(rejected.view, ["slowDown", "warning"]);
  assert.deepEqual(shown, crossed);

  const corrected = {
    warning: 35,
    slowDown: 45,
    strongWarning: 70,
    multiplier: 8,
  };
  const retry = { ...shown, warning: ["35"] };
  const preview = scoreSettingsSingleEditEffects(
    rejected.settings,
    retry,
    load,
  );
  assert.equal(preview.valid, true);
  assert.deepEqual(preview.draftSettings, corrected);
  checkScore(preview.draftScore, 46, "46", "slow-down");
  assert.equal(file.writes.length, 0);

  const saved = await flow.handle(retry);
  checkState(saved, load, corrected, 46, "46", "slow-down", "Slow down");
  assert.deepEqual(saved.score, preview.draftScore);
  assert.deepEqual(JSON.parse(await file.read()), corrected);
  assert.deepEqual(await preferences(file).open(), saved);
  assert.equal(file.writes.length, 1);
});
