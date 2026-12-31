import {
  checkScoreSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import type { LoadScore } from "../../core/src/load-score.ts";
import { describeScore, type DescribeScoreOptions } from "./score-warning.ts";

/** Format a score warning for speech when nearby numbers may be confused. */
export function spokenScoreWarning(
  score: LoadScore,
  settings: unknown,
  options: DescribeScoreOptions,
): string {
  const checked = checkScoreSettings(settings);
  const level =
    checked.ok && score.level !== null
      ? levelForDisplayedScore(score.display, checked.settings)
      : score.level;
  const warning = describeScore({ ...score, level }, options);
  const parts = [`Load score ${warning.score}. Level: ${warning.label}.`];

  if (!checked.ok) {
    parts.push(
      "The applicable threshold is unavailable because score settings are invalid.",
    );
  } else if (warning.level === null) {
    parts.push(
      "The applicable threshold is unavailable because context capacity is unknown.",
    );
  } else {
    const threshold = thresholdFor(warning.level, checked.settings);
    parts.push(`${threshold.label} starts at ${threshold.value}.`);
  }

  if (warning.message !== null) parts.push(warning.message);
  if (warning.note !== null) parts.push(warning.note);
  if (warning.confirm === "click") {
    parts.push("A person's confirmation is required to continue.");
  } else if (warning.confirm === "waiting") {
    parts.push(
      "This load is waiting for a person; it does not have confirmation.",
    );
  }

  return parts.join(" ");
}

function levelForDisplayedScore(
  display: string,
  settings: ScoreSettings,
): NonNullable<ReturnType<typeof describeScore>["level"]> {
  const shownTenths = decimalTenths(display);
  return shownTenths >= decimalTenths(settings.strongWarning.toString())
    ? "strong-warning"
    : shownTenths >= decimalTenths(settings.slowDown.toString())
      ? "slow-down"
      : shownTenths >= decimalTenths(settings.warning.toString())
        ? "warning"
        : "good";
}

function decimalTenths(value: string): bigint {
  const [mantissa, exponentText] = value.toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0);
  const shift = exponent + 1 - decimal.length;
  const digits = BigInt(whole + decimal);
  return shift >= 0
    ? digits * 10n ** BigInt(shift)
    : digits / 10n ** BigInt(-shift);
}

function thresholdFor(
  level: NonNullable<ReturnType<typeof describeScore>["level"]>,
  settings: ScoreSettings,
): { label: string; value: number } {
  switch (level) {
    case "good":
    case "warning":
      return { label: "Warning", value: settings.warning };
    case "slow-down":
      return { label: "Slow down", value: settings.slowDown };
    case "strong-warning":
      return { label: "Strong warning", value: settings.strongWarning };
  }
}
