import type { LoadScore, LoadScoreLevel } from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  scoreLevelForDisplayedScore,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningLevelChangePreview = {
  readonly score: LoadScore;
  readonly options: DescribeScoreOptions;
  readonly settings?: ScoreSettings;
};

export type WarningLevelChangeOptions = {
  readonly limitsChanged?: boolean;
};

export type WarningLevelChangeSummary = {
  readonly previous: ScoreWarning;
  readonly current: ScoreWarning;
  readonly previousText: string;
  readonly currentText: string;
  readonly skippedLevels: readonly LoadScoreLevel[];
  readonly crossedMultipleLevels: boolean;
  readonly sameDisplayChangedLevel: boolean;
  readonly limitsChanged: boolean;
  readonly requiresConfirmation: boolean;
  readonly confirmationText: string;
  readonly visibleText: string;
  readonly announcement: string;
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

const LEVEL_LABELS: Readonly<Record<LoadScoreLevel, string>> = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

function findSkippedLevels(
  previous: LoadScoreLevel | null,
  current: LoadScoreLevel | null,
): readonly LoadScoreLevel[] {
  if (previous === null || current === null) {
    return Object.freeze([]);
  }
  const start = LEVEL_ORDER.indexOf(previous);
  const end = LEVEL_ORDER.indexOf(current);
  if (start === -1 || end === -1 || Math.abs(end - start) <= 1) {
    return Object.freeze([]);
  }
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  return Object.freeze(LEVEL_ORDER.slice(low + 1, high));
}

function confirmationNote(warning: ScoreWarning): string {
  if (warning.confirm === "click") {
    return "A person must confirm before loading.";
  }
  if (warning.confirm === "waiting") {
    return "Waiting for a person to confirm before loading.";
  }
  return "No confirmation click is required.";
}

function thresholdNote(
  level: LoadScoreLevel | null,
  settings: ScoreSettings | undefined,
): string | null {
  if (level === null || settings === undefined) return null;
  switch (level) {
    case "good":
    case "warning":
      return `Warning starts at ${settings.warning}.`;
    case "slow-down":
      return `Slow down starts at ${settings.slowDown}.`;
    case "strong-warning":
      return `Strong warning starts at ${settings.strongWarning}.`;
  }
}

function skippedNote(skippedLevels: readonly LoadScoreLevel[]): string | null {
  if (skippedLevels.length === 0) {
    return null;
  }
  const names = skippedLevels.map((level) => LEVEL_LABELS[level]).join(", ");
  const verb = skippedLevels.length === 1 ? "was" : "were";
  const noun = skippedLevels.length === 1 ? "warning" : "warnings";
  return `Intermediate ${noun} (${names}) ${verb} not shown or answered.`;
}

function buildCompactText(
  previousText: string,
  currentText: string,
  sameDisplayChangedLevel: boolean,
  limitsChanged: boolean,
  skippedLevels: readonly LoadScoreLevel[],
  confirmationText: string,
  threshold: string | null,
): string {
  const parts: string[] = [
    `Previous: ${previousText}.`,
    `Current: ${currentText}.`,
  ];

  if (sameDisplayChangedLevel) {
    parts.push("Same displayed score under changed limits.");
  } else if (limitsChanged) {
    parts.push("Limits changed between previews.");
  }

  const skipped = skippedNote(skippedLevels);
  if (skipped !== null) {
    parts.push(skipped);
  }

  parts.push(confirmationText);
  if (threshold !== null) parts.push(threshold);
  return parts.join(" ");
}

/**
 * Produce a compact, read-only explanation of a change between two successive
 * load previews using describeScore and scoreWarningText.
 */
export function explainWarningLevelChange(
  previousPreview: WarningLevelChangePreview,
  currentPreview: WarningLevelChangePreview,
  options: WarningLevelChangeOptions = {},
): WarningLevelChangeSummary {
  const previousSettings = checkScoreSettings(previousPreview.settings);
  const currentSettings = checkScoreSettings(currentPreview.settings);
  const previousLevel =
    previousSettings.ok && previousPreview.score.level !== null
      ? scoreLevelForDisplayedScore(
          previousPreview.score.display,
          previousSettings.settings,
        )
      : previousPreview.score.level;
  const currentLevel =
    currentSettings.ok && currentPreview.score.level !== null
      ? scoreLevelForDisplayedScore(
          currentPreview.score.display,
          currentSettings.settings,
        )
      : currentPreview.score.level;
  const previous = Object.freeze({
    ...describeScore(
      { ...previousPreview.score, level: previousLevel },
      previousPreview.options,
    ),
  });
  const current = Object.freeze({
    ...describeScore(
      { ...currentPreview.score, level: currentLevel },
      currentPreview.options,
    ),
  });

  const previousText = scoreWarningText(previous);
  const currentText = scoreWarningText(current);
  const skippedLevels = findSkippedLevels(previous.level, current.level);
  const crossedMultipleLevels = skippedLevels.length > 0;
  const sameDisplayChangedLevel =
    previous.score === current.score && previous.level !== current.level;
  const limitsChanged =
    options.limitsChanged === true || sameDisplayChangedLevel;
  const requiresConfirmation = current.confirm !== "none";
  const confirmationText = confirmationNote(current);
  const text = buildCompactText(
    previousText,
    currentText,
    sameDisplayChangedLevel,
    limitsChanged,
    skippedLevels,
    confirmationText,
    thresholdNote(
      current.level,
      currentSettings.ok ? currentSettings.settings : undefined,
    ),
  );

  return Object.freeze({
    previous,
    current,
    previousText,
    currentText,
    skippedLevels,
    crossedMultipleLevels,
    sameDisplayChangedLevel,
    limitsChanged,
    requiresConfirmation,
    confirmationText,
    visibleText: text,
    announcement: text,
  });
}
