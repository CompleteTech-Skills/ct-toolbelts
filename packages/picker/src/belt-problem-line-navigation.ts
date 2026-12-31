/** Keyboard accessible navigation through locations reported by belt validation. */

import type { BeltProblem } from "../../core/src/belt-reader.ts";
import type { ImportResult } from "../../core/src/import-preview.ts";
import { importProblemsView } from "./import-problems.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_PROBLEM_LINE_PREVIOUS_ACTION = "belt-problem-line-previous";
export const BELT_PROBLEM_LINE_NEXT_ACTION = "belt-problem-line-next";
export const BELT_PROBLEM_LINE_ALL_ACTION = "belt-problem-line-all";

type InvalidImportResult = Extract<ImportResult, { status: "invalid" }>;
type ProblemLocation = { line: number | null; problems: BeltProblem[] };

export type BeltProblemLineNavigation = {
  view(): PickerView;
  handle(values: ActionValues): PickerView;
  replaceDocument(result: InvalidImportResult): PickerView;
};

function locationsFor(problems: readonly BeltProblem[]): ProblemLocation[] {
  const byLine = new Map<number | null, BeltProblem[]>();
  for (const { problem } of problems
    .map((problem, index) => ({ problem, index }))
    .sort((a, b) => a.problem.line - b.problem.line || a.index - b.index)) {
    const line = problem.line > 0 ? problem.line : null;
    const group = byLine.get(line) ?? [];
    group.push(problem);
    byLine.set(line, group);
  }
  const documentProblems = byLine.get(null);
  return [
    ...(documentProblems === undefined
      ? []
      : [{ line: null, problems: documentProblems }]),
    ...[...byLine.entries()]
      .filter(([line]) => line !== null)
      .map(([line, grouped]) => ({ line: line as number, problems: grouped })),
  ];
}

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function renderProblem(problem: BeltProblem): ViewNode {
  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Field"),
      el("dd", {}, el("code", {}, cleanText(problem.field))),
      el("dt", {}, "Problem"),
      el("dd", {}, cleanText(problem.message)),
      el("dt", {}, "Suggested fix"),
      el("dd", {}, cleanText(problem.fix)),
    ),
  );
}

function action(values: ActionValues): string | null {
  const entries = values.action;
  return Array.isArray(entries) && entries.length === 1
    ? (entries[0] ?? null)
    : null;
}

/** Creates a local navigation controller for one invalid import document. */
export function createBeltProblemLineNavigation(
  initialResult: InvalidImportResult,
): BeltProblemLineNavigation {
  let result = initialResult;
  let locations = locationsFor(result.problems);
  let position = 0;
  let showingAll = locations.length === 0;

  function view(): PickerView {
    if (showingAll) return importProblemsView(result);

    const location = locations[position];
    if (location === undefined) return importProblemsView(result);

    const count = locations.length;
    const label =
      location.line === null ? "Document level" : `Line ${location.line}`;
    const navigation: ViewNode[] = [];
    if (position > 0) {
      navigation.push(
        actionForm(
          BELT_PROBLEM_LINE_PREVIOUS_ACTION,
          {},
          el("button", { type: "submit" }, "Previous affected line"),
        ),
      );
    }
    if (position + 1 < count) {
      navigation.push(
        actionForm(
          BELT_PROBLEM_LINE_NEXT_ACTION,
          {},
          el("button", { type: "submit" }, "Next affected line"),
        ),
      );
    }

    return {
      title: "Import problems",
      body: [
        el("h2", {}, "Belt is invalid"),
        el("p", {}, `${position + 1} of ${count} affected locations`),
        el("h3", {}, label),
        el("ol", {}, ...location.problems.map(renderProblem)),
        el("section", { "aria-label": "Problem locations" }, ...navigation),
        actionForm(
          BELT_PROBLEM_LINE_ALL_ACTION,
          {},
          el("button", { type: "submit" }, "All problems"),
        ),
      ],
      announcement: `${label}, location ${position + 1} of ${count}.`,
    };
  }

  return {
    view,
    handle(values) {
      const requested = action(values);
      if (requested === BELT_PROBLEM_LINE_PREVIOUS_ACTION && position > 0) {
        position -= 1;
        showingAll = false;
      } else if (
        requested === BELT_PROBLEM_LINE_NEXT_ACTION &&
        position + 1 < locations.length
      ) {
        position += 1;
        showingAll = false;
      } else if (requested === BELT_PROBLEM_LINE_ALL_ACTION) {
        showingAll = true;
      }
      return view();
    },
    replaceDocument(nextResult) {
      result = nextResult;
      locations = locationsFor(result.problems);
      position = 0;
      showingAll = locations.length === 0;
      return view();
    },
  };
}
