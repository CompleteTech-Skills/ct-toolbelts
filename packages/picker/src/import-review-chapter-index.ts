/** Maps original belt entries to their expanded rows in an import preview. */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  type ImportPreviewResult,
} from "./import-review-screen.ts";

export type ImportReviewChapter = {
  /** Zero-based position in the parsed belt.items array. */
  readonly entryIndex: number;
  /** One-based position in the parsed belt.items array. */
  readonly entryPosition: number;
  readonly item: DeepReadonly<BeltItem>;
  /** Zero-based positions in preview.rows, inclusive. */
  readonly firstRowIndex: number;
  readonly lastRowIndex: number;
  /** One-based positions in preview.rows, inclusive. */
  readonly firstRowPosition: number;
  readonly lastRowPosition: number;
  /** One-based preview page numbers touched by this entry. */
  readonly pages: readonly number[];
};

type DeepReadonly<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export type ImportReviewChapterIndex = {
  readonly previewId: string;
  readonly pageSize: number;
  readonly totalRows: number;
  readonly pageCount: number;
  readonly chapters: readonly ImportReviewChapter[];
};

function rowsForItem(item: BeltItem): number {
  return item.kind === "skill" ? 1 : item.tools.length;
}

function snapshotItem(item: BeltItem): DeepReadonly<BeltItem> {
  if (item.kind === "skill") {
    return Object.freeze({
      ...item,
      ...(item.found_on === undefined
        ? {}
        : { found_on: Object.freeze([...item.found_on]) }),
    });
  }
  return Object.freeze({
    ...item,
    tools: Object.freeze(item.tools.map((tool) => Object.freeze({ ...tool }))),
  });
}

function rowMatchesItem(
  row: ImportRow | undefined,
  item: BeltItem,
  toolOffset = 0,
): boolean {
  if (item.kind === "skill") {
    return (
      row?.kind === "skill" &&
      row.name === item.name &&
      row.repo === item.repo &&
      row.path === item.path &&
      row.commit === item.commit
    );
  }
  return (
    row?.kind === "tool" &&
    row.server === item.server &&
    row.tool === item.tools[toolOffset]?.name
  );
}

/** Build an immutable, preview-bound table of contents using the parsed items and displayed rows. */
export function buildImportReviewChapterIndex(
  preview: ImportPreviewResult,
  pageSize = 10,
): ImportReviewChapterIndex {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError("pageSize must be a positive safe integer");
  }

  const chapters: ImportReviewChapter[] = [];
  let rowIndex = 0;
  for (const [entryIndex, item] of preview.belt.items.entries()) {
    const rowCount = rowsForItem(item);
    if (rowCount === 0) continue;
    const lastRowIndex = rowIndex + rowCount - 1;
    if (lastRowIndex >= preview.rows.length) {
      throw new RangeError("preview rows do not match the parsed belt items");
    }
    for (let offset = 0; offset < rowCount; offset += 1) {
      if (!rowMatchesItem(preview.rows[rowIndex + offset], item, offset)) {
        throw new RangeError("preview rows do not match the parsed belt items");
      }
    }
    const firstPage = Math.floor(rowIndex / pageSize) + 1;
    const lastPage = Math.floor(lastRowIndex / pageSize) + 1;
    const pages = Object.freeze(
      Array.from(
        { length: lastPage - firstPage + 1 },
        (_, offset) => firstPage + offset,
      ),
    );
    chapters.push(
      Object.freeze({
        entryIndex,
        entryPosition: entryIndex + 1,
        item: snapshotItem(item),
        firstRowIndex: rowIndex,
        lastRowIndex,
        firstRowPosition: rowIndex + 1,
        lastRowPosition: lastRowIndex + 1,
        pages,
      }),
    );
    rowIndex = lastRowIndex + 1;
  }
  if (rowIndex !== preview.rows.length) {
    throw new RangeError("preview rows do not match the parsed belt items");
  }

  return Object.freeze({
    previewId: importPreviewBinding(preview),
    pageSize,
    totalRows: preview.rows.length,
    pageCount: Math.ceil(preview.rows.length / pageSize),
    chapters: Object.freeze(chapters),
  });
}

/** Look up an original belt entry by its zero-based parsed item position. */
export function chapterForImportReviewEntry(
  index: ImportReviewChapterIndex,
  entryIndex: number,
): ImportReviewChapter | null {
  return (
    index.chapters.find((chapter) => chapter.entryIndex === entryIndex) ?? null
  );
}

/** Look up the original belt entry that owns a zero-based displayed row position. */
export function chapterForImportReviewRow(
  index: ImportReviewChapterIndex,
  rowIndex: number,
): ImportReviewChapter | null {
  if (
    !Number.isSafeInteger(rowIndex) ||
    rowIndex < 0 ||
    rowIndex >= index.totalRows
  ) {
    return null;
  }
  return (
    index.chapters.find(
      (chapter) =>
        rowIndex >= chapter.firstRowIndex && rowIndex <= chapter.lastRowIndex,
    ) ?? null
  );
}
