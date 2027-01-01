import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsUnitMistakes } from "../packages/picker/src/score-settings-unit-mistakes.ts";
import { createPartialDefaultsEditor } from "../packages/picker/src/score-settings-partial-defaults.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const defaults = {
  warning: ["25"],
  slowDown: ["50"],
  strongWarning: ["75"],
  multiplier: ["5"],
};

const FIELDS = [
  { key: "warning", label: "Warning limit", example: '"25"' },
  { key: "slowDown", label: "Slow down limit", example: '"50"' },
  { key: "strongWarning", label: "Strong warning limit", example: '"75"' },
  { key: "multiplier", label: "Multiplier", example: '"5"' },
];

const MIXED_SAMPLES = [
  { label: "ASCII space", raw: "1 000,5", converted: "1000.5" },
  {
    label: "ordinary nonbreaking space",
    raw: "1\u00a0000,5",
    converted: "1000.5",
  },
  {
    label: "narrow nonbreaking space",
    raw: "1\u202f000,5",
    converted: "1000.5",
  },
  { label: "period punctuation", raw: "1.000,5", converted: "1000.5" },
  { label: "comma punctuation", raw: "1,000,5", converted: "1000.5" },
  { label: "apostrophe punctuation", raw: "1'000,5", converted: "1000.5" },
  {
    label: "right single quote punctuation",
    raw: "1\u2019000,5",
    converted: "1000.5",
  },
  { label: "underscore punctuation", raw: "1_000,5", converted: "1000.5" },
  {
    label: "multi-group with two decimal digits",
    raw: "1 234 567,89",
    converted: "1234567.89",
  },
];

test("gives combined ungrouped plain decimal guidance for all four fields and separator styles", () => {
  for (const field of FIELDS) {
    for (const sample of MIXED_SAMPLES) {
      const submittedValues = {
        ...defaults,
        [field.key]: [sample.raw],
      };

      const result = scoreSettingsUnitMistakes(submittedValues);

      assert.equal(result.check.ok, false, `${field.key} / ${sample.label}`);
      assert.deepEqual(
        result.problems,
        [
          `${field.label} mixes digit grouping with a decimal comma. Remove the grouping separators and use a period for the decimal point to enter an ungrouped plain decimal number, for example ${field.example} or "1.5".`,
        ],
        `${field.key} / ${sample.label}`,
      );
      assert.doesNotMatch(
        result.problems[0],
        new RegExp(sample.converted.replace(".", "\\.")),
        `must not guess or convert ${sample.raw}`,
      );
      assert.equal(result.submittedValues, submittedValues);
      assert.deepEqual(result.submittedValues[field.key], [sample.raw]);
    }
  }
});

test("keeps single-rule comma, grouping, percentage and multiplier guidance unchanged", () => {
  const commaOnly = scoreSettingsUnitMistakes({
    ...defaults,
    warning: ["25,5"],
  });
  assert.deepEqual(commaOnly.problems, [
    'Warning limit uses a comma for the decimal point. Enter a period for the decimal point, for example "1.5".',
  ]);

  const groupingOnly = scoreSettingsUnitMistakes({
    ...defaults,
    strongWarning: ["75,000"],
  });
  assert.deepEqual(groupingOnly.problems, [
    'Strong warning limit includes a grouping separator. Enter the digits without grouping, for example "75".',
  ]);

  const percent = scoreSettingsUnitMistakes({
    ...defaults,
    warning: ["25%"],
  });
  assert.deepEqual(percent.problems, [
    'Warning limit includes a percent sign. Enter the plain decimal value, for example "25", without converting the percentage.',
  ]);

  const multiplierSymbol = scoreSettingsUnitMistakes({
    ...defaults,
    multiplier: ["5×"],
  });
  assert.deepEqual(multiplierSymbol.problems, [
    'Multiplier includes a multiplier symbol. Enter the plain decimal value, for example "5", without the x or ×.',
  ]);
});

test("handles mixed valid, invalid, and duplicate entries while keeping the draft intact", () => {
  const submittedValues = {
    warning: ["1 000,5", "25"],
    slowDown: ["50"],
    strongWarning: ["1.234,5"],
    multiplier: ["5%"],
    extra: ["keep-me"],
  };

  const result = scoreSettingsUnitMistakes(submittedValues);

  assert.equal(result.check.ok, false);
  assert.deepEqual(result.problems, [
    "Warning limit must have exactly one value.",
    'Strong warning limit mixes digit grouping with a decimal comma. Remove the grouping separators and use a period for the decimal point to enter an ungrouped plain decimal number, for example "75" or "1.5".',
    'Multiplier includes a percent sign. Enter the plain decimal value, for example "5", without converting the percentage.',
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
  assert.match(html, /value="1\.234,5"/);
  assert.match(html, /value="5%"/);
});

test("applies core ascending-order validation and leaves valid syntax unchanged", () => {
  const outOfOrder = scoreSettingsUnitMistakes({
    warning: ["60"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(outOfOrder.check.ok, false);
  assert.deepEqual(outOfOrder.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);

  const equalLimits = scoreSettingsUnitMistakes({
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["50"],
    multiplier: ["5"],
  });
  assert.equal(equalLimits.check.ok, false);
  assert.deepEqual(equalLimits.problems, [
    "Slow down limit must be lower than strong warning limit.",
  ]);

  const valid = scoreSettingsUnitMistakes({
    warning: ["25.5"],
    slowDown: ["50"],
    strongWarning: ["75.5"],
    multiplier: ["5.25"],
  });
  assert.deepEqual(valid.check, {
    ok: true,
    settings: {
      warning: 25.5,
      slowDown: 50,
      strongWarning: 75.5,
      multiplier: 5.25,
    },
  });
  assert.deepEqual(valid.problems, []);
});

test("does not mutate persisted settings on mixed input and accepts explicit corrected resubmission", async () => {
  const initial = { ...DEFAULT_SCORE_SETTINGS };
  let content = JSON.stringify(initial, null, 2) + "\n";
  const initialContent = content;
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

  const rejected = await editor.handle({
    action: ["save-levels"],
    warning: ["1\u202f000,5"],
    slowDown: ["50"],
    strongWarning: ["1.000,5"],
    multiplier: ["5"],
  });
  assert.equal(writes, 0);
  assert.equal(content, initialContent);
  assert.deepEqual(rejected.draft.warning, ["1\u202f000,5"]);
  assert.deepEqual(rejected.draft.strongWarning, ["1.000,5"]);
  assert.equal(rejected.problems.length, 2);

  const guidance = scoreSettingsUnitMistakes(rejected.draft);
  assert.equal(guidance.check.ok, false);
  assert.match(
    guidance.problems[0],
    /mixes digit grouping with a decimal comma/,
  );
  assert.match(
    guidance.problems[1],
    /mixes digit grouping with a decimal comma/,
  );

  const accepted = await editor.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["80"],
    multiplier: ["4.5"],
  });
  assert.equal(writes, 1);
  assert.deepEqual(accepted.problems, []);
  assert.deepEqual(JSON.parse(content), {
    warning: 20,
    slowDown: 40,
    strongWarning: 80,
    multiplier: 4.5,
  });
  assert.deepEqual(DEFAULT_SCORE_SETTINGS, initial);
});
