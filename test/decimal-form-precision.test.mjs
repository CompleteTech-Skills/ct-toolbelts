import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { readScoreSettings } from "../packages/picker/src/score-settings-view.ts";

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

const validValues = {
  action: ["save-levels"],
  warning: ["25"],
  slowDown: ["50"],
  strongWarning: ["75"],
  multiplier: ["5"],
};

test("limit text precision is checked before Number conversion", () => {
  const accepted = readScoreSettings({
    warning: ["25.100000000000000000"],
    slowDown: ["50.000000000000000000"],
    strongWarning: ["75"],
    multiplier: ["5.123456789012345678"],
  });
  assert.deepEqual(accepted, {
    ok: true,
    settings: {
      warning: 25.1,
      slowDown: 50,
      strongWarning: 75,
      multiplier: Number("5.123456789012345678"),
    },
  });

  const precise = readScoreSettings({
    warning: ["25.00000000000000001"],
    slowDown: ["25.00000000000000002"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(Number("25.00000000000000001"), 25);
  assert.equal(Number("25.00000000000000002"), 25);
  assert.equal(precise.ok, false);
  assert.deepEqual(precise.problems, [
    "Warning limit must have at most one decimal place (trailing zeros are allowed).",
    "Slow down limit must have at most one decimal place (trailing zeros are allowed).",
  ]);
});

test("flow reports precise edits and keeps stored settings, while defaults round-trip", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput: { items: [], totalContext: 100_000 },
    estimate: true,
    personPresent: false,
  });

  const opened = await flow.open();
  assert.deepEqual(opened.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(file.writes, []);

  const accepted = await flow.handle({
    ...validValues,
    warning: ["25.100000000000000000"],
    slowDown: ["50.000000000000000000"],
    multiplier: ["5.123456789012345678"],
  });
  assert.deepEqual(accepted.problems, []);
  assert.equal(accepted.settings.warning, 25.1);
  assert.equal(accepted.settings.multiplier, Number("5.123456789012345678"));
  const storedAfterValidEdit = file.content;
  const writesAfterValidEdit = file.writes.length;

  const rejected = await flow.handle({
    ...validValues,
    warning: ["25.00000000000000001"],
    slowDown: ["25.00000000000000002"],
  });
  assert.equal(rejected.problems.length, 2);
  assert.match(rejected.problems[0], /Warning limit.*one decimal place/);
  assert.match(rejected.problems[1], /Slow down limit.*one decimal place/);
  assert.equal(rejected.settings.warning, 25.1);
  assert.equal(file.content, storedAfterValidEdit);
  assert.equal(file.writes.length, writesAfterValidEdit);

  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  const reopened = createScorePreferencesFlow({
    file,
    loadInput: { items: [], totalContext: 100_000 },
    estimate: true,
    personPresent: false,
  });
  assert.deepEqual((await reopened.open()).settings, DEFAULT_SCORE_SETTINGS);
});
