/** Read-only paged reading projection over an existing import preview. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  type ImportPreviewResult,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const ADDRESS_NOT_PROVIDED_LABEL = "Address not provided";

export type ImportPreviewPageRow = {
  /** Zero-based position in the original preview.rows array. */
  readonly rowIndex: number;
  /** One-based position in the original preview.rows array. */
  readonly rowNumber: number;
  /** Original ImportRow reference preserved in source order. */
  readonly row: ImportRow;
};

export type ImportPreviewToolGroupSegment = {
  readonly kind: "tool-group";
  /** Server name shared by all consecutive tool rows in this segment. */
  readonly server: string;
  /** Exact nonblank address from the preview, or null when addressless. */
  readonly address: string | null;
  /** Cleaned display label for the address. */
  readonly addressLabel: string;
  /** True when this group continues the same server and address from the previous page. */
  readonly continuedFromPreviousPage: boolean;
  /** True when this group continues with the same server and address on the next page. */
  readonly continuesOnNextPage: boolean;
  /** Original tool rows in this segment, in preview order. */
  readonly rows: readonly ImportPreviewPageRow[];
};

export type ImportPreviewSkillSegment = {
  readonly kind: "skill";
  /** Original skill row in its preview position. */
  readonly entry: ImportPreviewPageRow;
};

export type ImportPreviewPageSegment =
  ImportPreviewToolGroupSegment | ImportPreviewSkillSegment;

export type ImportPreviewPage = {
  /** Complete preview binding token from importPreviewBinding(preview). */
  readonly previewId: string;
  /** Zero-based page index. */
  readonly pageIndex: number;
  /** One-based page number. */
  readonly pageNumber: number;
  /** Total number of pages for this preview and pageSize. */
  readonly totalPages: number;
  /** Maximum number of rows per page. */
  readonly pageSize: number;
  /** Total number of rows in the complete preview. */
  readonly totalRows: number;
  /** One-based index of the first item on this page. */
  readonly startItem: number;
  /** One-based index of the last item on this page. */
  readonly endItem: number;
  /** True when this page contains fewer rows than pageSize. */
  readonly isShortPage: boolean;
  /** Original rows on this page in order. */
  readonly rows: readonly ImportPreviewPageRow[];
  /** Display segments preserving row order and repeating tool server/address context across pages. */
  readonly segments: readonly ImportPreviewPageSegment[];
  /** Inspecting a page does not approve any item. */
  readonly approval: "none";
  /** This projection never exposes an independent continue action. */
  readonly exposesContinueAction: false;
};

export type ImportPreviewPageProjection = {
  /** Complete preview binding token from importPreviewBinding(preview). */
  readonly previewId: string;
  /** Maximum number of rows per page. */
  readonly pageSize: number;
  /** Total number of rows in the complete preview. */
  readonly totalRows: number;
  /** Total number of pages. */
  readonly totalPages: number;
  /** All reading pages covering preview.rows in exact order. */
  readonly pages: readonly ImportPreviewPage[];
  /** Inspecting this projection does not approve any item. */
  readonly approval: "none";
  /** This projection never exposes an independent continue action. */
  readonly exposesContinueAction: false;
};

export type ImportPreviewPageSelection = {
  readonly projection: ImportPreviewPageProjection;
  /** Active page for the preview, or null when the preview has no rows. */
  readonly page: ImportPreviewPage | null;
  /** Zero-based page index originally requested by the reader. */
  readonly requestedPageIndex: number;
  /** True when the requested page index was adjusted to fit a shorter preview. */
  readonly clamped: boolean;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function suppliedAddress(address: string | null): string | null {
  return address === null || address.trim().length === 0 ? null : address;
}

function addressLabelFor(address: string | null): string {
  return address === null ? ADDRESS_NOT_PROVIDED_LABEL : cleanText(address);
}

function sameToolGroup(
  a: ImportRow | undefined,
  b: ImportRow | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  if (a.kind !== "tool" || b.kind !== "tool") return false;
  return (
    a.server === b.server &&
    suppliedAddress(a.address) === suppliedAddress(b.address)
  );
}

function assertPageSize(pageSize: number): void {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError("pageSize must be a positive integer");
  }
}

function buildSegments(
  allRows: readonly ImportRow[],
  pageRows: readonly ImportPreviewPageRow[],
  startIndex: number,
  endIndexExclusive: number,
): readonly ImportPreviewPageSegment[] {
  const segments: ImportPreviewPageSegment[] = [];
  const previousPageLastRow =
    startIndex > 0 ? allRows[startIndex - 1] : undefined;
  const nextPageFirstRow =
    endIndexExclusive < allRows.length ? allRows[endIndexExclusive] : undefined;

  let index = 0;
  while (index < pageRows.length) {
    const first = pageRows[index]!;
    if (first.row.kind === "skill") {
      segments.push(Object.freeze({ kind: "skill", entry: first }));
      index += 1;
      continue;
    }

    const groupRows: ImportPreviewPageRow[] = [first];
    let cursor = index + 1;
    while (
      cursor < pageRows.length &&
      sameToolGroup(first.row, pageRows[cursor]!.row)
    ) {
      groupRows.push(pageRows[cursor]!);
      cursor += 1;
    }

    const address = suppliedAddress(first.row.address);
    const continuedFromPreviousPage =
      index === 0 && sameToolGroup(previousPageLastRow, first.row);
    const continuesOnNextPage =
      cursor === pageRows.length &&
      sameToolGroup(groupRows[groupRows.length - 1]!.row, nextPageFirstRow);

    segments.push(
      Object.freeze({
        kind: "tool-group",
        server: first.row.server,
        address,
        addressLabel: addressLabelFor(address),
        continuedFromPreviousPage,
        continuesOnNextPage,
        rows: Object.freeze(groupRows),
      }),
    );
    index = cursor;
  }

  return Object.freeze(segments);
}

/** Divide an import preview's rows into bounded, read-only reading pages with repeated tool context. */
export function projectImportPreviewPages(
  preview: ImportPreviewResult,
  pageSize: number,
): ImportPreviewPageProjection {
  assertPageSize(pageSize);

  const previewId = importPreviewBinding(preview);
  const allRows = preview.rows;
  const totalRows = allRows.length;
  const totalPages = totalRows === 0 ? 0 : Math.ceil(totalRows / pageSize);
  const pages: ImportPreviewPage[] = [];

  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    const startIndex = pageIndex * pageSize;
    const endIndexExclusive = Math.min(totalRows, startIndex + pageSize);
    const pageRows: ImportPreviewPageRow[] = [];

    for (
      let rowIndex = startIndex;
      rowIndex < endIndexExclusive;
      rowIndex += 1
    ) {
      pageRows.push(
        Object.freeze({
          rowIndex,
          rowNumber: rowIndex + 1,
          row: allRows[rowIndex]!,
        }),
      );
    }

    pages.push(
      Object.freeze({
        previewId,
        pageIndex,
        pageNumber: pageIndex + 1,
        totalPages,
        pageSize,
        totalRows,
        startItem: startIndex + 1,
        endItem: endIndexExclusive,
        isShortPage: pageRows.length < pageSize,
        rows: Object.freeze(pageRows),
        segments: buildSegments(
          allRows,
          pageRows,
          startIndex,
          endIndexExclusive,
        ),
        approval: "none",
        exposesContinueAction: false,
      }),
    );
  }

  return Object.freeze({
    previewId,
    pageSize,
    totalRows,
    totalPages,
    pages: Object.freeze(pages),
    approval: "none",
    exposesContinueAction: false,
  });
}

/** Project a preview and select one page, clamping to the last page when a replacement has fewer rows. */
export function selectImportPreviewPage(
  preview: ImportPreviewResult,
  pageSize: number,
  requestedPageIndex: number,
): ImportPreviewPageSelection {
  if (!Number.isInteger(requestedPageIndex)) {
    throw new RangeError("requestedPageIndex must be an integer");
  }

  const projection = projectImportPreviewPages(preview, pageSize);
  if (projection.totalPages === 0) {
    return Object.freeze({
      projection,
      page: null,
      requestedPageIndex,
      clamped: false,
    });
  }

  const clampedIndex = Math.min(
    Math.max(0, requestedPageIndex),
    projection.totalPages - 1,
  );
  return Object.freeze({
    projection,
    page: projection.pages[clampedIndex]!,
    requestedPageIndex,
    clamped: clampedIndex !== requestedPageIndex,
  });
}

/** Return the original row only while the page's complete preview binding matches and contains rowIndex. */
export function resolveImportPreviewPageRow(
  page: ImportPreviewPage,
  preview: ImportPreviewResult,
  rowIndex: number,
): ImportRow | null {
  if (
    page.previewId !== importPreviewBinding(preview) ||
    !Number.isInteger(rowIndex) ||
    rowIndex < 0 ||
    rowIndex >= preview.rows.length
  ) {
    return null;
  }

  const entry = page.rows.find((candidate) => candidate.rowIndex === rowIndex);
  if (entry === undefined) return null;
  return preview.rows[rowIndex] ?? null;
}

function renderSkillSegment(segment: ImportPreviewSkillSegment): ViewNode {
  const { entry } = segment;
  if (entry.row.kind !== "skill") {
    throw new TypeError("Skill segment must contain a skill row");
  }
  return el(
    "section",
    {},
    el("h4", {}, `Item ${entry.rowNumber}: Skill ${cleanText(entry.row.name)}`),
    el(
      "dl",
      {},
      el("dt", {}, "Provider"),
      el("dd", {}, cleanText(entry.row.provider)),
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(entry.row.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, cleanText(entry.row.path)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, cleanText(entry.row.commit))),
    ),
  );
}

function renderToolGroupSegment(
  segment: ImportPreviewToolGroupSegment,
): ViewNode {
  const serverLabel = cleanText(segment.server);
  const heading = segment.continuedFromPreviousPage
    ? `Server ${serverLabel} (continued from previous page)`
    : `Server ${serverLabel}`;

  const children: ViewNode[] = [
    el("h4", {}, heading),
    el(
      "dl",
      {},
      el("dt", {}, "Server"),
      el("dd", {}, serverLabel),
      el("dt", {}, "Address"),
      el("dd", {}, segment.addressLabel),
    ),
  ];

  if (segment.continuesOnNextPage) {
    children.push(
      el(
        "p",
        {},
        `More tools for server ${serverLabel} continue on the next page.`,
      ),
    );
  }

  children.push(
    el(
      "ul",
      {},
      ...segment.rows.map((entry) => {
        if (entry.row.kind !== "tool") {
          throw new TypeError("Tool group segment must contain tool rows");
        }
        return el(
          "li",
          {},
          `Item ${entry.rowNumber}: `,
          el("code", {}, cleanText(entry.row.tool)),
          " (",
          el("code", {}, cleanText(entry.row.fingerprint)),
          ")",
        );
      }),
    ),
  );

  return el("section", {}, ...children);
}

/** Render a passive read-only section for one preview page with no continue action. */
export function importPreviewPageSection(page: ImportPreviewPage): ViewElement {
  return el(
    "section",
    {},
    el(
      "h3",
      {},
      `Page ${page.pageNumber} of ${page.totalPages} (items ${page.startItem}–${page.endItem} of ${page.totalRows})`,
    ),
    el(
      "p",
      {},
      "Read-only preview page. No items were downloaded, saved, approved, or loaded, and no independent continue action is exposed here.",
    ),
    ...page.segments.map((segment) =>
      segment.kind === "skill"
        ? renderSkillSegment(segment)
        : renderToolGroupSegment(segment),
    ),
  );
}

/** Render a standalone read-only PickerView for one preview page. */
export function importPreviewPageView(page: ImportPreviewPage): PickerView {
  const announcement = `Page ${page.pageNumber} of ${page.totalPages}: items ${page.startItem} to ${page.endItem} of ${page.totalRows}.`;
  return {
    title: "Import preview page",
    body: [importPreviewPageSection(page)],
    announcement,
  };
}

export { importPreviewBinding };
