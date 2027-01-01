import type { SettingsCheck } from "../../core/src/score-settings.ts";
import type { ActionValues } from "./picker-view.ts";
import { readScoreSettings } from "./score-settings-view.ts";

const FIELDS = [
  { key: "warning", label: "Warning limit", example: '"25"' },
  { key: "slowDown", label: "Slow down limit", example: '"50"' },
  { key: "strongWarning", label: "Strong warning limit", example: '"75"' },
  { key: "multiplier", label: "Multiplier", example: '"5"' },
] as const;

export type ScoreSettingsUnitMistakes = {
  readonly check: SettingsCheck;
  readonly problems: readonly string[];
  readonly submittedValues: ActionValues;
};

const DECIMAL_COMMA = /\d,\d{1,2}(?!\d)/;
const GROUPING_SEPARATOR = /\d[,\u00a0\u202f ]\d{3}(?!\d)/;
const COMBINED_GROUPING_SEPARATOR = /\d[,\u00a0\u202f .'\u2019_]\d{3}(?!\d)/;

function unitMistake(
  field: (typeof FIELDS)[number],
  raw: string,
): string | null {
  if (raw.includes("%")) {
    return `${field.label} includes a percent sign. Enter the plain decimal value, for example ${field.example}, without converting the percentage.`;
  }
  if (/[x×]/i.test(raw)) {
    return `${field.label} includes a multiplier symbol. Enter the plain decimal value, for example ${field.example}, without the x or ×.`;
  }
  if (DECIMAL_COMMA.test(raw) && COMBINED_GROUPING_SEPARATOR.test(raw)) {
    return `${field.label} mixes digit grouping with a decimal comma. Remove the grouping separators and use a period for the decimal point to enter an ungrouped plain decimal number, for example ${field.example} or "1.5".`;
  }
  if (DECIMAL_COMMA.test(raw)) {
    return `${field.label} uses a comma for the decimal point. Enter a period for the decimal point, for example "1.5".`;
  }
  if (GROUPING_SEPARATOR.test(raw)) {
    return `${field.label} includes a grouping separator. Enter the digits without grouping, for example ${field.example}.`;
  }
  return null;
}

export function scoreSettingsUnitMistakes(
  submittedValues: ActionValues,
): ScoreSettingsUnitMistakes {
  const check = readScoreSettings(submittedValues);
  if (check.ok) {
    return { check, problems: [], submittedValues };
  }

  const problems = check.problems.map((problem) => {
    const field = FIELDS.find((candidate) =>
      problem.startsWith(`${candidate.label} must have exactly one value.`),
    );
    if (field !== undefined) {
      return problem;
    }

    const invalidField = FIELDS.find((candidate) =>
      problem.startsWith(`${candidate.label} must be a plain decimal number.`),
    );
    if (invalidField === undefined) {
      return problem;
    }

    const entries = submittedValues[invalidField.key];
    const raw =
      Array.isArray(entries) && entries.length === 1 ? entries[0] : null;
    const guidance =
      typeof raw === "string" ? unitMistake(invalidField, raw) : null;
    return guidance ?? problem;
  });

  return { check, problems, submittedValues };
}
