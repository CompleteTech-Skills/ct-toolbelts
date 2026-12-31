import { el, type ViewElement } from "./picker-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";
import type { ScorePreviewResult } from "./search-result-selection.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";

export type PickerSelectionCostDeltaInput = {
  readonly current: ScorePreviewResult;
  readonly projected: ScorePreviewResult;
};

function scoreLine(
  which: "Current" | "Projected",
  warning: ScoreWarning,
): ViewElement {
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
}: PickerSelectionCostDeltaInput): ViewElement {
  const before = describeScore(current.score, current);
  const after = describeScore(projected.score, projected);
  const instruction = confirmationInstruction(after);
  return el(
    "section",
    { "aria-label": "Selection load score" },
    scoreLine("Current", before),
    scoreLine("Projected", after),
    ...(after.message === null ? [] : [el("p", {}, after.message)]),
    ...(instruction === null ? [] : [el("p", {}, instruction)]),
  );
}
