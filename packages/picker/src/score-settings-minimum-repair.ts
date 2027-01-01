import {
  checkScoreSettings,
  DEFAULT_SCORE_SETTINGS,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import { readScoreSettings, scoreSettingsView } from "./score-settings-view.ts";

const LIMITS = ["warning", "slowDown", "strongWarning"] as const;
type Limit = (typeof LIMITS)[number];

const LABELS: Record<Limit, string> = {
  warning: "Warning limit",
  slowDown: "Slow down limit",
  strongWarning: "Strong warning limit",
};

const ORDER_PROBLEMS = new Set([
  "Warning limit must be lower than slow down limit.",
  "Slow down limit must be lower than strong warning limit.",
]);

function nextLimit(value: number): number {
  // Below 2^49 each tenth is distinct. Add in integer tenths to avoid
  // rounding a gap such as 0.3 - 0.1 down to less than two tenths.
  if (value < 2 ** 49) return (Math.round(value * 10) + 1) / 10;

  // Here adjacent doubles are at least 0.125 apart, so every finite one
  // can be entered to one decimal. The successor of MAX_VALUE is Infinity.
  const number = new Float64Array([value]);
  const bits = new BigUint64Array(number.buffer);
  bits[0] += 1n;
  return number[0];
}

function minimumSets(values: ActionValues): Limit[][] {
  // Trying the lowest legal value at each free position leaves as much
  // room as possible for every retained limit that follows.
  function feasible(fields: Limit[]): boolean {
    const warning = fields.includes("warning")
      ? 0.1
      : Number(values.warning[0]);
    const slowDown = fields.includes("slowDown")
      ? nextLimit(warning)
      : Number(values.slowDown[0]);
    const strongWarning = fields.includes("strongWarning")
      ? nextLimit(slowDown)
      : Number(values.strongWarning[0]);
    return checkScoreSettings({
      warning,
      slowDown,
      strongWarning,
      multiplier: Number(values.multiplier[0]),
    }).ok;
  }

  const singles = LIMITS.map((key) => [key]).filter(feasible);
  if (singles.length) return singles;
  const pairs: Limit[][] = [
    ["warning", "slowDown"],
    ["warning", "strongWarning"],
    ["slowDown", "strongWarning"],
  ];
  const possible = pairs.filter(feasible);
  return possible.length ? possible : [[...LIMITS]];
}

function option(fields: Limit[]): string {
  const keep = LIMITS.filter((key) => !fields.includes(key));
  if (!keep.length) return "Revisit all three limits.";
  const names = (keys: Limit[]) => keys.map((key) => LABELS[key]).join(" and ");
  return `Revisit ${names(fields)}. Keep ${names(keep)}.`;
}

/** Add guidance only for order errors. The submitted limits stay in the form. */
export function scoreSettingsMinimumRepair(
  values: ActionValues,
  saved: ScoreSettings = DEFAULT_SCORE_SETTINGS,
): {
  check: SettingsCheck;
  alternatives: Limit[][];
  view: PickerView;
} {
  const check = readScoreSettings(values);
  const problems = check.ok ? [] : [...check.problems];
  const alternatives =
    !check.ok && problems.every((problem) => ORDER_PROBLEMS.has(problem))
      ? minimumSets(values)
      : [];

  if (alternatives.length) {
    problems.push(
      `Keep limits at least 0.1 apart (${LIMITS.map((key) => LABELS[key]).join(" < ")}).`,
      ...(alternatives.length > 1
        ? ["Choose one of these options to change the fewest limits."]
        : []),
      ...alternatives.map(option),
    );
  }
  return {
    check,
    alternatives,
    view: scoreSettingsView(saved, problems, values),
  };
}
