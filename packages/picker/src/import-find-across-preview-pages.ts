/** Connect import item matches to their read-only paged preview destinations. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
  importReviewItemLocatorView,
  locateImportReviewItems,
  readImportReviewItemLocatorAction,
  resetImportReviewItemLocator,
  stepImportReviewItemLocator,
  syncImportReviewItemLocator,
  type ImportReviewItemLocatorActionResult,
  type ImportReviewItemLocatorState,
} from "./import-review-item-locator.ts";
import {
  importPreviewPageView,
  projectImportPreviewPages,
  resolveImportPreviewPageRow,
  type ImportPreviewPage,
  type ImportPreviewPageProjection,
} from "./import-preview-page-continuity.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

export type ImportFindAcrossPreviewPagesDestination = {
  readonly rowIndex: number;
  readonly page: ImportPreviewPage;
  /** Exact original row resolved through the current page and preview binding. */
  readonly row: ImportRow;
  /** Render the full page containing rowIndex; row identifies the focus target. */
  readonly pageView: PickerView;
};

export type ImportFindAcrossPreviewPagesState = {
  readonly previewId: string;
  readonly pageSize: number;
  readonly locator: ImportReviewItemLocatorState;
  readonly projection: ImportPreviewPageProjection;
  readonly destination: ImportFindAcrossPreviewPagesDestination | null;
};

function destinationFor(
  preview: ImportPreviewResult,
  locator: ImportReviewItemLocatorState,
  projection: ImportPreviewPageProjection,
): ImportFindAcrossPreviewPagesDestination | null {
  if (locator.previewId !== projection.previewId) return null;
  const matchIndex = locator.activeMatchIndex;
  if (matchIndex === null) return null;
  const match = locator.matches[matchIndex];
  if (match === undefined) return null;
  const pageIndex = Math.floor(match.rowIndex / projection.pageSize);
  const page = projection.pages[pageIndex];
  if (page === undefined || page.previewId !== locator.previewId) return null;
  const row = resolveImportPreviewPageRow(page, preview, match.rowIndex);
  if (row === null) return null;
  return Object.freeze({
    rowIndex: match.rowIndex,
    page,
    row,
    pageView: importPreviewPageView(page),
  });
}

function makeState(
  preview: ImportPreviewResult,
  pageSize: number,
  locator: ImportReviewItemLocatorState,
): ImportFindAcrossPreviewPagesState {
  const projection = projectImportPreviewPages(preview, pageSize);
  return Object.freeze({
    previewId: importPreviewBinding(preview),
    pageSize,
    locator,
    projection,
    destination: destinationFor(preview, locator, projection),
  });
}

function destinationView(
  state: ImportFindAcrossPreviewPagesState,
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const destination = state.destination;
  if (destination === null) {
    return importReviewItemLocatorView(preview, state.locator, options);
  }
  const locatorView = importReviewItemLocatorView(
    preview,
    state.locator,
    options,
  );
  return {
    title: "Import preview page",
    body: [
      el(
        "p",
        {},
        el("strong", {}, `Active match: item ${destination.rowIndex + 1}.`),
      ),
      ...destination.pageView.body,
      ...locatorView.body,
    ],
    announcement: `Active match: item ${destination.rowIndex + 1} of ${destination.page.totalRows}. ${destination.pageView.announcement}`,
  };
}

/** Start a search and select the page containing its first original row match. */
export function findImportItemsAcrossPreviewPages(
  preview: ImportPreviewResult,
  query: string,
  pageSize: number,
): ImportFindAcrossPreviewPagesState {
  return makeState(preview, pageSize, locateImportReviewItems(preview, query));
}

/** Step the existing locator and move to the page containing its active match. */
export function stepImportFindAcrossPreviewPages(
  state: ImportFindAcrossPreviewPagesState,
  preview: ImportPreviewResult,
  direction: "prev" | "next",
): ImportFindAcrossPreviewPagesState {
  const synced = syncImportReviewItemLocator(state.locator, preview);
  const stepped = synced.reset
    ? synced
    : stepImportReviewItemLocator(synced.state, preview, direction);
  return makeState(preview, state.pageSize, stepped.state);
}

/** Clear the query and destination while retaining the current preview binding. */
export function clearImportFindAcrossPreviewPages(
  state: ImportFindAcrossPreviewPagesState,
  preview: ImportPreviewResult,
): ImportFindAcrossPreviewPagesState {
  return makeState(
    preview,
    state.pageSize,
    resetImportReviewItemLocator(preview),
  );
}

/** Route locator form submissions to the matching page and resolved original row. */
export function readImportFindAcrossPreviewPagesAction(
  values: ActionValues,
  state: ImportFindAcrossPreviewPagesState,
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): {
  readonly status: ImportReviewItemLocatorActionResult["status"];
  readonly state: ImportFindAcrossPreviewPagesState;
  readonly view: PickerView;
} {
  const result = readImportReviewItemLocatorAction(
    values,
    state.locator,
    preview,
    options,
  );
  const next = makeState(preview, state.pageSize, result.state);
  const action = Array.isArray(values?.action) ? values.action[0] : undefined;
  const clearAction = action === IMPORT_REVIEW_LOCATE_CLEAR_ACTION;
  const isStepAction =
    action === IMPORT_REVIEW_LOCATE_PREV_ACTION ||
    action === IMPORT_REVIEW_LOCATE_NEXT_ACTION;

  return Object.freeze({
    status: result.status,
    state: next,
    view:
      next.destination !== null && (isStepAction || result.status === "updated")
        ? destinationView(next, preview, options)
        : clearAction ||
            result.status === "returned" ||
            result.status === "refreshed"
          ? result.view
          : next.destination !== null
            ? destinationView(next, preview, options)
            : result.view,
  });
}

/** Render the resolved page, or the locator screen when there is no active match. */
export function importFindAcrossPreviewPagesView(
  state: ImportFindAcrossPreviewPagesState,
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): ImportFindAcrossPreviewPagesState & { readonly view: PickerView } {
  if (state.previewId !== importPreviewBinding(preview)) {
    const reset = makeState(
      preview,
      state.pageSize,
      resetImportReviewItemLocator(preview),
    );
    return Object.freeze({
      ...reset,
      view: importReviewItemLocatorView(preview, reset.locator, {
        ...options,
        notice:
          "Preview changed; search navigation was reset. Review the complete list again.",
      }),
    });
  }

  const current = makeState(preview, state.pageSize, state.locator);
  return Object.freeze({
    ...current,
    view: destinationView(current, preview, options),
  });
}
