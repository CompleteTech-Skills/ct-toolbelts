/** Search and step through rows in a read-only import preview. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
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

export const IMPORT_REVIEW_ITEM_FIND_ACTION = "import-review-item-find";
export const IMPORT_REVIEW_ITEM_FIND_PREV_ACTION =
  "import-review-item-find-prev";
export const IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION =
  "import-review-item-find-next";
export const IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION =
  "import-review-item-find-return";

export type ImportReviewItemFindState = {
  readonly previewId: string;
  readonly query: string;
  readonly matches: readonly number[];
  readonly activeMatchIndex: number | null;
};

export type ImportReviewItemFindActionResult =
  | {
      readonly status: "updated" | "returned";
      readonly state: ImportReviewItemFindState;
      readonly view: PickerView;
    }
  | {
      readonly status: "cancelled";
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reset: boolean;
      readonly state: ImportReviewItemFindState;
      readonly view: PickerView;
    };

const invalid = Symbol("invalid action value");
const unsafeText =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeText, "");
}

function value(
  values: ActionValues,
  key: string,
): string | null | typeof invalid {
  if (!Object.hasOwn(values, key)) return null;
  const entries = values[key];
  if (
    !Array.isArray(entries) ||
    entries.length !== 1 ||
    typeof entries[0] !== "string"
  )
    return invalid;
  return entries[0];
}

function rowText(row: ImportRow): string[] {
  return row.kind === "skill" ? [row.name, row.path] : [row.server, row.tool];
}

export function resetImportReviewItemFind(
  preview: ImportPreviewResult,
): ImportReviewItemFindState {
  return Object.freeze({
    previewId: importPreviewBinding(preview),
    query: "",
    matches: Object.freeze([]),
    activeMatchIndex: null,
  });
}

export function searchImportReviewItems(
  preview: ImportPreviewResult,
  query: string,
): ImportReviewItemFindState {
  const normalized = query.trim();
  if (normalized.length === 0) return resetImportReviewItemFind(preview);
  const needle = normalized.toLocaleLowerCase();
  const matches = preview.rows.flatMap((row, index) =>
    rowText(row).some((field) => field.toLocaleLowerCase().includes(needle))
      ? [index]
      : [],
  );
  return Object.freeze({
    previewId: importPreviewBinding(preview),
    query: normalized,
    matches: Object.freeze(matches),
    activeMatchIndex: matches.length === 0 ? null : 0,
  });
}

function detail(row: ImportRow): ViewNode {
  if (row.kind === "skill") {
    return el(
      "dl",
      {},
      el("dt", {}, "Repository"),
      el("dd", {}, clean(row.repo)),
      el("dt", {}, "Folder"),
      el("dd", {}, clean(row.path)),
      el("dt", {}, "Exact pin"),
      el("dd", {}, el("code", {}, clean(row.commit))),
    );
  }
  return el(
    "dl",
    {},
    el("dt", {}, "Server"),
    el("dd", {}, clean(row.server)),
    el("dt", {}, "Address"),
    el(
      "dd",
      {},
      row.address === null ? "Address not provided" : clean(row.address),
    ),
    el("dt", {}, "Fingerprint"),
    el("dd", {}, el("code", {}, clean(row.fingerprint))),
  );
}

export function importReviewItemFindView(
  preview: ImportPreviewResult,
  state: ImportReviewItemFindState,
  options?: ImportReviewScreenOptions,
): PickerView {
  if (state.previewId !== importPreviewBinding(preview)) {
    return importReviewView(preview, {
      ...options,
      notice:
        "Preview changed; find navigation was reset. Review the complete list again.",
    });
  }
  if (state.query.length === 0) return importReviewView(preview, options);

  const count = state.matches.length;
  const active =
    state.activeMatchIndex === null
      ? null
      : (state.matches[state.activeMatchIndex] ?? null);
  const body: ViewNode[] = [];
  if (options?.notice) body.push(el("p", {}, clean(options.notice)));
  body.push(el("h2", {}, `${clean(preview.belt.name)} — Find an item`));
  body.push(
    actionForm(
      IMPORT_REVIEW_ITEM_FIND_ACTION,
      { previewId: state.previewId },
      el(
        "label",
        { for: "import-review-item-find-query" },
        "Find by skill name, repository folder, server, or tool",
        el("input", {
          id: "import-review-item-find-query",
          type: "search",
          name: "query",
          value: clean(state.query),
        }),
      ),
      el("button", { type: "submit" }, "Find"),
    ),
  );
  let announcement: string;
  if (active === null) {
    body.push(el("p", {}, `No preview items match “${clean(state.query)}”.`));
    announcement = `No preview items match ${clean(state.query)}.`;
  } else {
    const row = preview.rows[active];
    body.push(
      el(
        "p",
        {},
        `Match ${state.activeMatchIndex! + 1} of ${count}; row ${active + 1} of ${preview.rows.length}.`,
      ),
    );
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
            el("th", {}, "Position"),
            el("th", {}, "Kind"),
            el("th", {}, "Name"),
            el("th", {}, "Details"),
          ),
        ),
        el(
          "tbody",
          {},
          el(
            "tr",
            { "data-active-match": "true" },
            el("td", {}, `${active + 1} of ${preview.rows.length}`),
            el("td", {}, row.kind),
            el("td", {}, clean(row.kind === "skill" ? row.name : row.tool)),
            el("td", {}, detail(row)),
          ),
        ),
      ),
    );
    const controls: ViewNode[] = [];
    if (state.activeMatchIndex! > 0)
      controls.push(
        actionForm(
          IMPORT_REVIEW_ITEM_FIND_PREV_ACTION,
          { previewId: state.previewId },
          el("button", { type: "submit" }, "Previous match"),
        ),
      );
    if (state.activeMatchIndex! < count - 1)
      controls.push(
        actionForm(
          IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION,
          { previewId: state.previewId },
          el("button", { type: "submit" }, "Next match"),
        ),
      );
    if (controls.length > 0) body.push(el("div", {}, ...controls));
    announcement = `Match ${state.activeMatchIndex! + 1} of ${count}, row ${active + 1} of ${preview.rows.length}.`;
  }
  body.push(
    actionForm(
      IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION,
      { previewId: state.previewId },
      el("button", { type: "submit" }, "Return to full review"),
    ),
  );
  body.push(
    actionForm(
      IMPORT_REVIEW_CANCEL_ACTION,
      {},
      el("button", { type: "submit" }, "Cancel import"),
    ),
  );
  return { title: "Import review item finder", body, announcement };
}

export function readImportReviewItemFindAction(
  values: ActionValues,
  state: ImportReviewItemFindState,
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): ImportReviewItemFindActionResult {
  const binding = importPreviewBinding(preview);
  if (state.previewId !== binding) {
    const reset = resetImportReviewItemFind(preview);
    return {
      status: "refreshed",
      reset: true,
      state: reset,
      view: importReviewView(preview, {
        ...options,
        notice:
          "Preview changed; find navigation was reset. Review the complete list again.",
      }),
    };
  }
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return {
      status: "refreshed",
      reset: false,
      state,
      view: importReviewItemFindView(preview, state, {
        ...options,
        notice: "The submitted action is not valid.",
      }),
    };
  }
  const action = value(values, "action");
  const submitted = value(values, "previewId");
  if (
    action === invalid ||
    submitted === invalid ||
    (submitted !== null && submitted !== binding)
  ) {
    const reset = resetImportReviewItemFind(preview);
    return {
      status: "refreshed",
      reset: true,
      state: reset,
      view: importReviewView(preview, {
        ...options,
        notice:
          "This action does not match the current preview. Review the complete list again.",
      }),
    };
  }
  if (action === IMPORT_REVIEW_CANCEL_ACTION) {
    const cancelled = readImportReviewAction(values, preview, options);
    if (cancelled.status === "cancelled") return cancelled;
  }
  if (action === IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION) {
    const reset = resetImportReviewItemFind(preview);
    return {
      status: "returned",
      state: reset,
      view: importReviewView(preview, options),
    };
  }
  if (action === IMPORT_REVIEW_ITEM_FIND_ACTION) {
    const query = value(values, "query");
    if (query === invalid)
      return {
        status: "refreshed",
        reset: false,
        state,
        view: importReviewItemFindView(preview, state, {
          ...options,
          notice: "The search query is not valid.",
        }),
      };
    const next = searchImportReviewItems(preview, query ?? "");
    return next.query.length === 0
      ? {
          status: "returned",
          state: next,
          view: importReviewView(preview, options),
        }
      : {
          status: "updated",
          state: next,
          view: importReviewItemFindView(preview, next, options),
        };
  }
  if (
    action === IMPORT_REVIEW_ITEM_FIND_PREV_ACTION ||
    action === IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION
  ) {
    if (submitted !== binding || state.activeMatchIndex === null)
      return {
        status: "refreshed",
        reset: false,
        state,
        view: importReviewItemFindView(preview, state, {
          ...options,
          notice: "There is no matching item to step to.",
        }),
      };
    const direction = action === IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION ? 1 : -1;
    const activeMatchIndex = Math.max(
      0,
      Math.min(state.matches.length - 1, state.activeMatchIndex + direction),
    );
    const next = Object.freeze({ ...state, activeMatchIndex });
    return {
      status: "updated",
      state: next,
      view: importReviewItemFindView(preview, next, options),
    };
  }
  return {
    status: "refreshed",
    reset: false,
    state,
    view: importReviewItemFindView(preview, state, {
      ...options,
      notice: "The submitted action is not valid.",
    }),
  };
}
