/** Safe picker display for invalid and failed belt import previews. */

import type { BeltProblem } from "../../core/src/belt-reader.ts";
import type {
  ImportFailureReason,
  ImportResult,
} from "../../core/src/import-preview.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

type ImportProblemResult = Extract<
  ImportResult,
  { status: "invalid" | "failed" }
>;

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

const failureDetails: Record<ImportFailureReason, string> = {
  "not-https": "The link must use HTTPS.",
  "too-large": "The belt file exceeds the size limit.",
  "timed-out": "Import timed out.",
  cancelled: "Import cancelled.",
  "not-found": "The belt file could not be found.",
  "not-text": "The belt content is not readable text.",
  unreachable: "The belt could not be read.",
  "bad-redirect": "The link redirected too many times.",
};

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function renderProblem(problem: BeltProblem): ViewNode {
  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Line"),
      el("dd", {}, String(problem.line)),
      el("dt", {}, "Field"),
      el("dd", {}, el("code", {}, cleanText(problem.field))),
      el("dt", {}, "Problem"),
      el("dd", {}, cleanText(problem.message)),
      el("dt", {}, "Suggested fix"),
      el("dd", {}, cleanText(problem.fix)),
    ),
  );
}

function cancelForm(): ViewNode {
  return actionForm(
    "import-review-cancel",
    {},
    el("button", { type: "submit" }, "Cancel import"),
  );
}

/** Builds a view that reports import problems without exposing source or link details. */
export function importProblemsView(result: ImportProblemResult): PickerView {
  if (result.status === "failed") {
    const detail = failureDetails[result.reason];
    return {
      title: "Import failed",
      body: [
        el("h2", {}, "Import failed"),
        el("p", { class: "error" }, detail),
        el("p", {}, "No items were downloaded, saved, approved, or loaded."),
        cancelForm(),
      ],
      announcement: `Import failed: ${detail}`,
    };
  }

  const problems = result.problems
    .map((problem, index) => ({ problem, index }))
    .sort((a, b) => a.problem.line - b.problem.line || a.index - b.index)
    .map(({ problem }) => problem);
  const count = problems.length;
  return {
    title: "Import review",
    body: [
      el("h2", {}, "Belt is invalid"),
      el(
        "p",
        { class: "error" },
        count === 0
          ? "The belt could not be validated."
          : `${count} ${count === 1 ? "problem" : "problems"} found in this belt.`,
      ),
      ...(count === 0 ? [] : [el("ol", {}, ...problems.map(renderProblem))]),
      el("p", {}, "No items were downloaded, saved, approved, or loaded."),
      cancelForm(),
    ],
    announcement:
      count === 0
        ? "Belt is invalid."
        : `Belt is invalid: ${count} ${count === 1 ? "problem" : "problems"} found.`,
  };
}
