import type { LoadScore } from "../../core/src/load-score.ts";
import type { ScoreSettings } from "../../core/src/score-settings.ts";
import { el, type ViewElement } from "./picker-view.ts";
import { plainDecimal } from "./score-settings-view.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningLevelDistance = {
  readonly warning: ScoreWarning;
  readonly section: ViewElement;
  readonly spokenText: string;
};

type WarningBoundary = {
  readonly threshold: number;
  readonly level: string;
  readonly lowerLevel: string;
};

function boundaryFor(
  level: ScoreWarning["level"],
  settings: ScoreSettings,
): WarningBoundary | null {
  switch (level) {
    case "warning":
      return {
        threshold: settings.warning,
        level: "Warning",
        lowerLevel: "Good",
      };
    case "slow-down":
      return {
        threshold: settings.slowDown,
        level: "Slow down",
        lowerLevel: "Warning",
      };
    case "strong-warning":
      return {
        threshold: settings.strongWarning,
        level: "Strong warning",
        lowerLevel: "Slow down",
      };
    default:
      return null;
  }
}

// Displayed scores and validated limits have at most one fractional digit.
function displayedTenths(value: string): bigint {
  const [whole, tenth = "0"] = value.split(".");
  return BigInt(whole + tenth);
}

function formatTenths(tenths: bigint): string {
  const fraction = tenths % 10n;
  return fraction === 0n ? String(tenths / 10n) : `${tenths / 10n}.${fraction}`;
}

export function describeWarningLevelDistance(
  score: LoadScore,
  options: DescribeScoreOptions,
  settings: ScoreSettings,
): WarningLevelDistance {
  const warning = describeScore(score, options);
  const lines = [
    `${warning.symbol} ${warning.label}: ${warning.score}`,
    ...(warning.message === null ? [] : [warning.message]),
    ...(warning.note === null ? [] : [warning.note]),
  ];
  const distanceLines: string[] = [];

  const boundary = boundaryFor(warning.level, settings);
  if (boundary !== null) {
    const threshold = plainDecimal(boundary.threshold);
    const shownTenths = displayedTenths(warning.score);
    const thresholdTenths = displayedTenths(threshold);
    const targetTenths = thresholdTenths - 1n;
    const distance = formatTenths(shownTenths - targetTenths);
    const levelLine =
      shownTenths === thresholdTenths
        ? `${boundary.level} limit just reached: ${threshold}.`
        : `${boundary.level} level at ${warning.score}; limit ${threshold}.`;
    distanceLines.push(
      levelLine,
      `The score must fall by ${distance} to ${formatTenths(targetTenths)} to enter ${boundary.lowerLevel}.`,
      `At exactly ${threshold}, the score stays at ${boundary.level}.`,
    );
    lines.push(...distanceLines);
  }

  const confirmationLines =
    warning.confirm === "click"
      ? ["A confirmation click is required."]
      : warning.confirm === "waiting"
        ? ["Waiting for a person to confirm."]
        : [];
  lines.push(...confirmationLines);

  const section = el(
    "section",
    { "aria-label": "Load score" },
    ...lines.map((line, index) =>
      index === 0 ? el("p", {}, el("strong", {}, line)) : el("p", {}, line),
    ),
  );
  return {
    warning,
    section,
    spokenText: [
      scoreWarningText(warning),
      ...distanceLines,
      ...confirmationLines,
    ].join(" "),
  };
}
