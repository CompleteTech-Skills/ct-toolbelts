/** Read-only, hint-only comparison of tool rows in two local import previews. */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import type { ImportPreviewResult } from "./import-review-screen.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ToolRenameEntry = {
  readonly label: string;
  readonly result: ImportResult;
};

export type ToolRenameRow = Extract<ImportRow, { kind: "tool" }>;

export type PossibleToolCounterpart = {
  readonly hint: "shared-address-and-tool-name";
  readonly previous: ToolRenameRow;
  readonly current: ToolRenameRow;
};

export type ImportReviewToolRenamesComparison =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly previousLabel: string;
      readonly currentLabel: string;
      readonly previousBeltName: string;
      readonly currentBeltName: string;
      readonly candidates: readonly PossibleToolCounterpart[];
      readonly previousOnly: readonly ToolRenameRow[];
      readonly currentOnly: readonly ToolRenameRow[];
    }
  | {
      readonly status: "unavailable";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly previousLabel: string;
      readonly currentLabel: string;
      readonly message: string;
      readonly candidates: readonly [];
      readonly previousOnly: readonly [];
      readonly currentOnly: readonly [];
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function displayLabel(label: string, fallback: string): string {
  const cleaned = cleanText(label.trim());
  return cleaned.length > 0 ? cleaned : fallback;
}

function toolRows(preview: ImportPreviewResult): ToolRenameRow[] {
  return preview.rows.filter(
    (row): row is ToolRenameRow => row.kind === "tool",
  );
}

function comparisonUnavailable(
  previous: ToolRenameEntry,
  current: ToolRenameEntry,
  message: string,
): ImportReviewToolRenamesComparison {
  return {
    status: "unavailable",
    readOnly: true,
    requiresFullReview: true,
    previousLabel: displayLabel(previous.label, "Previous file"),
    currentLabel: displayLabel(current.label, "Replacement file"),
    message,
    candidates: [],
    previousOnly: [],
    currentOnly: [],
  };
}

/**
 * Find every possible counterpart using shared nonblank address and tool name
 * as comparison hints. A hint never establishes a rename or a user decision.
 */
export function compareImportReviewToolRenames(
  previous: ToolRenameEntry,
  current: ToolRenameEntry,
): ImportReviewToolRenamesComparison {
  if (
    previous.result.status !== "preview" &&
    current.result.status !== "preview"
  ) {
    return comparisonUnavailable(
      previous,
      current,
      "Neither file has a valid preview. Open and review both files again.",
    );
  }
  if (previous.result.status !== "preview") {
    return comparisonUnavailable(
      previous,
      current,
      "The previous file has no valid preview. Open and review both files again.",
    );
  }
  if (current.result.status !== "preview") {
    return comparisonUnavailable(
      previous,
      current,
      "The replacement file has no valid preview. Open and review the replacement file again.",
    );
  }

  const previousRows = toolRows(previous.result);
  const currentRows = toolRows(current.result);
  const previousMatched = new Set<number>();
  const currentMatched = new Set<number>();
  const candidates: PossibleToolCounterpart[] = [];

  previousRows.forEach((oldRow, previousIndex) => {
    if (oldRow.address === null || oldRow.address.trim().length === 0) return;
    currentRows.forEach((newRow, currentIndex) => {
      if (
        newRow.address === null ||
        newRow.address.trim().length === 0 ||
        oldRow.address !== newRow.address ||
        oldRow.tool !== newRow.tool
      ) {
        return;
      }
      candidates.push({
        hint: "shared-address-and-tool-name",
        previous: oldRow,
        current: newRow,
      });
      previousMatched.add(previousIndex);
      currentMatched.add(currentIndex);
    });
  });

  return {
    status: "compared",
    readOnly: true,
    requiresFullReview: true,
    previousLabel: displayLabel(previous.label, "Previous file"),
    currentLabel: displayLabel(current.label, "Replacement file"),
    previousBeltName: previous.result.belt.name,
    currentBeltName: current.result.belt.name,
    candidates,
    previousOnly: previousRows.filter(
      (_, index) => !previousMatched.has(index),
    ),
    currentOnly: currentRows.filter((_, index) => !currentMatched.has(index)),
  };
}

function addressText(address: string | null): string {
  return address === null || address.trim().length === 0
    ? "Address not provided"
    : cleanText(address);
}

function toolDetails(row: ToolRenameRow): ViewNode {
  return el(
    "dl",
    {},
    el("dt", {}, "Server label"),
    el("dd", {}, cleanText(row.server)),
    el("dt", {}, "Complete address"),
    el("dd", {}, addressText(row.address)),
    el("dt", {}, "Tool name"),
    el("dd", {}, cleanText(row.tool)),
    el("dt", {}, "Fingerprint"),
    el("dd", {}, el("code", {}, cleanText(row.fingerprint))),
  );
}

function detailsTable(
  heading: string,
  rows: readonly {
    readonly previous: ToolRenameRow | null;
    readonly current: ToolRenameRow | null;
    readonly label: string;
  }[],
  previousLabel: string,
  currentLabel: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, heading),
    rows.length === 0
      ? el("p", {}, "None.")
      : el(
          "table",
          {},
          el(
            "thead",
            {},
            el(
              "tr",
              {},
              el("th", {}, "Comparison"),
              el("th", {}, previousLabel),
              el("th", {}, currentLabel),
            ),
          ),
          {
            tag: "tbody",
            attrs: {},
            children: rows.map((row) =>
              el(
                "tr",
                {},
                el("th", {}, row.label),
                el(
                  "td",
                  {},
                  row.previous === null
                    ? "No counterpart"
                    : toolDetails(row.previous),
                ),
                el(
                  "td",
                  {},
                  row.current === null
                    ? "No counterpart"
                    : toolDetails(row.current),
                ),
              ),
            ),
          },
        ),
  );
}

/** Render a plain text comparison. It intentionally offers no selection action. */
export function importReviewToolRenamesView(
  comparison: ImportReviewToolRenamesComparison,
): PickerView {
  const body: ViewNode[] = [
    el("h2", {}, "Compare tool server labels"),
    el(
      "p",
      {},
      `Previous: ${comparison.previousLabel}. Replacement: ${comparison.currentLabel}.`,
    ),
    el(
      "p",
      {},
      "Shared addresses and tool names are comparison hints only. No rename is verified and no prior choice carries forward.",
    ),
  ];

  if (comparison.status === "unavailable") {
    body.push(el("p", { class: "error" }, comparison.message));
  } else {
    body.push(
      el(
        "p",
        {},
        `Belt: ${cleanText(comparison.previousBeltName)} → ${cleanText(comparison.currentBeltName)}.`,
      ),
      detailsTable(
        "Possible counterparts",
        comparison.candidates.map((candidate) => ({
          ...candidate,
          label: "Possible counterpart",
        })),
        comparison.previousLabel,
        comparison.currentLabel,
      ),
      detailsTable(
        "Previous tools without a candidate",
        comparison.previousOnly.map((row) => ({
          previous: row,
          current: null,
          label: "Previous only",
        })),
        comparison.previousLabel,
        comparison.currentLabel,
      ),
      detailsTable(
        "Replacement tools without a candidate",
        comparison.currentOnly.map((row) => ({
          previous: null,
          current: row,
          label: "Replacement only",
        })),
        comparison.previousLabel,
        comparison.currentLabel,
      ),
    );
  }
  body.push(
    el(
      "p",
      {},
      "Full review is still required before continuing with the replacement preview.",
    ),
  );
  return {
    title: "Tool label comparison",
    body,
    announcement:
      "Tool label comparison is informational; full review is required.",
  };
}
