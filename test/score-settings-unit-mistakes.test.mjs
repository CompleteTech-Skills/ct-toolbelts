import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsUnitMistakes } from "../packages/picker/src/score-settings-unit-mistakes.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createPartialDefaultsEditor } from "../packages/picker/src/score-settings-partial-defaults.ts";

const defaults = {
  warning: ["25"],
  slowDown: ["50"],
  strongWarning: ["75"],
  multiplier: ["5"],
};

test("explains several pasted unit mistakes and keeps the complete exact draft", () => {
  const submittedValues = {
    warning: ["25%"],
    slowDown: ["50"],
    strongWarning: ["75,000"],
    multiplier: ["5×"],
    untouched: ["keep this edit"],
  };

  const result = scoreSettingsUnitMistakes(submittedValues);

  assert.equal(result.check.ok, false);
  assert.deepEqual(result.problems, [
    'Warning limit includes a percent sign. Enter the plain decimal value, for example "25", without converting the percentage.',
    'Strong warning limit includes a grouping separator. Enter the digits without grouping, for example "75".',
    'Multiplier includes a multiplier symbol. Enter the plain decimal value, for example "5", without the x or ×.',
  ]);
  assert.equal(result.submittedValues, submittedValues);
  assert.deepEqual(result.submittedValues, submittedValues);
  const view = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    result.problems,
    result.submittedValues,
  );
  assert.equal(view.announcement, result.problems.join(" "));
  const html = renderPage(view);
  assert.match(html, /role="alert"/);
  assert.match(html, /value="25%"/);
  assert.match(html, /value="75,000"/);
  assert.match(html, /value="5×"/);
});

test("recognizes x as a multiplier mark and accepts corrected plain decimals", () => {
  const invalid = scoreSettingsUnitMistakes({
    ...defaults,
    multiplier: ["5x"],
  });
  assert.equal(invalid.check.ok, false);
  assert.match(invalid.problems[0], /multiplier symbol/);

  const corrected = scoreSettingsUnitMistakes({
    warning: ["25.5"],
    slowDown: ["51"],
    strongWarning: ["75"],
    multiplier: ["5.25"],
  });
  assert.deepEqual(corrected.check, {
    ok: true,
    settings: {
      warning: 25.5,
      slowDown: 51,
      strongWarning: 75,
      multiplier: 5.25,
    },
  });
  assert.deepEqual(corrected.problems, []);
});

test("explains decimal commas without calling them grouping separators", () => {
  const multiplier = scoreSettingsUnitMistakes({
    ...defaults,
    multiplier: ["1,5"],
  });
  assert.equal(multiplier.check.ok, false);
  assert.deepEqual(multiplier.problems, [
    'Multiplier uses a comma for the decimal point. Enter a period for the decimal point, for example "1.5".',
  ]);

  const warning = scoreSettingsUnitMistakes({
    ...defaults,
    warning: ["25,5"],
  });
  assert.equal(warning.check.ok, false);
  assert.deepEqual(warning.problems, [
    'Warning limit uses a comma for the decimal point. Enter a period for the decimal point, for example "1.5".',
  ]);
});

test("leaves ordering validation to readScoreSettings after corrections", () => {
  const result = scoreSettingsUnitMistakes({
    warning: ["60"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });

  assert.deepEqual(result.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);
});

test("keeps invalid edits away from the writer and accepts restored defaults", async () => {
  let content = JSON.stringify(DEFAULT_SCORE_SETTINGS);
  let writes = 0;
  const editor = createPartialDefaultsEditor({
    async read() {
      return content;
    },
    async replace(text) {
      writes += 1;
      content = text;
    },
  });
  await editor.open();
  const invalid = await editor.handle({
    action: ["save-levels"],
    warning: ["25%"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(writes, 0);
  assert.equal(invalid.draft.warning[0], "25%");
  assert.equal(invalid.view.announcement, invalid.problems.join(" "));

  const restored = await editor.handle({ action: ["reset-levels"] });
  assert.equal(writes, 1);
  assert.deepEqual(JSON.parse(content), DEFAULT_SCORE_SETTINGS);
  assert.equal(
    restored.statusMessage,
    "Restored all score settings to defaults.",
  );
});
