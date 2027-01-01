import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScoreDraftConflictResolution } from "../packages/picker/src/score-draft-conflict-resolution.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(settings = DEFAULT_SCORE_SETTINGS) {
  let text = JSON.stringify(settings);
  const writes = [];
  return {
    writes,
    get settings() {
      return JSON.parse(text);
    },
    async read() {
      return text;
    },
    async replace(next) {
      writes.push(next);
      text = next;
    },
    set(value) {
      text = JSON.stringify(value);
    },
  };
}

function flow(file) {
  return createScoreDraftConflictResolution({
    file,
    loadInput: { items: [], totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  });
}

const opened = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };

test("conflict choices are shown and an invalid complete combination cannot be saved", async () => {
  const file = memoryFile({
    warning: 35,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });
  const editor = flow(file);
  const state = await editor.begin(opened, {
    warning: ["45"],
    slowDown: ["55"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.deepEqual(
    state.review.conflicts.map((field) => field.key),
    ["warning", "slowDown"],
  );
  assert.equal(state.settings.warning, 35);
  const html = renderNodes(state.view.body);
  assert.match(html, /saved 35; drafted 45/);
  assert.match(html, /Use saved \(35\)/);
  assert.match(html, /Use drafted \(45\)/);

  const chosen = await editor.choose({ warning: "draft", slowDown: "saved" });
  assert.equal(chosen.check.ok, false);
  assert.deepEqual(chosen.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);
  const blocked = await editor.save();
  assert.equal(blocked.saved, false);
  assert.equal(file.writes.length, 0);
});

test("a second stored change during review refreshes conflicts and requires another review", async () => {
  const file = memoryFile({
    warning: 35,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });
  const editor = flow(file);
  await editor.begin(opened, {
    warning: ["30"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  await editor.choose({ warning: "draft" });
  file.set({ warning: 35, slowDown: 45, strongWarning: 75, multiplier: 5 });
  const state = await editor.save();
  assert.match(state.problems[0], /changed during review/);
  assert.equal(state.review.latest.slowDown, 45);
  assert.deepEqual(state.choices, {});
  assert.equal(file.writes.length, 0);
});

test("cancellation writes nothing, and explicit default restoration writes defaults", async () => {
  const file = memoryFile({
    warning: 30,
    slowDown: 55,
    strongWarning: 80,
    multiplier: 4,
  });
  const editor = flow(file);
  await editor.begin(opened, {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  const cancelled = editor.cancel();
  assert.equal(cancelled.cancelled, true);
  assert.equal(file.writes.length, 0);
  const restored = await editor.restoreDefaults();
  assert.equal(restored.saved, true);
  assert.deepEqual(file.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(file.writes.length, 1);
});

test("saving is explicit and persists only a validated resolved combination", async () => {
  const file = memoryFile({
    warning: 35,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });
  const editor = flow(file);
  await editor.begin(opened, {
    warning: ["45"],
    slowDown: ["55"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(file.writes.length, 0);
  const ready = await editor.choose({ warning: "saved", slowDown: "draft" });
  assert.equal(ready.check.ok, true);
  assert.equal(typeof ready.warning.score, "string");
  const saved = await editor.save();
  assert.equal(saved.saved, true);
  assert.deepEqual(file.settings, {
    warning: 35,
    slowDown: 55,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.equal(file.writes.length, 1);
});
