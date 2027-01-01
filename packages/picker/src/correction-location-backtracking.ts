/** Connect correction location tracking to a selected field review snapshot. */

import type { LocatedBeltProblem } from "../../core/src/belt-diagnostic-column-locator.ts";
import type { BeltDiagnosticEditSummary } from "../../core/src/belt-diagnostic-edit-tracking.ts";
import {
  BELT_CORRECTION_NEXT_ACTION,
  BELT_CORRECTION_PREVIOUS_ACTION,
  createBeltCorrectionNextLocation,
  type BeltCorrectionLocationState,
} from "./belt-correction-next-location.ts";
import {
  beltFieldLocationReviewView,
  createBeltFieldLocationReview,
  type BeltFieldLocationReview,
} from "./belt-field-location-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type CorrectionLocationSnapshot = {
  readonly field: string;
  readonly line: number;
  readonly column?: number;
  readonly message: string;
  readonly fix: string;
};

export type CorrectionLocationBacktrackingState = {
  readonly snapshot: CorrectionLocationSnapshot;
  readonly status: BeltCorrectionLocationState["status"];
  readonly current: LocatedBeltProblem | null;
  readonly candidates: LocatedBeltProblem[];
  readonly problems: LocatedBeltProblem[];
  readonly tracking: BeltDiagnosticEditSummary | null;
  readonly explanation: string;
  readonly documentWide: boolean;
  readonly review: BeltFieldLocationReview;
};

export type CorrectionLocationBacktracking = {
  state(): CorrectionLocationBacktrackingState;
  update(text: string): CorrectionLocationBacktrackingState;
  handle(values: ActionValues): CorrectionLocationBacktrackingState;
  view(): PickerView;
};

function copyProblem(problem: LocatedBeltProblem): CorrectionLocationSnapshot {
  return {
    field: problem.field,
    line: problem.line,
    ...(problem.column === undefined ? {} : { column: problem.column }),
    message: problem.message,
    fix: problem.fix,
  };
}

function selectedProblemIndex(review: BeltFieldLocationReview): number {
  let index = 0;
  for (const group of review.lines) {
    for (let localIndex = 0; localIndex < group.problems.length; localIndex++) {
      if (
        group.line === review.selectedLine &&
        localIndex === review.selectedProblem
      ) {
        return index;
      }
      index++;
    }
  }
  return 0;
}

function reviewAt(
  text: string,
  mode: "local" | "portable",
  location: LocatedBeltProblem | null,
): BeltFieldLocationReview {
  if (!location) return createBeltFieldLocationReview(text, mode);
  const base = createBeltFieldLocationReview(text, mode);
  const group = base.lines.find((entry) => entry.line === location.line);
  const problem = group?.problems.findIndex(
    (entry) =>
      entry.field === location.field &&
      entry.message === location.message &&
      entry.fix === location.fix &&
      entry.column === location.column,
  );
  return createBeltFieldLocationReview(
    text,
    mode,
    group && problem !== undefined && problem >= 0 ? group.line : null,
    problem !== undefined && problem >= 0 ? problem : 0,
  );
}

/** Preserve the selected diagnostic while the corrected field review is edited. */
export function createCorrectionLocationBacktracking(
  review: BeltFieldLocationReview,
): CorrectionLocationBacktracking {
  if (review.result.ok) {
    throw new TypeError(
      "A correction location requires an unresolved problem.",
    );
  }
  const selectedGroup = review.lines.find(
    (group) => group.line === review.selectedLine,
  );
  const selected =
    selectedGroup?.problems[review.selectedProblem] ??
    review.result.problems[0];
  if (!selected) throw new TypeError("The review has no validation problems.");

  const snapshot = copyProblem(selected);
  const navigator = createBeltCorrectionNextLocation(review.text, review.mode, {
    initialIndex: selectedProblemIndex(review),
  });
  let currentReview = review;

  function state(): CorrectionLocationBacktrackingState {
    const current = navigator.state();
    return {
      snapshot,
      status: current.status,
      current: current.current,
      candidates: current.candidates,
      problems: current.problems,
      tracking: current.tracking,
      explanation: current.explanation,
      documentWide: current.documentWide,
      review: currentReview,
    };
  }

  function syncReview(current: BeltCorrectionLocationState): void {
    currentReview = reviewAt(latestText, currentReview.mode, current.current);
  }

  let latestText = review.text;

  function update(text: string): CorrectionLocationBacktrackingState {
    latestText = text;
    syncReview(navigator.update(text));
    return state();
  }

  function handle(values: ActionValues): CorrectionLocationBacktrackingState {
    const current = navigator.handle(values);
    syncReview(current);
    return state();
  }

  function view(): PickerView {
    const current = navigator.state();
    const location =
      snapshot.column === undefined
        ? `line ${snapshot.line}`
        : `line ${snapshot.line}, column ${snapshot.column}`;
    const base = beltFieldLocationReviewView(currentReview);
    const currentIndex = current.current
      ? current.problems.findIndex(
          (problem) =>
            problem.line === current.current!.line &&
            problem.field === current.current!.field &&
            problem.column === current.current!.column &&
            problem.message === current.current!.message &&
            problem.fix === current.current!.fix,
        )
      : -1;
    const navigation = [
      ...(currentIndex > 0
        ? [
            actionForm(
              BELT_CORRECTION_PREVIOUS_ACTION,
              {},
              el("button", { type: "submit" }, "Previous problem"),
            ),
          ]
        : []),
      ...(currentIndex >= 0 && currentIndex < current.problems.length - 1
        ? [
            actionForm(
              BELT_CORRECTION_NEXT_ACTION,
              {},
              el("button", { type: "submit" }, "Next problem"),
            ),
          ]
        : []),
    ];
    return {
      ...base,
      title: "Correction location backtracking",
      body: [
        el(
          "section",
          { "aria-label": "Selected problem snapshot" },
          el("h2", {}, "Selected problem snapshot"),
          el("p", {}, `${snapshot.field} (${location})`),
          el("p", {}, snapshot.message),
        ),
        el("p", {}, current.explanation),
        ...navigation,
        ...base.body,
      ],
      announcement: current.explanation,
    };
  }

  return { state, update, handle, view };
}

export function correctionLocationNextAction(): ActionValues {
  return { action: [BELT_CORRECTION_NEXT_ACTION] };
}

export function correctionLocationPreviousAction(): ActionValues {
  return { action: [BELT_CORRECTION_PREVIOUS_ACTION] };
}
