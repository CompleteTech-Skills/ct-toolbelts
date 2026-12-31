/** Read-only search and match-stepping helper over an ImportPreviewResult. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  importPreviewBinding,
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_REVIEW_LOCATE_ACTION = "import-review-locate";
export const IMPORT_REVIEW_LOCATE_PREV_ACTION = "import-review-locate-prev";
export const IMPORT_REVIEW_LOCATE_NEXT_ACTION = "import-review-locate-next";
export const IMPORT_REVIEW_LOCATE_CLEAR_ACTION = "import-review-locate-clear";

export type ImportReviewItemMatchField = "name" | "path" | "server";

export type ImportReviewItemMatch = {
  /** Zero-based position in the original preview.rows array. */
  readonly rowIndex: number;
  /** One-based display position in the original preview.rows array. */
  readonly rowPosition: number;
  readonly row: ImportRow;
  readonly matchedFields: readonly ImportReviewItemMatchField[];
};

export type ImportReviewItemLocatorState = {
  readonly previewId: string;
  readonly query: string;
  readonly matches: readonly ImportReviewItemMatch[];
  /** Zero-based index into matches when at least one match exists. */
  readonly activeMatchIndex: number | null;
  readonly totalRows: number;
  /** True only when a nonblank search query produced a filtered subset. */
  readonly isFiltered: boolean;
  /** Locator navigation never approves items or grants continuation. */
  readonly approval: "none";
};

export type ImportReviewItemLocatorActionResult =
  | {
      readonly status: "updated";
      readonly reset: boolean;
      readonly state: ImportReviewItemLocatorState;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly reset: boolean;
      readonly state: ImportReviewItemLocatorState;
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-action" | "stale-preview-binding";
      readonly reset: boolean;
      readonly message: string;
      readonly state: ImportReviewItemLocatorState;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const INVALID_STRING_VALUE = Symbol("invalid string form value");

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

function singleStringValue(
  values: ActionValues,
  key: string,
): string | null | typeof INVALID_STRING_VALUE {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return INVALID_STRING_VALUE;
  const value = entry[0];
  if (typeof value !== "string") return INVALID_STRING_VALUE;
  return value;
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  const value = singleStringValue(values, key);
  if (
    value === null ||
    value === INVALID_STRING_VALUE ||
    value.trim().length === 0
  ) {
    return null;
  }
  return value;
}

function matchFieldsForRow(
  row: ImportRow,
  needle: string,
): readonly ImportReviewItemMatchField[] {
  const fields: ImportReviewItemMatchField[] = [];
  if (row.kind === "skill") {
    if (row.name.toLowerCase().includes(needle)) fields.push("name");
    if (row.path.toLowerCase().includes(needle)) fields.push("path");
  } else {
    if (row.tool.toLowerCase().includes(needle)) fields.push("name");
    if (row.server.toLowerCase().includes(needle)) fields.push("server");
  }
  return Object.freeze(fields);
}

/** Return an unfiltered locator state bound to the given preview. */
export function resetImportReviewItemLocator(
  preview: ImportPreviewResult,
): ImportReviewItemLocatorState {
  return Object.freeze({
    previewId: importPreviewBinding(preview),
    query: "",
    matches: Object.freeze([]),
    activeMatchIndex: null,
    totalRows: preview.rows.length,
    isFiltered: false,
    approval: "none",
  });
}

/** Check preview binding and reset navigation if the preview changed. */
export function syncImportReviewItemLocator(
  state: ImportReviewItemLocatorState,
  preview: ImportPreviewResult,
): { readonly state: ImportReviewItemLocatorState; readonly reset: boolean } {
  const currentBinding = importPreviewBinding(preview);
  if (state.previewId !== currentBinding) {
    return { state: resetImportReviewItemLocator(preview), reset: true };
  }
  return { state, reset: false };
}

/** Search names, skill paths, and tool server names while keeping original row positions. */
export function locateImportReviewItems(
  preview: ImportPreviewResult,
  query: string,
): ImportReviewItemLocatorState {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return resetImportReviewItemLocator(preview);
  }

  const needle = trimmed.toLowerCase();
  const matches: ImportReviewItemMatch[] = [];

  for (const [rowIndex, row] of preview.rows.entries()) {
    const matchedFields = matchFieldsForRow(row, needle);
    if (matchedFields.length === 0) continue;
    matches.push(
      Object.freeze({
        rowIndex,
        rowPosition: rowIndex + 1,
        row,
        matchedFields,
      }),
    );
  }

  return Object.freeze({
    previewId: importPreviewBinding(preview),
    query: trimmed,
    matches: Object.freeze(matches),
    activeMatchIndex: matches.length > 0 ? 0 : null,
    totalRows: preview.rows.length,
    isFiltered: true,
    approval: "none",
  });
}

/** Move the active match pointer backward or forward, resetting if the preview binding changed. */
export function stepImportReviewItemLocator(
  state: ImportReviewItemLocatorState,
  preview: ImportPreviewResult,
  direction: "prev" | "next",
): { readonly state: ImportReviewItemLocatorState; readonly reset: boolean } {
  const synced = syncImportReviewItemLocator(state, preview);
  if (synced.reset) return synced;
  if (
    !synced.state.isFiltered ||
    synced.state.matches.length === 0 ||
    synced.state.activeMatchIndex === null
  ) {
    return synced;
  }

  const lastIndex = synced.state.matches.length - 1;
  const nextIndex =
    direction === "next"
      ? Math.min(lastIndex, synced.state.activeMatchIndex + 1)
      : Math.max(0, synced.state.activeMatchIndex - 1);

  if (nextIndex === synced.state.activeMatchIndex) {
    return synced;
  }

  return {
    reset: false,
    state: Object.freeze({
      ...synced.state,
      activeMatchIndex: nextIndex,
    }),
  };
}

function renderMatchedRow(
  match: ImportReviewItemMatch,
  isActive: boolean,
): ViewNode {
  const { row, rowPosition, matchedFields } = match;
  const rowAttrs: Readonly<Record<string, string | true>> = isActive
    ? { "data-active-match": "true" }
    : {};
  const statusLabel = isActive
    ? `${rowPosition} (current match)`
    : String(rowPosition);
  const matchedLabel = matchedFields.join(", ");

  if (row.kind === "skill") {
    return el(
      "tr",
      rowAttrs,
      el("td", {}, statusLabel),
      el("td", {}, "skill"),
      el("td", {}, cleanText(row.name)),
      el("td", {}, matchedLabel),
      el(
        "td",
        {},
        el(
          "dl",
          {},
          el("dt", {}, "Provider"),
          el("dd", {}, cleanText(row.provider)),
          el("dt", {}, "Repository"),
          el("dd", {}, cleanText(row.repo)),
          el("dt", {}, "Path"),
          el("dd", {}, cleanText(row.path)),
          el("dt", {}, "Commit"),
          el("dd", {}, el("code", {}, cleanText(row.commit))),
        ),
      ),
    );
  }

  return el(
    "tr",
    rowAttrs,
    el("td", {}, statusLabel),
    el("td", {}, "tool"),
    el("td", {}, cleanText(row.tool)),
    el("td", {}, matchedLabel),
    el(
      "td",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Server"),
        el("dd", {}, cleanText(row.server)),
        el("dt", {}, "Address"),
        el("dd", {}, formatAddress(row.address)),
        el("dt", {}, "Fingerprint"),
        el("dd", {}, el("code", {}, cleanText(row.fingerprint))),
      ),
    ),
  );
}

function noticeNode(notice: string | null | undefined): ViewNode | null {
  if (typeof notice !== "string") return null;
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? el("p", {}, cleaned) : null;
}

/**
 * Render either the complete importReviewView (when unfiltered or after binding reset)
 * or a clearly labeled filtered subset without continuation controls.
 */
export function importReviewItemLocatorView(
  preview: ImportPreviewResult,
  state: ImportReviewItemLocatorState,
  options?: ImportReviewScreenOptions,
): PickerView {
  const synced = syncImportReviewItemLocator(state, preview);
  if (synced.reset) {
    const resetNotice =
      "Preview changed; search navigation was reset. Review the complete list again.";
    const combinedNotice =
      options?.notice && options.notice.trim().length > 0
        ? `${cleanText(options.notice.trim())} ${resetNotice}`
        : resetNotice;
    return importReviewView(preview, { ...options, notice: combinedNotice });
  }

  if (!synced.state.isFiltered) {
    return importReviewView(preview, options);
  }

  const name = cleanText(preview.belt.name);
  const version = cleanText(preview.belt.version);
  const query = cleanText(synced.state.query);
  const matchCount = synced.state.matches.length;
  const totalRows = synced.state.totalRows;
  const previewId = synced.state.previewId;
  const body: ViewNode[] = [];

  const notice = noticeNode(options?.notice);
  if (notice !== null) body.push(notice);

  body.push(
    el("h2", {}, `${name} — Filtered subset`),
    el(
      "p",
      {},
      `Filtered subset: showing ${matchCount} of ${totalRows} preview ${totalRows === 1 ? "item" : "items"} for “${query}”.`,
    ),
    el(
      "p",
      {},
      "Nothing has been downloaded, saved, approved, or loaded. Return to the full review before continuing.",
    ),
    el("dl", {}, el("dt", {}, "Version"), el("dd", {}, version)),
    actionForm(
      IMPORT_REVIEW_LOCATE_ACTION,
      { previewId },
      el(
        "label",
        { for: "import-review-locator-query" },
        "Find item",
        el("input", {
          id: "import-review-locator-query",
          type: "search",
          name: "query",
          value: query,
        }),
      ),
      el("button", { type: "submit" }, "Find matches"),
    ),
  );

  let announcement: string;
  if (matchCount === 0) {
    body.push(el("p", {}, `No preview items match “${query}”.`));
    announcement = `Filtered subset for ${name} ${version}: 0 of ${totalRows} items match “${query}”.`;
  } else {
    const activeIndex = synced.state.activeMatchIndex ?? 0;
    const activeMatch = synced.state.matches[activeIndex];
    const stepControls: ViewNode[] = [];

    if (activeIndex > 0) {
      stepControls.push(
        actionForm(
          IMPORT_REVIEW_LOCATE_PREV_ACTION,
          { previewId },
          el("button", { type: "submit" }, "Previous match"),
        ),
      );
    }
    if (activeIndex < matchCount - 1) {
      stepControls.push(
        actionForm(
          IMPORT_REVIEW_LOCATE_NEXT_ACTION,
          { previewId },
          el("button", { type: "submit" }, "Next match"),
        ),
      );
    }

    body.push(
      el(
        "p",
        {},
        `Match ${activeIndex + 1} of ${matchCount} (row ${activeMatch.rowPosition} of ${totalRows}).`,
      ),
    );
    if (stepControls.length > 0) {
      body.push(el("div", {}, ...stepControls));
    }

    body.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Row"),
            el("th", {}, "Kind"),
            el("th", {}, "Name"),
            el("th", {}, "Matched in"),
            el("th", {}, "Details"),
          ),
        ),
        el(
          "tbody",
          {},
          ...synced.state.matches.map((match, index) =>
            renderMatchedRow(match, index === activeIndex),
          ),
        ),
      ),
    );
    announcement = `Filtered subset for ${name} ${version}: match ${activeIndex + 1} of ${matchCount}, row ${activeMatch.rowPosition} of ${totalRows}.`;
  }

  body.push(
    actionForm(
      IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
      { previewId },
      el("button", { type: "submit" }, "Return to full review"),
    ),
    actionForm(
      IMPORT_REVIEW_CANCEL_ACTION,
      {},
      el("button", { type: "submit" }, "Cancel import"),
    ),
  );

  return {
    title: "Import review (filtered subset)",
    body,
    announcement,
  };
}

/** Handle locator search, stepping, and return-to-full-review submissions safely. */
export function readImportReviewItemLocatorAction(
  values: ActionValues,
  state: ImportReviewItemLocatorState,
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): ImportReviewItemLocatorActionResult {
  const synced = syncImportReviewItemLocator(state, preview);
  if (synced.reset) {
    const message =
      "Preview changed; search navigation was reset. Review the full list again.";
    return {
      status: "refreshed",
      reason: "stale-preview-binding",
      reset: true,
      message,
      state: synced.state,
      view: importReviewView(preview, { ...options, notice: message }),
    };
  }

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted navigation action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      reset: false,
      message,
      state: synced.state,
      view: importReviewItemLocatorView(preview, synced.state, {
        ...options,
        notice: message,
      }),
    };
  }

  const action = nonblankSingleValue(values, "action");
  const currentBinding = importPreviewBinding(preview);
  const submittedPreviewId = singleStringValue(values, "previewId");

  if (
    submittedPreviewId === INVALID_STRING_VALUE ||
    (submittedPreviewId !== null && submittedPreviewId !== currentBinding)
  ) {
    const message =
      "This navigation action does not match the current preview. Review the full list again.";
    const resetState = resetImportReviewItemLocator(preview);
    return {
      status: "refreshed",
      reason: "stale-preview-binding",
      reset: true,
      message,
      state: resetState,
      view: importReviewView(preview, { ...options, notice: message }),
    };
  }

  if (action === IMPORT_REVIEW_LOCATE_ACTION) {
    const query = singleStringValue(values, "query");
    if (query === INVALID_STRING_VALUE) {
      const message = "The search query is not valid.";
      return {
        status: "refreshed",
        reason: "invalid-action",
        reset: false,
        message,
        state: synced.state,
        view: importReviewItemLocatorView(preview, synced.state, {
          ...options,
          notice: message,
        }),
      };
    }

    const nextState = locateImportReviewItems(preview, query ?? "");
    if (!nextState.isFiltered) {
      return {
        status: "returned",
        reset: false,
        state: nextState,
        view: importReviewView(preview, options),
      };
    }
    return {
      status: "updated",
      reset: false,
      state: nextState,
      view: importReviewItemLocatorView(preview, nextState, options),
    };
  }

  if (action === IMPORT_REVIEW_LOCATE_CLEAR_ACTION) {
    const nextState = resetImportReviewItemLocator(preview);
    return {
      status: "returned",
      reset: false,
      state: nextState,
      view: importReviewView(preview, options),
    };
  }

  if (
    action === IMPORT_REVIEW_LOCATE_PREV_ACTION ||
    action === IMPORT_REVIEW_LOCATE_NEXT_ACTION
  ) {
    if (submittedPreviewId !== currentBinding) {
      const message =
        "This navigation action does not match the current preview. Review the full list again.";
      const resetState = resetImportReviewItemLocator(preview);
      return {
        status: "refreshed",
        reason: "stale-preview-binding",
        reset: true,
        message,
        state: resetState,
        view: importReviewView(preview, { ...options, notice: message }),
      };
    }

    const direction =
      action === IMPORT_REVIEW_LOCATE_NEXT_ACTION ? "next" : "prev";
    const stepped = stepImportReviewItemLocator(
      synced.state,
      preview,
      direction,
    );
    return {
      status: "updated",
      reset: stepped.reset,
      state: stepped.state,
      view: importReviewItemLocatorView(preview, stepped.state, options),
    };
  }

  const message = "The submitted navigation action is not valid.";
  return {
    status: "refreshed",
    reason: "invalid-action",
    reset: false,
    message,
    state: synced.state,
    view: importReviewItemLocatorView(preview, synced.state, {
      ...options,
      notice: message,
    }),
  };
}
