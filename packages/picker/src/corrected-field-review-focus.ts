/** Keep focus on the same unresolved belt field across text edits. */

import { parseDocument } from "yaml";
import { compareBeltCorrectionSession } from "../../core/src/belt-correction-session.ts";
import type { LocatedBeltProblem } from "../../core/src/belt-diagnostic-column-locator.ts";
import type {
  BeltProblem,
  ReadBeltResult,
} from "../../core/src/belt-reader.ts";
import {
  createBeltFieldLocationReview,
  type BeltFieldLocationReview,
} from "./belt-field-location-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const CORRECTED_FIELD_REVIEW_FOCUS_ACTION =
  "corrected-field-review-focus";

export type FocusedBeltProblem = {
  field: string;
  line: number;
  column?: number;
  message: string;
  fix: string;
};

export type CorrectedFieldFocusNotice =
  | { kind: "none" }
  | {
      kind: "kept";
      previous: FocusedBeltProblem;
      current: FocusedBeltProblem;
      message: string;
    }
  | {
      kind: "resolved";
      previous: FocusedBeltProblem;
      message: string;
    }
  | {
      kind: "lost";
      previous: FocusedBeltProblem;
      reason: "parse-error" | "ambiguous" | "unavailable";
      message: string;
    };

export type CorrectedFieldReviewFocus = {
  review: BeltFieldLocationReview;
  focus: FocusedBeltProblem | null;
  notice: CorrectedFieldFocusNotice;
};

export type CorrectedFieldReviewFocusActionResult =
  | { status: "unanswered"; state: CorrectedFieldReviewFocus }
  | { status: "stale"; state: CorrectedFieldReviewFocus }
  | { status: "shown"; state: CorrectedFieldReviewFocus };

function stripColumn(
  problem: LocatedBeltProblem | FocusedBeltProblem,
): BeltProblem {
  return {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
}

function toReadBeltResult(review: BeltFieldLocationReview): ReadBeltResult {
  if (review.result.ok) {
    return { ok: true, belt: review.result.belt };
  }
  return {
    ok: false,
    problems: review.result.problems.map(stripColumn),
  };
}

function toFocusedProblem(problem: LocatedBeltProblem): FocusedBeltProblem {
  const focused: FocusedBeltProblem = {
    field: problem.field,
    line: problem.line,
    message: problem.message,
    fix: problem.fix,
  };
  if (problem.column !== undefined) {
    focused.column = problem.column;
  }
  return focused;
}

function problemKey(problem: BeltProblem): string {
  return JSON.stringify([
    problem.line,
    problem.field,
    problem.message,
    problem.fix,
  ]);
}

function normalizedField(field: string): string {
  return field.replace(/\[\d+\]/g, "[]");
}

function isAncestorField(ancestor: string, field: string): boolean {
  if (ancestor === "$") return true;
  if (!field.startsWith(ancestor)) return false;
  const boundary = field[ancestor.length];
  return boundary === "." || boundary === "[";
}

function hasSyntaxError(text: string): boolean {
  try {
    return (
      parseDocument(text, { schema: "core", uniqueKeys: true }).errors.length >
      0
    );
  } catch {
    return true;
  }
}

function selectedProblemFromReview(
  review: BeltFieldLocationReview,
): FocusedBeltProblem | null {
  if (review.result.ok || review.selectedLine === null) return null;
  const line = review.lines.find((entry) => entry.line === review.selectedLine);
  const problem = line?.problems[review.selectedProblem];
  return problem ? toFocusedProblem(problem) : null;
}

function findLocationForProblem(
  review: BeltFieldLocationReview,
  target: BeltProblem,
): { line: number; problemIndex: number; located: LocatedBeltProblem } | null {
  const key = problemKey(target);
  for (const group of review.lines) {
    for (let index = 0; index < group.problems.length; index++) {
      const candidate = group.problems[index]!;
      if (problemKey(candidate) === key) {
        return { line: group.line, problemIndex: index, located: candidate };
      }
    }
  }
  return null;
}

function formatPosition(
  problem: FocusedBeltProblem | LocatedBeltProblem,
): string {
  return problem.column === undefined
    ? `line ${problem.line}`
    : `line ${problem.line}, column ${problem.column}`;
}

function problemLabel(problem: LocatedBeltProblem): string {
  return `${problem.field} (${formatPosition(problem)}): ${problem.message}`;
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

/** Create a read-only location review with optional initial field focus. */
export function createCorrectedFieldReviewFocus(
  text: string,
  mode: "local" | "portable",
  selectedLine: number | null = null,
  selectedProblem = 0,
): CorrectedFieldReviewFocus {
  const review = createBeltFieldLocationReview(
    text,
    mode,
    selectedLine,
    selectedProblem,
  );
  return {
    review,
    focus: selectedProblemFromReview(review),
    notice: { kind: "none" },
  };
}

/**
 * Rebuild source locations from the latest text and keep focus only when
 * compareBeltCorrectionSession maps the previous problem unambiguously.
 */
export function updateCorrectedFieldReviewFocus(
  previous: CorrectedFieldReviewFocus,
  nextText: string,
  mode: "local" | "portable" = previous.review.mode,
): CorrectedFieldReviewFocus {
  const nextReview = createBeltFieldLocationReview(nextText, mode);
  if (previous.focus === null) {
    return {
      review: nextReview,
      focus: null,
      notice: { kind: "none" },
    };
  }

  const previousFocus = previous.focus;
  if (nextReview.result.ok) {
    return {
      review: nextReview,
      focus: null,
      notice: {
        kind: "resolved",
        previous: previousFocus,
        message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) is fixed. The belt is now valid.`,
      },
    };
  }

  if (hasSyntaxError(nextText)) {
    return {
      review: nextReview,
      focus: null,
      notice: {
        kind: "lost",
        previous: previousFocus,
        reason: "parse-error",
        message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) cannot be located because the updated belt has a syntax or parse error.`,
      },
    };
  }

  const previousRead = toReadBeltResult(previous.review);
  const nextRead = toReadBeltResult(nextReview);
  const previousSingle: ReadBeltResult = {
    ok: false,
    problems: [stripColumn(previousFocus)],
  };

  const selfSession = compareBeltCorrectionSession(
    previousRead,
    previous.review.text,
    previousRead,
    previous.review.text,
  );
  const selfSingle = compareBeltCorrectionSession(
    previousSingle,
    previous.review.text,
    previousRead,
    previous.review.text,
  );
  const selfRemainingKeys = new Set(selfSession.remaining.map(problemKey));
  const uniquelyIdentifiedInPrevious =
    selfSingle.remaining.length === 1 &&
    selfRemainingKeys.has(problemKey(selfSingle.remaining[0]!));

  if (!uniquelyIdentifiedInPrevious) {
    return {
      review: nextReview,
      focus: null,
      notice: {
        kind: "lost",
        previous: previousFocus,
        reason: "ambiguous",
        message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) cannot be tracked unambiguously across this edit.`,
      },
    };
  }

  const session = compareBeltCorrectionSession(
    previousRead,
    previous.review.text,
    nextRead,
    nextText,
  );
  const singleDiff = compareBeltCorrectionSession(
    previousSingle,
    previous.review.text,
    nextRead,
    nextText,
  );
  const remainingKeys = new Set(session.remaining.map(problemKey));

  if (
    singleDiff.remaining.length === 1 &&
    remainingKeys.has(problemKey(singleDiff.remaining[0]!))
  ) {
    const matched = findLocationForProblem(
      nextReview,
      singleDiff.remaining[0]!,
    );
    if (matched) {
      const rebuilt = createBeltFieldLocationReview(
        nextText,
        mode,
        matched.line,
        matched.problemIndex,
      );
      const currentFocus = toFocusedProblem(matched.located);
      const moved =
        currentFocus.field !== previousFocus.field ||
        currentFocus.line !== previousFocus.line ||
        currentFocus.column !== previousFocus.column;
      const message = moved
        ? `Still unresolved: ${currentFocus.field} moved from ${previousFocus.field} (${formatPosition(previousFocus)}) to ${formatPosition(currentFocus)}.`
        : `Still unresolved at ${currentFocus.field} (${formatPosition(currentFocus)}).`;
      return {
        review: rebuilt,
        focus: currentFocus,
        notice: {
          kind: "kept",
          previous: previousFocus,
          current: currentFocus,
          message,
        },
      };
    }
  }

  const prevNormalized = normalizedField(previousFocus.field);
  const ambiguousReplacement = session.newlyReported.some(
    (problem) =>
      normalizedField(problem.field) === prevNormalized &&
      problem.message === previousFocus.message,
  );
  if (ambiguousReplacement) {
    return {
      review: nextReview,
      focus: null,
      notice: {
        kind: "lost",
        previous: previousFocus,
        reason: "ambiguous",
        message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) cannot be located unambiguously after this edit.`,
      },
    };
  }

  // The reader can reject a field after YAML parsing succeeds (for example,
  // anchors are unsupported). Keep the focus on a unique diagnostic for the
  // same field even when its message changed, rather than calling it fixed.
  const sameFieldProblems = nextReview.result.problems.filter(
    (problem) => problem.field === previousFocus.field,
  );
  if (sameFieldProblems.length === 1) {
    const current = findLocationForProblem(nextReview, sameFieldProblems[0]!);
    if (current) {
      const rebuilt = createBeltFieldLocationReview(
        nextText,
        mode,
        current.line,
        current.problemIndex,
      );
      const currentFocus = toFocusedProblem(current.located);
      return {
        review: rebuilt,
        focus: currentFocus,
        notice: {
          kind: "kept",
          previous: previousFocus,
          current: currentFocus,
          message: `Still unresolved at ${currentFocus.field} (${formatPosition(currentFocus)}).`,
        },
      };
    }
  }

  // A parent validation error can prevent the reader from reporting a child
  // error, so its absence does not prove that the focused value was fixed.
  const unavailableAncestor = nextReview.result.problems.find((problem) =>
    isAncestorField(problem.field, previousFocus.field),
  );
  const itemField = /^(items\[\d+\])\.(.+)$/.exec(previousFocus.field);
  const invalidDiscriminator =
    itemField &&
    itemField[2] !== "kind" &&
    nextReview.result.problems.find(
      (problem) => problem.field === `${itemField[1]}.kind`,
    );
  const unavailableField = unavailableAncestor ?? invalidDiscriminator;
  if (unavailableField) {
    return {
      review: nextReview,
      focus: null,
      notice: {
        kind: "lost",
        previous: previousFocus,
        reason: "unavailable",
        message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) cannot be checked because its parent field ${unavailableField.field} is invalid.`,
      },
    };
  }

  const prevKey = problemKey(stripColumn(previousFocus));
  const wasResolved = session.resolved.some(
    (problem) => problemKey(problem) === prevKey,
  );
  if (wasResolved) {
    return {
      review: nextReview,
      focus: null,
      notice: {
        kind: "resolved",
        previous: previousFocus,
        message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) is fixed. Review the remaining problems.`,
      },
    };
  }

  return {
    review: nextReview,
    focus: null,
    notice: {
      kind: "lost",
      previous: previousFocus,
      reason: "unavailable",
      message: `Previous error at ${previousFocus.field} (${formatPosition(previousFocus)}) cannot be located in the updated belt.`,
    },
  };
}

/** Render a read-only view that never offers a partially parsed belt for use. */
export function correctedFieldReviewFocusView(
  state: CorrectedFieldReviewFocus,
): PickerView {
  const { review, notice } = state;
  const noticeNodes: ViewNode[] =
    notice.kind === "none" ? [] : [el("p", {}, notice.message)];

  if (review.result.ok) {
    return {
      title: "Belt is valid",
      body: [
        ...noticeNodes,
        el("p", {}, `Belt ${review.result.belt.name} reread successfully.`),
      ],
      announcement:
        notice.kind === "none"
          ? "The belt is valid. No validation problems remain."
          : notice.message,
    };
  }

  const body: ViewNode[] = [
    ...noticeNodes,
    el(
      "p",
      {},
      `${review.result.problems.length} validation ${review.result.problems.length === 1 ? "problem" : "problems"}. Read-only review; this belt cannot be used until all errors are fixed.`,
    ),
  ];

  if (review.selectedLine === null) {
    body.push(el("h2", {}, "All validation problems"));
    for (const group of review.lines) {
      for (const [index, problem] of group.problems.entries()) {
        body.push(
          el("p", {}, problemLabel(problem), ` Fix: ${problem.fix}`),
          actionForm(
            CORRECTED_FIELD_REVIEW_FOCUS_ACTION,
            hiddenAction(review, group.line, index),
            el("button", { type: "submit" }, `Focus ${problemLabel(problem)}`),
          ),
        );
      }
    }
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
          CORRECTED_FIELD_REVIEW_FOCUS_ACTION,
          hiddenAction(review, line.line, index),
          el("button", { type: "submit" }, `Focus ${problemLabel(candidate)}`),
        ),
      );
    }
    body.push(
      actionForm(
        CORRECTED_FIELD_REVIEW_FOCUS_ACTION,
        hiddenAction(review, null, 0),
        el("button", { type: "submit" }, "Return to all problems"),
      ),
    );
  }

  const announcement =
    notice.kind !== "none"
      ? notice.message
      : review.selectedLine === null
        ? `${review.result.problems.length} belt validation ${review.result.problems.length === 1 ? "problem" : "problems"}. Choose a field to follow through edits.`
        : `Focusing ${review.lines.find((line) => line.line === review.selectedLine)!.problems[review.selectedProblem]!.field} on line ${review.selectedLine}.`;

  return {
    title: "Review belt field errors",
    body,
    announcement,
  };
}

/** Accept only a focus action bound to the current source snapshot. */
export function readCorrectedFieldReviewFocusAction(
  values: ActionValues,
  current: CorrectedFieldReviewFocus,
): CorrectedFieldReviewFocusActionResult {
  const action = values.action?.length === 1 ? values.action[0] : undefined;
  const id = values.reviewId?.length === 1 ? values.reviewId[0] : undefined;
  const rawLine = values.line?.length === 1 ? values.line[0] : undefined;
  const rawProblem =
    values.problem?.length === 1 ? values.problem[0] : undefined;
  if (
    action !== CORRECTED_FIELD_REVIEW_FOCUS_ACTION ||
    id === undefined ||
    rawLine === undefined ||
    rawProblem === undefined ||
    !/^(0|[1-9]\d*)$/.test(rawProblem)
  ) {
    return { status: "unanswered", state: current };
  }
  if (id !== current.review.reviewId) {
    return { status: "stale", state: current };
  }
  if (rawLine === "list") {
    return {
      status: "shown",
      state: createCorrectedFieldReviewFocus(
        current.review.text,
        current.review.mode,
        null,
        0,
      ),
    };
  }
  if (!/^(0|[1-9]\d*)$/.test(rawLine)) {
    return { status: "unanswered", state: current };
  }
  const selectedLine = Number(rawLine);
  const problemIndex = Number(rawProblem);
  const group = current.review.lines.find(
    (entry) => entry.line === selectedLine,
  );
  if (!group || problemIndex >= group.problems.length) {
    return { status: "unanswered", state: current };
  }
  return {
    status: "shown",
    state: createCorrectedFieldReviewFocus(
      current.review.text,
      current.review.mode,
      selectedLine,
      problemIndex,
    ),
  };
}
