import { announceScoreChange } from "./accessibility.ts";
import {
  pickerSelectionCostDelta,
  type PickerSelectionCostDeltaInput,
} from "./picker-selection-cost-delta.ts";
import { el, type PickerView } from "./picker-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";
import { searchView, type SearchState } from "./search-view.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";

export type SelectionCostSnapshot = {
  readonly results: string | null;
  readonly current: ScoreWarning;
  readonly projected: ScoreWarning;
};

function scoreSentence(subject: string, warning: ScoreWarning): string {
  const level = warning.level === null ? "" : `, ${warning.label}`;
  const note = warning.note === null ? "" : ` ${warning.note}`;
  return `${subject} load score ${warning.score}${level}.${note}`;
}

/**
 * Pass the last displayed snapshot for this search. Start without one for a
 * new search so equal result counts in separate searches are still announced.
 */
export function accessibleSelectionCostChanges(
  search: Extract<SearchState, { state: "results" | "offline" }>,
  scores: PickerSelectionCostDeltaInput,
  previous?: SelectionCostSnapshot,
): { view: PickerView; snapshot: SelectionCostSnapshot } {
  const view = searchView(search);
  const current = describeScore(scores.current.score, scores.current);
  const projected = describeScore(scores.projected.score, scores.projected);
  const parts: string[] = [];
  if (view.announcement && view.announcement !== previous?.results) {
    parts.push(view.announcement);
  }

  // The shared score announcement compares the displayed score, level and
  // estimate note. Confirmation can change independently at a strong warning.
  const currentChanged =
    announceScoreChange(previous?.current ?? null, current) !== null;
  const confirmationChanged = previous?.projected.confirm !== projected.confirm;
  const projectedChanged =
    confirmationChanged ||
    announceScoreChange(previous?.projected ?? null, projected) !== null;

  if (
    currentChanged &&
    projectedChanged &&
    announceScoreChange(current, projected) === null
  ) {
    parts.push(scoreSentence("Current and projected", projected));
  } else {
    if (currentChanged) parts.push(scoreSentence("Current", current));
    if (projectedChanged) parts.push(scoreSentence("Projected", projected));
  }

  if (
    projected.level !== previous?.projected.level &&
    projected.message !== null
  ) {
    parts.push(projected.message);
  }
  if (confirmationChanged) {
    const instruction = confirmationInstruction(projected);
    if (instruction !== null) parts.push(instruction);
  }

  // Result names are h3s. Give the list a parent heading even when the
  // search has no status heading, and put the score before Choose selected.
  const body = [...view.body];
  const list = body.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "search-results",
  );
  if (list !== -1) body.splice(list, 0, el("h2", {}, "Search results"));
  const form = body.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "pick-items-form",
  );
  body.splice(
    form === -1 ? body.length : form,
    0,
    pickerSelectionCostDelta(scores),
  );

  return {
    view: {
      ...view,
      body,
      announcement: parts.length === 0 ? null : parts.join(" "),
    },
    snapshot: { results: view.announcement, current, projected },
  };
}
