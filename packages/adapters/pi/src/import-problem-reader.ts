import type { BeltProblem } from "../../../core/src/belt-reader.ts";
import type {
  ImportFailureReason,
  ImportResult,
} from "../../../core/src/import-preview.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiImportProblemReaderOutcome =
  | { type: "cancel" }
  | { type: "review"; preview: Extract<ImportResult, { status: "preview" }> };

export type PiImportProblemReader = {
  render(width: number): string[];
  handleInput(data: string): void;
  view(): ScreenView;
  replace(result: ImportResult): void;
};

const CANCEL_IMPORT_ACTION = "cancel-import";
const REVIEW_IMPORT_ACTION = "review-import";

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

function clean(value: string): string {
  return value
    .replace(
      /[\p{Cc}\p{Cf}\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
      " ",
    )
    .replace(/\s+/gu, " ")
    .trim();
}

function orderedProblems(problems: readonly BeltProblem[]): BeltProblem[] {
  return problems
    .map((problem, index) => ({ problem, index }))
    .sort((a, b) => a.problem.line - b.problem.line || a.index - b.index)
    .map(({ problem }) => problem);
}

function problemRow(problem: BeltProblem, index: number): ScreenRow {
  return {
    id: `problem:${index}`,
    text: `Line ${problem.line} · ${clean(problem.field)}`,
    detail: `Problem: ${clean(problem.message)} | Suggested fix: ${clean(problem.fix)}`,
    selected: false,
  };
}

function previewRows(
  preview: Extract<ImportResult, { status: "preview" }>,
): ScreenRow[] {
  return preview.rows.map((row, index) => ({
    id: `preview:${index}`,
    text:
      row.kind === "skill"
        ? `${clean(row.name)} (skill)`
        : `${clean(row.tool)} (tool)`,
    detail:
      row.kind === "skill"
        ? `${clean(row.provider)} | ${clean(row.repo)} | ${clean(row.path)} | ${clean(row.commit)}`
        : `${clean(row.server)} | ${clean(row.address ?? "Address not provided")} | ${clean(row.fingerprint)}`,
    selected: false,
  }));
}

function makeView(result: ImportResult): ScreenView {
  const cancelAction = {
    id: CANCEL_IMPORT_ACTION,
    label: "Cancel import",
    enabled: true,
    confirm: false,
  };
  if (result.status === "failed") {
    const detail = failureDetails[result.reason];
    return {
      title: "Import failed",
      query: "",
      notices: [
        detail,
        "No items were downloaded, saved, approved, or loaded.",
      ],
      rows: [],
      actions: [cancelAction],
    };
  }
  if (result.status === "invalid") {
    const problems = orderedProblems(result.problems);
    return {
      title: "Belt is invalid",
      query: "",
      notices: [
        problems.length === 0
          ? "The belt could not be validated."
          : `${problems.length} ${problems.length === 1 ? "problem" : "problems"} found. Select each problem to inspect its explanation and suggested fix.`,
        "No items were downloaded, saved, approved, or loaded.",
      ],
      rows: problems.map(problemRow),
      actions: [cancelAction],
    };
  }
  return {
    title: `Import review: ${clean(result.belt.name)}`,
    query: "",
    notices: [
      `Version ${clean(result.belt.version)}. ${result.description ? clean(result.description) : "No description provided."}`,
      "Nothing has been downloaded, saved, approved, or loaded.",
    ],
    rows: previewRows(result),
    actions: [
      {
        id: REVIEW_IMPORT_ACTION,
        label: "Continue to review",
        enabled: true,
        confirm: false,
      },
      cancelAction,
    ],
  };
}

/** Keyboard inspection of import errors, with replacement for a corrected preview. */
export function createPiImportProblemReader(
  initialResult: ImportResult,
  emit: (outcome: PiImportProblemReaderOutcome) => void,
): PiImportProblemReader {
  let currentResult = initialResult;
  const screen = createScreen(makeView(currentResult), (event: ScreenEvent) => {
    if (event.type === "close") {
      emit({ type: "cancel" });
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === CANCEL_IMPORT_ACTION) {
      emit({ type: "cancel" });
    } else if (
      event.actionId === REVIEW_IMPORT_ACTION &&
      currentResult.status === "preview"
    ) {
      emit({ type: "review", preview: currentResult });
    }
  });
  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    view: () => {
      const view = makeView(currentResult);
      return {
        ...view,
        notices: [...view.notices],
        rows: view.rows.map((row) => ({ ...row })),
        actions: view.actions.map((action) => ({ ...action })),
      };
    },
    replace(result) {
      currentResult = result;
      screen.update(makeView(result));
    },
  };
}
