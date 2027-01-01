import {
  describeScore,
  scoreWarningText,
  type ScoreWarning,
} from "./score-warning.ts";
import {
  explainWarningLevelChange,
  type WarningLevelChangeOptions,
  type WarningLevelChangePreview,
  type WarningLevelChangeSummary,
} from "./warning-level-change-history.ts";

export type WarningUnknownIntervalKind =
  "leading" | "middle" | "trailing" | "all-unknown";

export type WarningUnknownInterval = {
  readonly kind: WarningUnknownIntervalKind;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly unknownCount: number;
  readonly beforeIndex: number | null;
  readonly before: ScoreWarning | null;
  readonly beforeText: string | null;
  readonly afterIndex: number | null;
  readonly after: ScoreWarning | null;
  readonly afterText: string | null;
  readonly sameDisplayValue: boolean;
  readonly sameDisplayChangedLevel: boolean;
  readonly levelChangedAcrossGap: boolean;
  readonly resumedTransition: WarningLevelChangeSummary | null;
  readonly summaryText: string;
};

export type WarningUnknownIntervalsSummary = {
  readonly previews: readonly ScoreWarning[];
  readonly unknownCount: number;
  readonly knownCount: number;
  readonly hasUnknowns: boolean;
  readonly intervals: readonly WarningUnknownInterval[];
  readonly latest: ScoreWarning | null;
  readonly latestText: string | null;
  readonly latestChange: WarningLevelChangeSummary | null;
  readonly visibleText: string;
  readonly announcement: string;
};

function confirmationNote(warning: ScoreWarning): string {
  if (warning.confirm === "click") {
    return "A person must confirm before loading.";
  }
  if (warning.confirm === "waiting") {
    return "Waiting for a person to confirm before loading.";
  }
  return "No confirmation click is required.";
}

function previewCountLabel(count: number): string {
  return count === 1
    ? "1 preview could not be scored."
    : `${count} previews could not be scored.`;
}

function withPeriod(text: string): string {
  return text.endsWith(".") ? text : `${text}.`;
}

function intervalKind(
  before: ScoreWarning | null,
  after: ScoreWarning | null,
): WarningUnknownIntervalKind {
  if (before === null && after === null) {
    return "all-unknown";
  }
  if (before === null) {
    return "leading";
  }
  if (after === null) {
    return "trailing";
  }
  return "middle";
}

function buildIntervalText(
  beforeText: string | null,
  unknownCount: number,
  after: ScoreWarning | null,
  afterText: string | null,
  sameDisplayValue: boolean,
  sameDisplayChangedLevel: boolean,
  resumedTransition: WarningLevelChangeSummary | null,
): string {
  const parts: string[] = [
    beforeText !== null
      ? withPeriod(`Last known score before gap: ${beforeText}`)
      : "No known score before gap.",
    previewCountLabel(unknownCount),
  ];

  if (after !== null && afterText !== null) {
    parts.push(withPeriod(`First known score after gap: ${afterText}`));
    if (sameDisplayChangedLevel) {
      parts.push("Same displayed score under changed limits.");
    } else if (sameDisplayValue) {
      parts.push("Resumed at the same displayed value.");
    }
    if (beforeText !== null) {
      parts.push(
        "It is not known when any level change happened during the gap.",
      );
      if (
        resumedTransition !== null &&
        resumedTransition.crossedMultipleLevels
      ) {
        parts.push(
          "Intermediate warnings between the known scores were not shown or answered.",
        );
      }
    } else {
      parts.push(
        "Context size was unavailable, and it is not known when this level began.",
      );
    }
    parts.push(
      `At the first known score after this gap: ${confirmationNote(after)}`,
    );
  } else {
    parts.push("No known score after gap yet.");
    parts.push("Context size was unavailable; status remains unknown.");
  }

  return parts.join(" ");
}

/**
 * Produce a read-only summary of score warnings and unknown-context gaps
 * across a sequence of previews. Does not confirm or load anything.
 */
export function summarizeWarningUnknownIntervals(
  previewSequence: readonly WarningLevelChangePreview[],
  options: WarningLevelChangeOptions = {},
): WarningUnknownIntervalsSummary {
  const warnings: ScoreWarning[] = previewSequence.map((preview) =>
    Object.freeze({ ...describeScore(preview.score, preview.options) }),
  );
  const frozenPreviews = Object.freeze(warnings);

  const intervals: WarningUnknownInterval[] = [];
  let unknownCount = 0;
  let index = 0;

  while (index < warnings.length) {
    if (warnings[index].level !== null) {
      index += 1;
      continue;
    }

    const startIndex = index;
    while (index < warnings.length && warnings[index].level === null) {
      index += 1;
    }
    const endIndex = index - 1;
    const gapSize = endIndex - startIndex + 1;
    unknownCount += gapSize;

    const beforeIndex = startIndex > 0 ? startIndex - 1 : null;
    const before = beforeIndex !== null ? warnings[beforeIndex] : null;
    const beforeText = before !== null ? scoreWarningText(before) : null;

    const afterIndex = index < warnings.length ? index : null;
    const after = afterIndex !== null ? warnings[afterIndex] : null;
    const afterText = after !== null ? scoreWarningText(after) : null;

    const sameDisplayValue =
      before !== null && after !== null && before.score === after.score;
    const sameDisplayChangedLevel =
      sameDisplayValue && before.level !== after.level;
    const levelChangedAcrossGap =
      before !== null && after !== null && before.level !== after.level;

    const resumedTransition =
      beforeIndex !== null && afterIndex !== null
        ? explainWarningLevelChange(
            previewSequence[beforeIndex],
            previewSequence[afterIndex],
            options,
          )
        : null;

    const kind = intervalKind(before, after);
    const summaryText = buildIntervalText(
      beforeText,
      gapSize,
      after,
      afterText,
      sameDisplayValue,
      sameDisplayChangedLevel,
      resumedTransition,
    );

    intervals.push(
      Object.freeze({
        kind,
        startIndex,
        endIndex,
        unknownCount: gapSize,
        beforeIndex,
        before,
        beforeText,
        afterIndex,
        after,
        afterText,
        sameDisplayValue,
        sameDisplayChangedLevel,
        levelChangedAcrossGap,
        resumedTransition,
        summaryText,
      }),
    );
  }

  const frozenIntervals = Object.freeze(intervals);
  const knownCount = warnings.length - unknownCount;
  const hasUnknowns = unknownCount > 0;
  const latest = warnings.length > 0 ? warnings[warnings.length - 1] : null;
  const latestText = latest !== null ? scoreWarningText(latest) : null;
  const latestChange =
    previewSequence.length >= 2
      ? explainWarningLevelChange(
          previewSequence[previewSequence.length - 2],
          previewSequence[previewSequence.length - 1],
          options,
        )
      : null;

  let text: string;
  if (warnings.length === 0) {
    text = "No previews to summarize.";
  } else if (hasUnknowns) {
    const intervalText = frozenIntervals
      .map((interval) => interval.summaryText)
      .join(" ");
    const lastInterval = frozenIntervals[frozenIntervals.length - 1];
    const latestIndex = warnings.length - 1;
    const latestFollowsLastGap =
      latestIndex > (lastInterval.afterIndex ?? latestIndex);
    text =
      latestFollowsLastGap && latestChange !== null
        ? `${intervalText} Latest preview: ${latestChange.visibleText}`
        : intervalText;
  } else if (latestChange !== null) {
    text = latestChange.visibleText;
  } else {
    text = `${withPeriod(latestText as string)} ${confirmationNote(latest as ScoreWarning)}`;
  }

  return Object.freeze({
    previews: frozenPreviews,
    unknownCount,
    knownCount,
    hasUnknowns,
    intervals: frozenIntervals,
    latest,
    latestText,
    latestChange,
    visibleText: text,
    announcement: text,
  });
}
