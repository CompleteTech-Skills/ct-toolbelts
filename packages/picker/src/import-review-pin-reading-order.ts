/** Keyboard-accessible navigation between contiguous origin/pin runs in an import preview. */

import { createHash } from "node:crypto";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_REVIEW_PIN_RUN_JUMP_ACTION = "import-review-pin-run-jump";
export const IMPORT_REVIEW_PIN_RUN_OVERVIEW_ACTION =
  "import-review-pin-run-overview";

export type ImportPinRun = {
  /** Deterministic identifier tied to this run's position, origin, and pin. */
  readonly id: string;
  /** One-based index of this run among all contiguous runs in file order. */
  readonly runNumber: number;
  /** One-based inclusive start row position in the original ImportRow array. */
  readonly startRow: number;
  /** One-based inclusive end row position in the original ImportRow array. */
  readonly endRow: number;
  /** Number of preview rows contained in this run. */
  readonly rowCount: number;
  readonly kind: ImportRow["kind"];
  /** Repository for skills or server name for tools. */
  readonly origin: string;
  /** Commit ID for skills, address for tools, or null for addressless servers. */
  readonly pin: string | null;
  /** Human-readable origin and pin summary. */
  readonly label: string;
};

export type ImportSkippedRange = {
  readonly startRow: number;
  readonly endRow: number;
  readonly rowCount: number;
};

export type ImportReviewPinReadingOrderOptions = ImportReviewScreenOptions & {
  /** Currently selected run ID from this preview, if any. */
  selectedRunId?: string | null;
  /** Run ID from which the user just jumped, used to announce the skipped range. */
  fromRunId?: string | null;
};

export type ImportReviewPinReadingOrderActionResult =
  | ImportReviewActionResult
  | {
      readonly status: "selected";
      readonly previewId: string;
      readonly run: ImportPinRun;
      readonly runs: readonly ImportPinRun[];
      readonly skippedRange: ImportSkippedRange | null;
      readonly view: PickerView;
    }
  | {
      readonly status: "overview";
      readonly previewId: string;
      readonly runs: readonly ImportPinRun[];
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-run";
      readonly message: string;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function resolvePreviewId(
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): string {
  if (options?.previewId !== undefined && options.previewId.trim().length > 0) {
    return options.previewId;
  }
  return importPreviewBinding(preview);
}

function normalizeAddress(address: string | null): string | null {
  if (address === null || address.trim().length === 0) {
    return null;
  }
  return address;
}

function runKey(row: ImportRow): string {
  if (row.kind === "skill") {
    return JSON.stringify(["skill", row.repo, row.commit]);
  }
  return JSON.stringify(["tool", row.server, normalizeAddress(row.address)]);
}

function formatRunLabel(
  kind: ImportRow["kind"],
  origin: string,
  pin: string | null,
): string {
  if (kind === "skill") {
    return `skill repository ${cleanText(origin)} at commit ${cleanText(pin ?? "")}`;
  }
  if (pin === null) {
    return `tool server ${cleanText(origin)} (address not provided)`;
  }
  return `tool server ${cleanText(origin)} at ${cleanText(pin)}`;
}

function makeRunId(
  runNumber: number,
  startRow: number,
  endRow: number,
  kind: ImportRow["kind"],
  origin: string,
  pin: string | null,
): string {
  return createHash("sha256")
    .update(String(runNumber))
    .update("\0")
    .update(String(startRow))
    .update("\0")
    .update(String(endRow))
    .update("\0")
    .update(kind)
    .update("\0")
    .update(origin)
    .update("\0")
    .update(pin === null ? "0" : "1")
    .update("\0")
    .update(pin ?? "")
    .digest("hex");
}

function formatRowRange(startRow: number, endRow: number): string {
  return startRow === endRow ? `row ${startRow}` : `rows ${startRow}-${endRow}`;
}

function computeSkippedRange(
  runs: readonly ImportPinRun[],
  target: ImportPinRun,
  from: ImportPinRun | null,
): ImportSkippedRange | null {
  if (from === null) {
    if (target.startRow <= 1) return null;
    const startRow = 1;
    const endRow = target.startRow - 1;
    return Object.freeze({
      startRow,
      endRow,
      rowCount: endRow - startRow + 1,
    });
  }

  const fromIndex = runs.findIndex((run) => run.id === from.id);
  const targetIndex = runs.findIndex((run) => run.id === target.id);
  if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) {
    return null;
  }

  const startRow = targetIndex > fromIndex ? from.startRow : target.endRow + 1;
  const endRow = targetIndex > fromIndex ? target.startRow - 1 : from.endRow;
  if (startRow > endRow) return null;
  return Object.freeze({
    startRow,
    endRow,
    rowCount: endRow - startRow + 1,
  });
}

function formatRunAnnouncement(
  runs: readonly ImportPinRun[],
  target: ImportPinRun,
  totalRows: number,
  from: ImportPinRun | null,
  skipped: ImportSkippedRange | null,
): string {
  const position =
    target.runNumber === 1
      ? `first run (run 1 of ${runs.length})`
      : target.runNumber === runs.length
        ? `last run (run ${target.runNumber} of ${runs.length})`
        : `run ${target.runNumber} of ${runs.length}`;
  const destination = `${position}, ${formatRowRange(target.startRow, target.endRow)} of ${totalRows}: ${target.label}.`;

  if (skipped !== null) {
    const noun = skipped.rowCount === 1 ? "row" : "rows";
    return `Skipped ${formatRowRange(skipped.startRow, skipped.endRow)} (${skipped.rowCount} ${noun}). Now at ${destination}`;
  }
  if (from !== null && from.id === target.id) {
    return `Already at ${destination}`;
  }
  return `At ${destination}`;
}

/**
 * Group consecutive previewImport rows in file order that share the same
 * repository commit (for skills) or server reference (for tools).
 */
export function buildImportPinRuns(
  rows: readonly ImportRow[],
): readonly ImportPinRun[] {
  const runs: ImportPinRun[] = [];
  let currentKey: string | null = null;
  let startRow = 0;
  let kind: ImportRow["kind"] = "skill";
  let origin = "";
  let pin: string | null = null;

  const flush = (endRow: number): void => {
    const runNumber = runs.length + 1;
    const rowCount = endRow - startRow + 1;
    runs.push(
      Object.freeze({
        id: makeRunId(runNumber, startRow, endRow, kind, origin, pin),
        runNumber,
        startRow,
        endRow,
        rowCount,
        kind,
        origin,
        pin,
        label: formatRunLabel(kind, origin, pin),
      }),
    );
  };

  for (const [index, row] of rows.entries()) {
    const key = runKey(row);
    const rowPosition = index + 1;
    if (key === currentKey) continue;

    if (currentKey !== null) {
      flush(rowPosition - 1);
    }

    currentKey = key;
    startRow = rowPosition;
    if (row.kind === "skill") {
      kind = "skill";
      origin = row.repo;
      pin = row.commit;
    } else {
      kind = "tool";
      origin = row.server;
      pin = normalizeAddress(row.address);
    }
  }

  if (currentKey !== null) {
    flush(rows.length);
  }

  return Object.freeze(runs);
}

function renderRunMeta(run: ImportPinRun): ViewNode[] {
  if (run.kind === "skill") {
    return [
      "Skill repository ",
      el("code", {}, cleanText(run.origin)),
      ", commit ",
      el("code", {}, cleanText(run.pin ?? "")),
    ];
  }
  if (run.pin === null) {
    return [
      "Tool server ",
      el("code", {}, cleanText(run.origin)),
      " (address not provided)",
    ];
  }
  return [
    "Tool server ",
    el("code", {}, cleanText(run.origin)),
    ", address ",
    el("code", {}, cleanText(run.pin)),
  ];
}

function renderSelectedRun(
  runs: readonly ImportPinRun[],
  selectedIndex: number,
  totalRows: number,
  previewId: string,
): ViewElement {
  const current = runs[selectedIndex];
  const controls: ViewNode[] = [];

  if (selectedIndex > 0) {
    const previous = runs[selectedIndex - 1];
    controls.push(
      actionForm(
        IMPORT_REVIEW_PIN_RUN_JUMP_ACTION,
        { previewId, runId: previous.id, fromRunId: current.id },
        el(
          "button",
          { type: "submit", id: "pin-run-previous" },
          `Previous run: ${formatRowRange(previous.startRow, previous.endRow)}`,
        ),
      ),
    );
  }

  if (selectedIndex < runs.length - 1) {
    const next = runs[selectedIndex + 1];
    controls.push(
      actionForm(
        IMPORT_REVIEW_PIN_RUN_JUMP_ACTION,
        { previewId, runId: next.id, fromRunId: current.id },
        el(
          "button",
          { type: "submit", id: "pin-run-next" },
          `Next run: ${formatRowRange(next.startRow, next.endRow)}`,
        ),
      ),
    );
  }

  controls.push(
    actionForm(
      IMPORT_REVIEW_PIN_RUN_OVERVIEW_ACTION,
      { previewId },
      el(
        "button",
        { type: "submit", id: "pin-run-overview" },
        "Return to reading order overview",
      ),
    ),
  );

  return el(
    "div",
    { "aria-label": "Selected origin and pin run" },
    el(
      "h4",
      { id: "selected-pin-run", tabindex: "-1" },
      `Run ${current.runNumber} of ${runs.length}: ${formatRowRange(current.startRow, current.endRow)} of ${totalRows}`,
    ),
    el(
      "dl",
      {},
      el("dt", {}, current.kind === "skill" ? "Repository" : "Server"),
      el("dd", {}, el("code", {}, cleanText(current.origin))),
      el("dt", {}, current.kind === "skill" ? "Commit" : "Address"),
      el(
        "dd",
        {},
        current.pin === null
          ? "Address not provided"
          : el("code", {}, cleanText(current.pin)),
      ),
      el("dt", {}, "Rows"),
      el(
        "dd",
        {},
        `${formatRowRange(current.startRow, current.endRow)} (${current.rowCount} ${current.rowCount === 1 ? "row" : "rows"})`,
      ),
    ),
    ...controls,
  );
}

function renderRunListItem(
  run: ImportPinRun,
  totalRuns: number,
  previewId: string,
  selectedId: string | null,
): ViewNode {
  const isSelected = selectedId === run.id;
  const rangeText = formatRowRange(run.startRow, run.endRow);
  const buttonAttrs: Record<string, string | true> = {
    type: "submit",
    id: `pin-run-jump-${run.runNumber}`,
  };
  if (isSelected) {
    buttonAttrs["aria-current"] = "true";
  }

  const hidden: Record<string, string> = { previewId, runId: run.id };
  if (selectedId !== null && selectedId !== run.id) {
    hidden.fromRunId = selectedId;
  }

  const rowNoun = run.rowCount === 1 ? "row" : "rows";
  return el(
    "li",
    {},
    el(
      "span",
      {},
      `Run ${run.runNumber} of ${totalRuns} (${rangeText}, ${run.rowCount} ${rowNoun}): `,
      ...renderRunMeta(run),
      " ",
    ),
    actionForm(
      IMPORT_REVIEW_PIN_RUN_JUMP_ACTION,
      hidden,
      el(
        "button",
        buttonAttrs,
        isSelected
          ? `Viewing run ${run.runNumber} (${rangeText})`
          : `Go to run ${run.runNumber} (${rangeText})`,
      ),
    ),
  );
}

function renderReadingOrderSection(
  runs: readonly ImportPinRun[],
  totalRows: number,
  previewId: string,
  selectedIndex: number,
): ViewElement {
  const selected = selectedIndex >= 0 ? runs[selectedIndex] : null;
  const children: ViewNode[] = [
    el("h3", { id: "pin-reading-order" }, "Origin and pin reading order"),
    el(
      "p",
      {},
      runs.length === 1
        ? `All ${totalRows} ${totalRows === 1 ? "row shares" : "rows share"} a single origin and pin (1 run). Every item remains listed below for individual inspection.`
        : `Jump between ${runs.length} contiguous runs of identical repository commits or server references in file order. Every skill and tool remains listed below for individual inspection.`,
    ),
  ];

  if (selected !== null) {
    children.push(renderSelectedRun(runs, selectedIndex, totalRows, previewId));
  }

  children.push(
    el(
      "ol",
      {},
      ...runs.map((run) =>
        renderRunListItem(run, runs.length, previewId, selected?.id ?? null),
      ),
    ),
  );

  return el("section", { "aria-labelledby": "pin-reading-order" }, ...children);
}

function isPreviewItemsHeading(node: ViewNode): boolean {
  if (typeof node === "string") return false;
  if (node.tag !== "h3") return false;
  const first = node.children[0];
  return typeof first === "string" && first.startsWith("Preview items (");
}

function isFormNode(node: ViewNode): boolean {
  return typeof node !== "string" && node.tag === "form";
}

/**
 * Render an ImportResult with keyboard-accessible navigation between
 * consecutive changes of repository commit or server reference. The full
 * preview item table and preview-bound continue/cancel actions stay intact.
 */
export function importReviewPinReadingOrderView(
  result: ImportResult,
  options?: ImportReviewPinReadingOrderOptions,
): PickerView {
  const baseView = importReviewView(result, options);
  if (result.status !== "preview") {
    return baseView;
  }

  const runs = buildImportPinRuns(result.rows);
  if (runs.length === 0) {
    return baseView;
  }

  const selectedIndex =
    typeof options?.selectedRunId === "string" &&
    options.selectedRunId.trim().length > 0
      ? runs.findIndex((run) => run.id === options.selectedRunId)
      : -1;
  const selected = selectedIndex >= 0 ? runs[selectedIndex] : null;
  const fromRun =
    typeof options?.fromRunId === "string" &&
    options.fromRunId.trim().length > 0
      ? (runs.find((run) => run.id === options.fromRunId) ?? null)
      : null;

  const previewId = resolvePreviewId(result, options);
  const section = renderReadingOrderSection(
    runs,
    result.rows.length,
    previewId,
    selectedIndex,
  );

  const body = [...baseView.body];
  let insertAt = body.findIndex(isPreviewItemsHeading);
  if (insertAt < 0) {
    insertAt = body.findIndex(isFormNode);
  }
  if (insertAt < 0) {
    insertAt = body.length;
  }
  body.splice(insertAt, 0, section);

  const announcement =
    selected !== null
      ? formatRunAnnouncement(
          runs,
          selected,
          result.rows.length,
          fromRun,
          computeSkippedRange(runs, selected, fromRun),
        )
      : baseView.announcement;

  return {
    title: baseView.title,
    body,
    announcement,
  };
}

/**
 * Handle local run-navigation actions while delegating continue and cancel
 * decisions to readImportReviewAction so importPreviewBinding checks stay intact.
 */
export function readImportReviewPinReadingOrderAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewPinReadingOrderOptions,
): ImportReviewPinReadingOrderActionResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const delegated = readImportReviewAction(values, result, options);
    if (delegated.status === "refreshed") {
      return {
        ...delegated,
        view: importReviewPinReadingOrderView(result, {
          ...options,
          selectedRunId: null,
          fromRunId: null,
          notice: delegated.message,
        }),
      };
    }
    return delegated;
  }

  const action = nonblankSingleValue(values, "action");
  if (
    action === IMPORT_REVIEW_CONTINUE_ACTION ||
    action === IMPORT_REVIEW_CANCEL_ACTION
  ) {
    const delegated = readImportReviewAction(values, result, options);
    if (delegated.status === "continue") {
      return delegated;
    }
    return {
      ...delegated,
      view: importReviewPinReadingOrderView(result, {
        ...options,
        selectedRunId: null,
        fromRunId: null,
        notice: delegated.message,
      }),
    };
  }

  if (
    action !== IMPORT_REVIEW_PIN_RUN_JUMP_ACTION &&
    action !== IMPORT_REVIEW_PIN_RUN_OVERVIEW_ACTION
  ) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importReviewPinReadingOrderView(result, {
        ...options,
        selectedRunId: null,
        fromRunId: null,
        notice: message,
      }),
    };
  }

  if (result.status !== "preview") {
    const message = "Only a valid import preview can navigate origin runs.";
    return {
      status: "refreshed",
      reason: "not-previewable",
      message,
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  const expectedId = resolvePreviewId(result, options);
  const submittedId = nonblankSingleValue(values, "previewId");
  if (submittedId === null || submittedId !== expectedId) {
    const message =
      "This action does not match the current preview. Review the list again before continuing.";
    return {
      status: "refreshed",
      reason: "invalid-preview-binding",
      message,
      view: importReviewPinReadingOrderView(result, {
        ...options,
        selectedRunId: null,
        fromRunId: null,
        notice: message,
      }),
    };
  }

  const runs = buildImportPinRuns(result.rows);
  if (action === IMPORT_REVIEW_PIN_RUN_OVERVIEW_ACTION) {
    const notice = "Returned to origin and pin reading order overview.";
    return {
      status: "overview",
      previewId: expectedId,
      runs,
      view: importReviewPinReadingOrderView(result, {
        ...options,
        selectedRunId: null,
        fromRunId: null,
        notice,
      }),
    };
  }

  const requestedId = nonblankSingleValue(values, "runId");
  const run =
    requestedId !== null
      ? (runs.find((candidate) => candidate.id === requestedId) ?? null)
      : null;

  if (run === null) {
    const message =
      "The selected origin run is not in the current preview. Choose a run from the updated list.";
    return {
      status: "refreshed",
      reason: "invalid-run",
      message,
      view: importReviewPinReadingOrderView(result, {
        ...options,
        selectedRunId: null,
        fromRunId: null,
        notice: message,
      }),
    };
  }

  let fromRun: ImportPinRun | null = null;
  if (Object.hasOwn(values, "fromRunId")) {
    const requestedFromId = nonblankSingleValue(values, "fromRunId");
    fromRun =
      requestedFromId !== null
        ? (runs.find((candidate) => candidate.id === requestedFromId) ?? null)
        : null;
    if (fromRun === null) {
      const message =
        "The starting origin run is not in the current preview. Choose a run from the updated list.";
      return {
        status: "refreshed",
        reason: "invalid-run",
        message,
        view: importReviewPinReadingOrderView(result, {
          ...options,
          selectedRunId: null,
          fromRunId: null,
          notice: message,
        }),
      };
    }
  }

  const skippedRange = computeSkippedRange(runs, run, fromRun);
  return {
    status: "selected",
    previewId: expectedId,
    run,
    runs,
    skippedRange,
    view: importReviewPinReadingOrderView(result, {
      ...options,
      selectedRunId: run.id,
      fromRunId: fromRun?.id ?? null,
    }),
  };
}

export { importPreviewBinding };
