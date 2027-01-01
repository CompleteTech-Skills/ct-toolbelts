import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferenceErrorRecoveryOrder } from "../packages/picker/src/score-preference-error-recovery-order.ts";

function memoryFile(initial) {
  let content = initial;
  return {
    get content() {
      return content;
    },
    async read() {
      return content;
    },
    async replace(value) {
      content = value;
    },
  };
}

const input = (file) => ({
  file,
  loadInput: { items: [], totalContext: 100_000 },
  estimate: false,
  personPresent: true,
});
const fields = (warning, slowDown, strongWarning, multiplier = "5") => ({
  warning: [warning],
  slowDown: [slowDown],
  strongWarning: [strongWarning],
  multiplier: [multiplier],
});

test("shows ordered, field-associated simultaneous errors and recomputes after each edit", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferenceErrorRecoveryOrder(input(file));
  await flow.open();
  const invalid = await flow.handle(fields("bad", "20", "10", "oops"));
  assert.deepEqual(invalid.problems, [
    "Warning limit must be a plain decimal number.",
    "Slow down limit must be lower than strong warning limit.",
    "Multiplier must be a plain decimal number.",
  ]);
  assert.deepEqual(
    invalid.corrections.map(({ fields: affected }) => affected),
    [["warning"], ["slowDown", "strongWarning"], ["multiplier"]],
  );
  assert.equal(invalid.draft.warning[0], "bad");
  assert.equal(invalid.draft.slowDown[0], "20");
  assert.equal(invalid.draft.multiplier[0], "oops");
  assert.equal(file.content, undefined);

  const afterFirst = await flow.handle({ warning: ["5"] });
  assert.deepEqual(afterFirst.draft, fields("5", "20", "10", "oops"));
  assert.deepEqual(afterFirst.problems, [
    "Slow down limit must be lower than strong warning limit.",
    "Multiplier must be a plain decimal number.",
  ]);
  const afterSecond = await flow.handle({ strongWarning: ["30"] });
  assert.deepEqual(afterSecond.problems, [
    "Multiplier must be a plain decimal number.",
  ]);
  assert.equal(file.content, undefined);
  await flow.handle({ multiplier: ["5"] });
  const saved = await flow.handle({ action: ["save-levels"] });
  assert.equal(saved.problems.length, 0);
  assert.deepEqual(JSON.parse(file.content), {
    warning: 5,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 5,
  });
});

test("a shared middle threshold reports both adjacent pairs and equal decimals collide", async () => {
  const flow = createScorePreferenceErrorRecoveryOrder(
    input(memoryFile(undefined)),
  );
  await flow.open();
  const state = await flow.handle(fields("20", "20", "20"));
  assert.deepEqual(
    state.corrections.map((entry) => entry.fields),
    [
      ["warning", "slowDown"],
      ["slowDown", "strongWarning"],
    ],
  );
  const normalized = await flow.handle(fields("20", "20.0", "20"));
  assert.deepEqual(normalized.problems, state.problems);
});

test("multiplier errors are independent, cancel discards, and defaults remain a draft until saved", async () => {
  const original = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 4,
  };
  const file = memoryFile(JSON.stringify(original));
  const flow = createScorePreferenceErrorRecoveryOrder(input(file));
  await flow.open();
  const invalidMultiplier = await flow.handle({ multiplier: ["1.25.0"] });
  assert.deepEqual(invalidMultiplier.problems, [
    "Multiplier must be a plain decimal number.",
  ]);
  assert.deepEqual(invalidMultiplier.corrections[0].fields, ["multiplier"]);
  const cancelled = await flow.handle({ action: ["discard-edits"] });
  assert.deepEqual(cancelled.settings, original);
  assert.deepEqual(cancelled.draft, fields("10", "20", "30", "4"));
  assert.equal(file.content, JSON.stringify(original));
  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.draft, fields("25", "50", "75", "5"));
  assert.deepEqual(JSON.parse(file.content), original);
  const saved = await flow.handle({ action: ["save-levels"] });
  assert.deepEqual(saved.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
});
