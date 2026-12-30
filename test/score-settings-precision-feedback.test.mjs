import assert from "node:assert/strict";
import test from "node:test";

import { scoreSettingsPrecisionFeedback } from "../packages/picker/src/score-settings-precision-feedback.ts";

const defaults = {
  warning: ["25"],
  slowDown: ["50"],
  strongWarning: ["75"],
  multiplier: ["5"],
};

test("flags a threshold tail that changes when the form is reopened", () => {
  const values = { ...defaults, warning: ["25.0000000000000001"] };

  assert.deepEqual(scoreSettingsPrecisionFeedback(values), {
    problems: [
      'Warning limit would reopen as "25". Enter a value that is preserved when saved.',
    ],
    submittedValues: values,
  });
});

test("flags tiny positive multipliers that underflow during number parsing", () => {
  const values = { ...defaults, multiplier: ["0." + "0".repeat(400) + "1"] };

  assert.deepEqual(scoreSettingsPrecisionFeedback(values).problems, [
    'Multiplier would reopen as "0". Enter a value that is preserved when saved.',
  ]);
});

test("accepts exact decimals and harmless leading or trailing zeroes", () => {
  const values = {
    warning: ["025.000"],
    slowDown: ["50.0"],
    strongWarning: ["075.00"],
    multiplier: ["005.000"],
  };

  assert.deepEqual(scoreSettingsPrecisionFeedback(values), {
    problems: [],
    submittedValues: values,
  });
  assert.deepEqual(scoreSettingsPrecisionFeedback(defaults).problems, []);
});

test("returns only changed-field feedback and preserves every draft entry", () => {
  const values = {
    ...defaults,
    slowDown: ["50.0000000000000001"],
    multiplier: ["5.0000000000000001"],
  };

  const result = scoreSettingsPrecisionFeedback(values);
  assert.deepEqual(result.problems, [
    'Slow down limit would reopen as "50". Enter a value that is preserved when saved.',
    'Multiplier would reopen as "5". Enter a value that is preserved when saved.',
  ]);
  assert.deepEqual(result.submittedValues, values);
});
