import type { LoadScore } from "../../core/src/load-score.ts";
import type { ScoreSettings } from "../../core/src/score-settings.ts";
import { el, type ViewElement } from "./picker-view.ts";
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

function oneDecimal(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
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
    const shownTenths = Math.round(Number(warning.score) * 10);
    const thresholdTenths = Math.round(boundary.threshold * 10);
    const targetTenths = thresholdTenths - 1;
    const distance = (shownTenths - targetTenths) / 10;
    distanceLines.push(
      `${boundary.level} limit just reached: ${oneDecimal(boundary.threshold)}.`,
      `The score must fall by ${oneDecimal(distance)} to ${oneDecimal(targetTenths / 10)} to enter ${boundary.lowerLevel}.`,
      `At exactly ${oneDecimal(boundary.threshold)}, the score stays at ${boundary.level}.`,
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
