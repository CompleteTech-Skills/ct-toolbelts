/** Stacked, narrow-width import review view with selectable read-only identifier inputs. */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import { importDiscoveryReview } from "./import-discovery-review.ts";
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
  type ViewNode,
} from "./picker-view.ts";

export {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
};

export const DEFAULT_IDENTITY_INPUT_SIZE = 28;

export type ImportReviewWrappedOptions = ImportReviewScreenOptions & {
  /** Compact character width hint for read-only identifier text inputs (12 to 64). */
  inputSize?: number;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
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

function resolveInputSize(options?: ImportReviewWrappedOptions): string {
  const raw = options?.inputSize;
  if (raw === undefined || !Number.isFinite(raw)) {
    return String(DEFAULT_IDENTITY_INPUT_SIZE);
  }
  const clamped = Math.min(64, Math.max(12, Math.trunc(raw)));
  return String(clamped);
}

function noticeNode(notice: string | null | undefined): ViewNode | null {
  if (typeof notice !== "string") return null;
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? el("p", {}, cleaned) : null;
}

function readonlyIdentityField(
  id: string,
  label: string,
  value: string,
  size: string,
  useAutoDir: boolean,
): readonly ViewNode[] {
  const attrs: Record<string, string | true> = {
    id,
    type: "text",
    value: cleanText(value),
    readonly: true,
    size,
    spellcheck: "false",
    autocomplete: "off",
  };
  if (useAutoDir) {
    attrs.dir = "auto";
  }
  return [
    el("dt", {}, el("label", { for: id }, label)),
    el("dd", {}, el("input", attrs)),
  ];
}

function renderStackedRow(
  row: ImportRow,
  index: number,
  inputSize: string,
): ViewNode {
  const position = index + 1;
  const idPrefix = `import-review-item-${position}`;

  if (row.kind === "skill") {
    const name = cleanText(row.name);
    const provider = cleanText(row.provider);
    const repo = cleanText(row.repo);
    return el(
      "li",
      {},
      el(
        "section",
        { "aria-label": `Skill ${position}: ${name}` },
        el("h4", {}, `Skill ${position}: ${name}`),
        el(
          "dl",
          {},
          el("dt", {}, "Kind"),
          el("dd", {}, "skill"),
          el("dt", {}, "Provider"),
          el("dd", {}, provider),
          el("dt", {}, "Repository"),
          el("dd", {}, repo),
          ...readonlyIdentityField(
            `${idPrefix}-path`,
            "Folder path",
            row.path,
            inputSize,
            true,
          ),
          ...readonlyIdentityField(
            `${idPrefix}-commit`,
            "Commit",
            row.commit,
            inputSize,
            false,
          ),
        ),
      ),
    );
  }

  const tool = cleanText(row.tool);
  const server = cleanText(row.server);
  const hasAddress = row.address !== null && row.address.trim().length > 0;
  const addressNodes: readonly ViewNode[] = hasAddress
    ? readonlyIdentityField(
        `${idPrefix}-address`,
        "Address",
        row.address!,
        inputSize,
        true,
      )
    : [el("dt", {}, "Address"), el("dd", {}, "Address not provided")];

  return el(
    "li",
    {},
    el(
      "section",
      { "aria-label": `Tool ${position}: ${tool}` },
      el("h4", {}, `Tool ${position}: ${tool}`),
      el(
        "dl",
        {},
        el("dt", {}, "Kind"),
        el("dd", {}, "tool"),
        el("dt", {}, "Server"),
        el("dd", {}, server),
        ...addressNodes,
        ...readonlyIdentityField(
          `${idPrefix}-fingerprint`,
          "Fingerprint",
          row.fingerprint,
          inputSize,
          false,
        ),
      ),
    ),
  );
}

function cancelForm(): ViewNode {
  return actionForm(
    IMPORT_REVIEW_CANCEL_ACTION,
    {},
    el("button", { type: "submit" }, "Cancel import"),
  );
}

/**
 * Build a stacked PickerView for an ImportResult using compact, labelled
 * read-only text inputs outside action forms for long identifiers.
 */
export function importReviewWrappedIdentitiesView(
  result: ImportResult,
  options?: ImportReviewWrappedOptions,
): PickerView {
  if (result.status !== "preview") {
    return importReviewView(result, options);
  }

  const body: ViewNode[] = [];
  const notice = noticeNode(options?.notice);
  if (notice !== null) {
    body.push(notice);
  }

  const name = cleanText(result.belt.name);
  const version = cleanText(result.belt.version);
  const description =
    result.description !== null && result.description.trim().length > 0
      ? cleanText(result.description)
      : "No description provided.";
  const previewId = resolvePreviewId(result, options);
  const inputSize = resolveInputSize(options);
  const rowCount = result.rows.length;

  body.push(
    el("h2", {}, name),
    el(
      "dl",
      {},
      el("dt", {}, "Version"),
      el("dd", {}, version),
      el("dt", {}, "Description"),
      el("dd", {}, description),
    ),
    el(
      "p",
      {},
      "Nothing has been downloaded, saved, approved, or loaded. Continuing opens review for this preview only.",
    ),
  );

  if (rowCount === 0) {
    body.push(el("p", {}, "No items listed in this belt."));
  } else {
    body.push(
      el("h3", {}, `Preview items (${rowCount})`),
      el(
        "ol",
        {},
        ...result.rows.map((row, index) =>
          renderStackedRow(row, index, inputSize),
        ),
      ),
    );
  }

  body.push(importDiscoveryReview(result));

  body.push(
    actionForm(
      IMPORT_REVIEW_CONTINUE_ACTION,
      { previewId },
      el("button", { type: "submit" }, "Continue to review"),
    ),
    cancelForm(),
  );

  return {
    title: "Import review",
    body,
    announcement: `Preview ready for ${name} ${version}: ${rowCount} ${rowCount === 1 ? "item" : "items"}.`,
  };
}

/**
 * Validate a continue or cancel submission using the existing import review
 * reader while returning the stacked view on refreshed or cancelled responses.
 */
export function readImportReviewWrappedAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewWrappedOptions,
): ImportReviewActionResult {
  const actionResult = readImportReviewAction(values, result, options);
  if (actionResult.status === "continue") {
    return actionResult;
  }
  return {
    ...actionResult,
    view: importReviewWrappedIdentitiesView(result, {
      ...options,
      notice: actionResult.message,
    }),
  };
}
