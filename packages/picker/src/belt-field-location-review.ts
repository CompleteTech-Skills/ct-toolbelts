/** Review belt validation problems by source line in the picker. */

import { createHash } from "node:crypto";
import {
  readBeltWithDiagnosticColumns,
  type LocatedBeltProblem,
} from "../../core/src/belt-diagnostic-column-locator.ts";
import { orderBeltProblemsBySourceLine } from "../../core/src/belt-diagnostic-source-order.ts";
import type { Belt } from "../../core/src/belt-reader.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_FIELD_LOCATION_REVIEW_ACTION = "belt-field-location-review";

export type BeltFieldLocationReview = {
  reviewId: string;
  text: string;
  mode: "local" | "portable";
  result:
    { ok: true; belt: Belt } | { ok: false; problems: LocatedBeltProblem[] };
  lines: {
    line: number;
    problems: LocatedBeltProblem[];
  }[];
  selectedLine: number | null;
  selectedProblem: number;
};

export type BeltFieldLocationReviewActionResult =
  | { status: "unanswered"; review: BeltFieldLocationReview }
  | { status: "stale"; review: BeltFieldLocationReview }
  | { status: "shown"; review: BeltFieldLocationReview };

function reviewId(text: string, mode: "local" | "portable"): string {
  return createHash("sha256").update(`${mode}\0${text}`).digest("hex");
}

/** Read the entire belt and retain each line's diagnostics for focused review. */
export function createBeltFieldLocationReview(
  text: string,
  mode: "local" | "portable",
  selectedLine: number | null = null,
  selectedProblem = 0,
): BeltFieldLocationReview {
  const result = readBeltWithDiagnosticColumns(text, mode);
  const problemsByLine = new Map<number, LocatedBeltProblem[]>();
  if (!result.ok) {
    for (const problem of result.problems) {
      const problems = problemsByLine.get(problem.line) ?? [];
      problems.push(problem);
      problemsByLine.set(problem.line, problems);
    }
  }
  const lines = result.ok
    ? []
    : orderBeltProblemsBySourceLine(result).map((group) => ({
        line: group.line,
        problems: problemsByLine.get(group.line) ?? [],
      }));
  const selected = lines.find((line) => line.line === selectedLine);
  return {
    reviewId: reviewId(text, mode),
    text,
    mode,
    result,
    lines,
    selectedLine: selected ? selected.line : null,
    selectedProblem:
      selected && selected.problems.length > 0
        ? Math.max(0, Math.min(selectedProblem, selected.problems.length - 1))
        : 0,
  };
}

function problemLabel(problem: LocatedBeltProblem): string {
  const position =
    problem.column === undefined
      ? `line ${problem.line}`
      : `line ${problem.line}, column ${problem.column}`;
  return `${problem.field} (${position}): ${problem.message}`;
}

function hiddenAction(
  review: BeltFieldLocationReview,
  line: number | null,
  problem: number,
): Record<string, string> {
  return {
    reviewId: review.reviewId,
    line: line === null ? "list" : String(line),
    problem: String(problem),
  };
}

function lineList(review: BeltFieldLocationReview): ViewNode[] {
  return review.lines.map((line) =>
    actionForm(
      BELT_FIELD_LOCATION_REVIEW_ACTION,
      hiddenAction(review, line.line, 0),
      el(
        "button",
        { type: "submit" },
        `Review line ${line.line} (${line.problems.length} ${line.problems.length === 1 ? "error" : "errors"})`,
      ),
    ),
  );
}

/** Show all problems or focus one problem from a dense source line. */
export function beltFieldLocationReviewView(
  review: BeltFieldLocationReview,
): PickerView {
  if (review.result.ok) {
    return {
      title: "Belt is valid",
      body: [
        el("p", {}, `Belt ${review.result.belt.name} reread successfully.`),
      ],
      announcement: "The belt is valid. No validation problems remain.",
    };
  }

  const body: ViewNode[] = [
    el("p", {}, `${review.result.problems.length} validation problems.`),
  ];
  if (review.selectedLine === null) {
    body.push(el("h2", {}, "All validation problems"));
    body.push(
      ...review.result.problems.map((problem) =>
        el("p", {}, problemLabel(problem), ` Fix: ${problem.fix}`),
      ),
      ...lineList(review),
    );
  } else {
    const line = review.lines.find(
      (entry) => entry.line === review.selectedLine,
    )!;
    const problem = line.problems[review.selectedProblem]!;
    body.push(
      el(
        "h2",
        {},
        `Line ${line.line}: error ${review.selectedProblem + 1} of ${line.problems.length}`,
      ),
      el("p", {}, problemLabel(problem)),
      el("p", {}, `Fix: ${problem.fix}`),
    );
    for (const [index, candidate] of line.problems.entries()) {
      if (index === review.selectedProblem) continue;
      body.push(
        actionForm(
          BELT_FIELD_LOCATION_REVIEW_ACTION,
          hiddenAction(review, line.line, index),
          el("button", { type: "submit" }, `Review ${problemLabel(candidate)}`),
        ),
      );
    }
    body.push(
      actionForm(
        BELT_FIELD_LOCATION_REVIEW_ACTION,
        hiddenAction(review, null, 0),
        el("button", { type: "submit" }, "Return to all problems"),
      ),
    );
  }
  return {
    title: "Review belt field errors",
    body,
    announcement:
      review.selectedLine === null
        ? `${review.result.problems.length} belt validation problems. Choose a source line to review its errors.`
        : `Reviewing problem ${review.selectedProblem + 1} of ${review.lines.find((line) => line.line === review.selectedLine)!.problems.length} on line ${review.selectedLine}.`,
  };
}

/** Accept only a choice bound to the current source snapshot. */
export function readBeltFieldLocationReviewAction(
  values: ActionValues,
  current: BeltFieldLocationReview,
): BeltFieldLocationReviewActionResult {
  const action = values.action?.length === 1 ? values.action[0] : undefined;
  const id = values.reviewId?.length === 1 ? values.reviewId[0] : undefined;
  const rawLine = values.line?.length === 1 ? values.line[0] : undefined;
  const rawProblem =
    values.problem?.length === 1 ? values.problem[0] : undefined;
  if (
    action !== BELT_FIELD_LOCATION_REVIEW_ACTION ||
    id === undefined ||
    rawLine === undefined ||
    rawProblem === undefined ||
    !/^(0|[1-9]\d*)$/.test(rawProblem)
  ) {
    return { status: "unanswered", review: current };
  }
  if (id !== reviewId(current.text, current.mode)) {
    return { status: "stale", review: current };
  }
  const selectedLine = rawLine === "list" ? null : Number(rawLine);
  if (
    selectedLine !== null &&
    !current.lines.some((line) => line.line === selectedLine)
  ) {
    return { status: "unanswered", review: current };
  }
  const updated = createBeltFieldLocationReview(
    current.text,
    current.mode,
    selectedLine,
    Number(rawProblem),
  );
  return { status: "shown", review: updated };
}
