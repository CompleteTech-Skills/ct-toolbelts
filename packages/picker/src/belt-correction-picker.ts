/** Follow a belt correction session from its summary to current source lines. */

import { createHash } from "node:crypto";
import {
  compareBeltCorrectionSession,
  type BeltCorrectionSession,
} from "../../core/src/belt-correction-session.ts";
import {
  readBelt,
  type BeltProblem,
  type ReadBeltResult,
} from "../../core/src/belt-reader.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_CORRECTION_PICKER_ACTION = "belt-correction-picker";

export type BeltCorrectionEditor = () => string;

export type BeltCorrectionPicker = {
  revision: number;
  snapshotId: string;
  text: string;
  mode: "local" | "portable";
  editor: BeltCorrectionEditor;
  result: ReadBeltResult;
  changes: BeltCorrectionSession;
  problems: BeltProblem[];
  selectedProblem: number | null;
  announcement: string | null;
};

export type BeltCorrectionPickerActionResult =
  | { status: "unanswered"; picker: BeltCorrectionPicker }
  | { status: "stale"; picker: BeltCorrectionPicker }
  | { status: "shown"; picker: BeltCorrectionPicker };

function snapshotId(
  text: string,
  mode: "local" | "portable",
  revision: number,
): string {
  return createHash("sha256")
    .update(`${mode}\0${revision}\0${text}`)
    .digest("hex");
}

function currentProblems(result: ReadBeltResult): BeltProblem[] {
  return result.ok ? [] : result.problems;
}

function sameProblem(left: BeltProblem, right: BeltProblem): boolean {
  return (
    left.field.replace(/\[\d+\]/g, "[]") ===
      right.field.replace(/\[\d+\]/g, "[]") &&
    left.message === right.message &&
    left.fix === right.fix
  );
}

/** Start from a complete editor snapshot; only a successful read exposes a belt. */
export function createBeltCorrectionPicker(
  text: string,
  mode: "local" | "portable",
  editor: BeltCorrectionEditor,
): BeltCorrectionPicker {
  const result = readBelt(text, mode);
  const revision = 0;
  return {
    revision,
    snapshotId: snapshotId(text, mode, revision),
    text,
    mode,
    editor,
    result,
    changes: { remaining: [], resolved: [], newlyReported: [] },
    problems: currentProblems(result),
    selectedProblem: null,
    announcement: null,
  };
}

/** Read and compare the editor's next complete snapshot in the original mode. */
export function acceptBeltCorrectionSnapshot(
  picker: BeltCorrectionPicker,
): BeltCorrectionPicker {
  const text = picker.editor();
  const revision = picker.revision + 1;
  const result = readBelt(text, picker.mode);
  const changes = compareBeltCorrectionSession(
    picker.result,
    picker.text,
    result,
    text,
  );
  const problems = currentProblems(result);
  const selected =
    picker.selectedProblem === null
      ? undefined
      : picker.problems[picker.selectedProblem];
  const carriedSelection = selected
    ? changes.remaining.find((problem) => sameProblem(selected, problem))
    : undefined;
  const resolvedSelection =
    selected !== undefined &&
    changes.resolved.some(
      (problem) =>
        problem.field === selected.field &&
        problem.message === selected.message &&
        problem.fix === selected.fix,
    );
  const selectedIndex =
    carriedSelection && !resolvedSelection
      ? problems.findIndex(
          (problem) =>
            problem.field === carriedSelection.field &&
            problem.message === carriedSelection.message &&
            problem.fix === carriedSelection.fix,
        )
      : -1;
  const repaired =
    selected !== undefined && (resolvedSelection || selectedIndex === -1);
  const announcement = result.ok
    ? changes.resolved.length > 0
      ? "The belt is valid. All validation problems have been repaired."
      : "The belt is valid. No validation problems remain."
    : repaired
      ? `Repaired ${selected.field}. ${problems.length} problem${problems.length === 1 ? "" : "s"} remain; choose one to review.`
      : changes.resolved.length > 0
        ? `${changes.resolved.length} problem${changes.resolved.length === 1 ? " was" : "s were"} repaired. ${problems.length} remain.`
        : null;
  return {
    revision,
    snapshotId: snapshotId(text, picker.mode, revision),
    text,
    mode: picker.mode,
    editor: picker.editor,
    result,
    changes,
    problems,
    selectedProblem: repaired
      ? null
      : selectedIndex >= 0
        ? selectedIndex
        : null,
    announcement,
  };
}

function hidden(picker: BeltCorrectionPicker, problem: number | "summary") {
  return {
    snapshotId: picker.snapshotId,
    problem: String(problem),
  };
}

function label(problem: BeltProblem): string {
  return `${problem.field} (line ${problem.line}): ${problem.message}`;
}

function summaryActions(picker: BeltCorrectionPicker): ViewNode[] {
  return picker.problems.map((problem, index) =>
    actionForm(
      BELT_CORRECTION_PICKER_ACTION,
      hidden(picker, index),
      el("button", { type: "submit" }, `Review ${label(problem)}`),
    ),
  );
}

/** Render the correction summary or the selected current source line. */
export function beltCorrectionPickerView(
  picker: BeltCorrectionPicker,
): PickerView {
  if (picker.result.ok) {
    return {
      title: "Belt is valid",
      body: [
        el("p", {}, `Belt ${picker.result.belt.name} reread successfully.`),
      ],
      announcement:
        picker.announcement ??
        "The belt is valid. No validation problems remain.",
    };
  }
  const body: ViewNode[] = [];
  if (picker.selectedProblem === null) {
    body.push(
      el(
        "p",
        {},
        `${picker.problems.length} current validation problem${picker.problems.length === 1 ? "" : "s"}.`,
      ),
    );
    if (picker.changes.resolved.length > 0) {
      body.push(el("h2", {}, "Repaired"));
      body.push(
        ...picker.changes.resolved.map((problem) =>
          el("p", {}, label(problem)),
        ),
      );
    }
    if (picker.changes.newlyReported.length > 0) {
      body.push(el("h2", {}, "New problems"));
      body.push(
        ...picker.changes.newlyReported.map((problem) =>
          el("p", {}, label(problem)),
        ),
      );
    }
    body.push(el("h2", {}, "Remaining problems"), ...summaryActions(picker));
  } else {
    const problem = picker.problems[picker.selectedProblem];
    if (!problem) {
      return beltCorrectionPickerView({ ...picker, selectedProblem: null });
    }
    body.push(
      el("h2", {}, `Line ${problem.line}`),
      el("p", {}, label(problem)),
      el("p", {}, `Fix: ${problem.fix}`),
      actionForm(
        BELT_CORRECTION_PICKER_ACTION,
        hidden(picker, "summary"),
        el("button", { type: "submit" }, "Return to change summary"),
      ),
    );
  }
  return {
    title:
      picker.selectedProblem === null
        ? "Belt correction summary"
        : "Review belt error line",
    body,
    announcement:
      picker.announcement ??
      (picker.selectedProblem === null
        ? `${picker.problems.length} current belt validation problem${picker.problems.length === 1 ? "" : "s"}. Choose one to navigate to its line.`
        : `Reviewing ${label(picker.problems[picker.selectedProblem]!)}`),
  };
}

/** Reject actions from older snapshots before applying any navigation. */
export function readBeltCorrectionPickerAction(
  values: ActionValues,
  current: BeltCorrectionPicker,
): BeltCorrectionPickerActionResult {
  const action = values.action?.length === 1 ? values.action[0] : undefined;
  const id = values.snapshotId?.length === 1 ? values.snapshotId[0] : undefined;
  const rawProblem =
    values.problem?.length === 1 ? values.problem[0] : undefined;
  if (
    action !== BELT_CORRECTION_PICKER_ACTION ||
    id === undefined ||
    rawProblem === undefined
  ) {
    return { status: "unanswered", picker: current };
  }
  if (id !== current.snapshotId) return { status: "stale", picker: current };
  if (rawProblem === "summary") {
    return { status: "shown", picker: { ...current, selectedProblem: null } };
  }
  if (
    !/^(0|[1-9]\d*)$/.test(rawProblem) ||
    Number(rawProblem) >= current.problems.length
  ) {
    return { status: "unanswered", picker: current };
  }
  return {
    status: "shown",
    picker: { ...current, selectedProblem: Number(rawProblem) },
  };
}
