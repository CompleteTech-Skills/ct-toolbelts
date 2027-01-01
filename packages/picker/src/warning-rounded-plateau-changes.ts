import type { LoadScore } from "../../core/src/load-score.ts";
import { announceScoreChange } from "./accessibility.ts";
import { el, type ViewElement } from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningRoundedPlateauInput = {
  readonly previous: LoadScore;
  readonly current: LoadScore;
  readonly previousOptions: DescribeScoreOptions;
  readonly currentOptions: DescribeScoreOptions;
};

export type WarningRoundedPlateauChange = {
  readonly previousWarning: ScoreWarning;
  readonly currentWarning: ScoreWarning;
  readonly view: ViewElement;
  readonly announcement: string | null;
};

function scoreSummary(warning: ScoreWarning): string {
  return warning.level === null
    ? `Load score ${warning.score}.`
    : `Load score ${warning.score} (${warning.label}).`;
}

function detailChanges(previous: LoadScore, current: LoadScore): string[] {
  const changes: string[] = [];
  if (previous.itemCount !== current.itemCount) {
    changes.push(
      `Loaded item count changed from ${previous.itemCount} to ${current.itemCount}.`,
    );
  }
  if (previous.tokensUsed !== current.tokensUsed) {
    changes.push(
      `Loaded size changed from ${previous.tokensUsed} to ${current.tokensUsed} tokens.`,
    );
  }
  if (previous.contextCapacity !== current.contextCapacity) {
    const before =
      previous.contextCapacity === null ? "unknown" : previous.contextCapacity;
    const after =
      current.contextCapacity === null ? "unknown" : current.contextCapacity;
    changes.push(`Context capacity changed from ${before} to ${after}.`);
  }
  return changes;
}

function warningDetails(warning: ScoreWarning): string[] {
  return [warning.message, warning.note].filter(
    (value): value is string => value !== null,
  );
}

/** Explain score refreshes without mistaking a rounded plateau for a level crossing. */
export function describeWarningRoundedPlateauChange(
  input: WarningRoundedPlateauInput,
): WarningRoundedPlateauChange {
  const previousWarning = describeScore(input.previous, input.previousOptions);
  const currentWarning = describeScore(input.current, input.currentOptions);
  const sameDisplay = previousWarning.score === currentWarning.score;
  const sameLevel = previousWarning.level === currentWarning.level;
  const levelTransition =
    previousWarning.level !== null &&
    currentWarning.level !== null &&
    !sameLevel;
  const showWarningDetails =
    currentWarning.level !== null &&
    (levelTransition || previousWarning.level === null);
  const details = detailChanges(input.previous, input.current);
  const estimateChanged = previousWarning.note !== currentWarning.note;
  if (estimateChanged) {
    details.push(
      currentWarning.note === null
        ? "Estimate details no longer apply."
        : previousWarning.note === null
          ? currentWarning.note
          : `Estimate details changed: ${currentWarning.note}`,
    );
  }

  let summary: string;
  if (levelTransition) {
    summary = `Warning level changed from ${previousWarning.label} to ${currentWarning.label}; ${scoreSummary(currentWarning)}`;
  } else if (previousWarning.level === null && currentWarning.level === null) {
    summary = "Load score is still unknown.";
  } else if (previousWarning.level === null || currentWarning.level === null) {
    summary = `Load score changed from ${previousWarning.score} to ${currentWarning.score}.`;
  } else if (sameDisplay && details.length > 0) {
    summary = `Displayed score stayed at ${currentWarning.score} (${currentWarning.label}) while the load details changed.`;
  } else if (sameDisplay) {
    summary = `Displayed score and warning level stayed at ${currentWarning.score} (${currentWarning.label}).`;
  } else {
    summary = `Displayed score changed from ${previousWarning.score} to ${currentWarning.score}; warning level is ${currentWarning.label}.`;
  }

  const announcement = showWarningDetails
    ? [
        summary,
        ...warningDetails(currentWarning),
        currentWarning.confirm === "click"
          ? "A confirmation click is required before loading."
          : currentWarning.confirm === "waiting"
            ? "Loading is waiting for a person to confirm."
            : null,
      ]
        .filter((value): value is string => value !== null)
        .join(" ")
    : sameDisplay && details.length > 0
      ? [summary, ...details].join(" ")
      : announceScoreChange(previousWarning, currentWarning);

  const children = [el("p", {}, summary)];
  if (details.length > 0)
    children.push(
      el("ul", {}, ...details.map((detail) => el("li", {}, detail))),
    );
  if (showWarningDetails) {
    for (const detail of warningDetails(currentWarning)) {
      children.push(el("p", {}, detail));
    }
    if (currentWarning.confirm === "click") {
      children.push(
        el("p", {}, "A confirmation click is required before loading."),
      );
    } else if (currentWarning.confirm === "waiting") {
      children.push(el("p", {}, "Loading is waiting for a person to confirm."));
    }
  }

  return {
    previousWarning,
    currentWarning,
    view: el("section", { "aria-label": "Load score update" }, ...children),
    announcement,
  };
}
