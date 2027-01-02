/** Read-only item finding with per-row discovery details and query-preserving return. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
  type ImportPreviewResult,
} from "./import-review-screen.ts";
import { buildImportSourceLocations } from "./import-review-source-locations.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export const IMPORT_FIND_SOURCE_SEARCH_ACTION = "import-find-source-search";
export const IMPORT_FIND_SOURCE_INSPECT_ACTION = "import-find-source-inspect";
export const IMPORT_FIND_SOURCE_PREV_ACTION = "import-find-source-prev";
export const IMPORT_FIND_SOURCE_NEXT_ACTION = "import-find-source-next";
export const IMPORT_FIND_SOURCE_RETURN_ACTION = "import-find-source-return";
export const IMPORT_FIND_SOURCE_REVIEW_ACTION = "import-find-source-review";

export type ImportFindSourceState = {
  readonly previewId: string;
  readonly query: string;
  readonly matches: readonly number[];
  readonly activeMatchIndex: number | null;
  readonly detailRowIndex: number | null;
};

export type ImportFindSourceActionResult =
  | {
      readonly status: "updated" | "returned" | "refreshed";
      readonly state: ImportFindSourceState;
      readonly view: PickerView;
    }
  | { readonly status: "review"; readonly view: PickerView };

const unsafeText =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const clean = (value: string): string => value.replace(unsafeText, "");

function rowSearchText(row: ImportRow): string[] {
  return row.kind === "skill"
    ? [row.name, row.provider, row.repo, row.path, row.commit]
    : [row.server, row.tool, row.address ?? "", row.fingerprint];
}

export function searchImportFindSource(
  preview: ImportPreviewResult,
  query: string,
): ImportFindSourceState {
  const normalized = query.trim();
  const needle = normalized.toLocaleLowerCase();
  const matches =
    normalized.length === 0
      ? []
      : preview.rows.flatMap((row, index) =>
          rowSearchText(row).some((field) =>
            field.toLocaleLowerCase().includes(needle),
          )
            ? [index]
            : [],
        );
  return Object.freeze({
    previewId: importPreviewBinding(preview),
    query: normalized,
    matches: Object.freeze(matches),
    activeMatchIndex: matches.length === 0 ? null : 0,
    detailRowIndex: null,
  });
}

function form(
  action: string,
  state: ImportFindSourceState,
  ...children: Parameters<typeof el>[2][]
) {
  return actionForm(
    action,
    {
      previewId: state.previewId,
      query: state.query,
      activeMatchIndex: String(state.activeMatchIndex ?? ""),
    },
    ...children,
  );
}

function detailView(
  preview: ImportPreviewResult,
  state: ImportFindSourceState,
): PickerView {
  const rowIndex = state.detailRowIndex!;
  const row = preview.rows[rowIndex]!;
  const summary = buildImportSourceLocations(preview)!;
  const skill =
    row.kind === "skill"
      ? summary.skills.find((entry) => entry.rowIndex === rowIndex)
      : undefined;
  const body = [
    el(
      "h2",
      {},
      `Match ${state.activeMatchIndex! + 1} of ${state.matches.length} — row ${rowIndex + 1} of ${preview.rows.length}`,
    ),
  ];
  if (skill) {
    body.push(
      el(
        "dl",
        {},
        el("dt", {}, "Repository"),
        el("dd", {}, clean(skill.repo)),
        el("dt", {}, "Folder"),
        el("dd", {}, clean(skill.path)),
        el("dt", {}, "Commit"),
        el("dd", {}, clean(skill.commit)),
        el("dt", {}, "Discovery sites recorded in the file"),
        el(
          "dd",
          {},
          skill.hasFoundOn
            ? skill.foundOn.map(clean).join(", ")
            : "No recorded site",
        ),
        el("dt", {}, "Repository provider"),
        el("dd", {}, clean(skill.provider)),
      ),
    );
  } else if (row.kind === "tool") {
    body.push(
      el(
        "dl",
        {},
        el("dt", {}, "Server"),
        el("dd", {}, clean(row.server)),
        el("dt", {}, "Tool"),
        el("dd", {}, clean(row.tool)),
        el("dt", {}, "Address"),
        el(
          "dd",
          {},
          row.address === null ? "Address not provided" : clean(row.address),
        ),
        el("dt", {}, "Fingerprint"),
        el("dd", {}, clean(row.fingerprint)),
      ),
    );
  }
  body.push(
    form(
      IMPORT_FIND_SOURCE_RETURN_ACTION,
      state,
      el("button", { type: "submit" }, "Return to same query and match"),
    ),
  );
  return {
    title: "Import item source",
    body,
    announcement: `Details for match ${state.activeMatchIndex! + 1} of ${state.matches.length}.`,
  };
}

export function importFindSourceView(
  preview: ImportPreviewResult,
  state: ImportFindSourceState,
): PickerView {
  if (state.previewId !== importPreviewBinding(preview)) {
    const reset = searchImportFindSource(preview, "");
    const view = importFindSourceView(preview, reset);
    const message =
      "Preview changed; item details and find navigation were cleared.";
    return {
      ...view,
      body: [el("p", {}, message), ...view.body],
      announcement: message,
    };
  }
  if (state.detailRowIndex !== null) return detailView(preview, state);
  const body = [
    el("h2", {}, "Find an import item"),
    form(
      IMPORT_FIND_SOURCE_SEARCH_ACTION,
      state,
      el(
        "label",
        { for: "import-find-source-query" },
        "Find by skill, repository, folder, server, or tool",
        el("input", {
          id: "import-find-source-query",
          type: "search",
          name: "newQuery",
          value: clean(state.query),
        }),
      ),
      el("button", { type: "submit" }, "Find"),
    ),
  ];
  if (state.query.length > 0 && state.matches.length === 0)
    body.push(el("p", {}, `No preview items match “${clean(state.query)}”.`));
  if (state.activeMatchIndex !== null) {
    const rowIndex = state.matches[state.activeMatchIndex]!;
    const row = preview.rows[rowIndex]!;
    body.push(
      el(
        "p",
        {},
        `Match ${state.activeMatchIndex + 1} of ${state.matches.length}; row ${rowIndex + 1} of ${preview.rows.length}.`,
      ),
    );
    body.push(
      form(
        IMPORT_FIND_SOURCE_INSPECT_ACTION,
        state,
        el("input", {
          type: "hidden",
          name: "rowIndex",
          value: String(rowIndex),
        }),
        el("button", { type: "submit" }, "Inspect matched item source"),
      ),
    );
    if (state.activeMatchIndex > 0) {
      body.push(
        form(
          IMPORT_FIND_SOURCE_PREV_ACTION,
          state,
          el("button", { type: "submit" }, "Previous match"),
        ),
      );
    }
    if (state.activeMatchIndex < state.matches.length - 1) {
      body.push(
        form(
          IMPORT_FIND_SOURCE_NEXT_ACTION,
          state,
          el("button", { type: "submit" }, "Next match"),
        ),
      );
    }
    body.push(
      el(
        "p",
        {},
        row.kind === "skill"
          ? clean(row.name)
          : `${clean(row.server)} — ${clean(row.tool)}`,
      ),
    );
  }
  body.push(
    form(
      IMPORT_FIND_SOURCE_REVIEW_ACTION,
      state,
      el("button", { type: "submit" }, "Return to full review"),
    ),
  );
  return {
    title: "Find import item",
    body,
    announcement:
      state.activeMatchIndex === null
        ? state.query
          ? `No preview items match ${clean(state.query)}.`
          : null
        : `Match ${state.activeMatchIndex + 1} of ${state.matches.length}.`,
  };
}

export function readImportFindSourceAction(
  values: ActionValues,
  state: ImportFindSourceState,
  preview: ImportPreviewResult,
): ImportFindSourceActionResult {
  if (state.previewId !== importPreviewBinding(preview)) {
    const reset = searchImportFindSource(preview, "");
    return {
      status: "refreshed",
      state: reset,
      view: importFindSourceView(preview, reset),
    };
  }
  const one = (key: string) =>
    Array.isArray(values?.[key]) && values[key]!.length === 1
      ? values[key]![0]
      : undefined;
  const action = one("action");
  if (one("previewId") !== state.previewId)
    return {
      status: "refreshed",
      state,
      view: importFindSourceView(preview, state),
    };
  if (action === IMPORT_FIND_SOURCE_SEARCH_ACTION) {
    const next = searchImportFindSource(preview, one("newQuery") ?? "");
    return {
      status: "updated",
      state: next,
      view: importFindSourceView(preview, next),
    };
  }
  if (action === IMPORT_FIND_SOURCE_INSPECT_ACTION) {
    const index = Number(one("rowIndex"));
    if (
      !Number.isInteger(index) ||
      state.matches[state.activeMatchIndex ?? -1] !== index
    )
      return {
        status: "refreshed",
        state,
        view: importFindSourceView(preview, state),
      };
    const next = Object.freeze({ ...state, detailRowIndex: index });
    return {
      status: "updated",
      state: next,
      view: importFindSourceView(preview, next),
    };
  }
  if (action === IMPORT_FIND_SOURCE_RETURN_ACTION) {
    const next = Object.freeze({ ...state, detailRowIndex: null });
    return {
      status: "returned",
      state: next,
      view: importFindSourceView(preview, next),
    };
  }
  if (
    action === IMPORT_FIND_SOURCE_PREV_ACTION ||
    action === IMPORT_FIND_SOURCE_NEXT_ACTION
  ) {
    if (state.activeMatchIndex === null)
      return {
        status: "refreshed",
        state,
        view: importFindSourceView(preview, state),
      };
    const direction = action === IMPORT_FIND_SOURCE_NEXT_ACTION ? 1 : -1;
    const activeMatchIndex = Math.max(
      0,
      Math.min(state.matches.length - 1, state.activeMatchIndex + direction),
    );
    const next = Object.freeze({ ...state, activeMatchIndex });
    return {
      status: "updated",
      state: next,
      view: importFindSourceView(preview, next),
    };
  }
  if (action === IMPORT_FIND_SOURCE_REVIEW_ACTION)
    return { status: "review", view: importReviewView(preview) };
  return {
    status: "returned",
    state,
    view: importFindSourceView(preview, state),
  };
}
