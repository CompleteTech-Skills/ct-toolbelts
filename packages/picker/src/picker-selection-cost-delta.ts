import { el, type ViewElement } from "./picker-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";
import type { ScorePreviewResult } from "./search-result-selection.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";

export type PickerSelectionCostDeltaInput = {
  readonly current: ScorePreviewResult;
  readonly projected: ScorePreviewResult;
  readonly sectionLabel?: string;
  readonly currentLabel?: string;
  readonly projectedLabel?: string;
};

function confirmLabel(confirm: ScoreWarning["confirm"]): string {
  switch (confirm) {
    case "click":
      return "click confirmation required";
    case "waiting":
      return "waiting for a person to confirm";
    case "none":
      return "no confirmation required";
  }
}

function scoreLine(which: string, warning: ScoreWarning): ViewElement {
  const value =
    warning.level === null
      ? warning.score
      : `${warning.score} (${warning.label})`;
  return el(
    "p",
    {},
    el("strong", {}, `${which} load score is ${value}.`),
    ...(warning.note === null ? [] : [" ", warning.note]),
  );
}

/** Show both previews even when rounding hides a change in the selection. */
export function pickerSelectionCostDelta({
  current,
  projected,
  sectionLabel = "Selection load score",
  currentLabel = "Current",
  projectedLabel = "Projected",
}: PickerSelectionCostDeltaInput): ViewElement {
  const before = describeScore(current.score, current);
  const after = describeScore(projected.score, projected);
  const instruction = confirmationInstruction(after);
  const confirmationChange =
    before.confirm !== after.confirm
      ? el(
          "p",
          {},
          `Confirmation changed from ${confirmLabel(before.confirm)} to ${confirmLabel(after.confirm)}.`,
        )
      : null;
  return el(
    "section",
    { "aria-label": sectionLabel },
    scoreLine(currentLabel, before),
    scoreLine(projectedLabel, after),
    ...(after.message === null ? [] : [el("p", {}, after.message)]),
    ...(confirmationChange === null ? [] : [confirmationChange]),
    ...(instruction === null ? [] : [el("p", {}, instruction)]),
  );
}
