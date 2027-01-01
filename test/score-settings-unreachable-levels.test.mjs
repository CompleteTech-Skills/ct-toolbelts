import test from "node:test";
import assert from "node:assert/strict";
import { explainUnreachableScoreLevels } from "../packages/picker/src/score-settings-unreachable-levels.ts";

const loadedTools = (count, tokensEach = 900) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("uses decimal limits and includes levels met exactly by the count minimum", () => {
  const result = explainUnreachableScoreLevels(
    { items: loadedTools(100), totalContext: 1_000_000 },
    { warning: 25.1, slowDown: 50.1, strongWarning: 75.1, multiplier: 5 },
  );

  assert.equal(result.minimum.display, "50");
  assert.deepEqual(result.unavoidableLevels, ["warning"]);
  assert.match(result.explanation, /Count-only minimum: 50/);
  assert.match(result.explanation, /even with more context/);
  assert.match(
    result.explanation,
    /Estimates and additional item text can raise the minimum/,
  );
});

test("reports exact-boundary limits as unavoidable", () => {
  const result = explainUnreachableScoreLevels(
    { items: loadedTools(100, 0), totalContext: 1 },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 1 },
  );

  assert.equal(result.minimum.display, "50");
  assert.deepEqual(result.unavoidableLevels, ["warning", "slow-down"]);
});

test("keeps a multiplier-only preview edit separate from the count minimum", () => {
  const input = { items: loadedTools(20), totalContext: 200_000 };
  const defaults = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const changed = { ...defaults, multiplier: 10 };

  const before = explainUnreachableScoreLevels(input, defaults);
  const after = explainUnreachableScoreLevels(input, changed);

  assert.equal(before.preview.display, "32.5");
  assert.equal(after.preview.display, "55");
  assert.equal(before.minimum.display, "10");
  assert.equal(after.minimum.display, "10");
  assert.deepEqual(before.unavoidableLevels, []);
  assert.deepEqual(after.unavoidableLevels, []);
});

test("does not turn an unknown actual score into a known score when no items are loaded", () => {
  const result = explainUnreachableScoreLevels(
    { items: [{ kind: "tool", tokens: 100, loaded: false }] },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
  );

  assert.equal(result.preview.display, "unknown");
  assert.equal(result.preview.level, null);
  assert.equal(result.minimum.display, "0");
  assert.deepEqual(result.unavoidableLevels, []);
  assert.match(result.explanation, /actual preview is unknown/);
});

test("restoring defaults recomputes the explanation without saving anything", () => {
  const input = { items: loadedTools(100, 0), totalContext: 10_000 };
  const custom = {
    warning: 20,
    slowDown: 30,
    strongWarning: 40,
    multiplier: 2,
  };
  const defaults = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };

  const customResult = explainUnreachableScoreLevels(input, custom);
  const restoredResult = explainUnreachableScoreLevels(input, defaults);

  assert.deepEqual(customResult.unavoidableLevels, [
    "warning",
    "slow-down",
    "strong-warning",
  ]);
  assert.deepEqual(restoredResult.unavoidableLevels, ["warning", "slow-down"]);
  assert.deepEqual(input.items, loadedTools(100, 0));
});
