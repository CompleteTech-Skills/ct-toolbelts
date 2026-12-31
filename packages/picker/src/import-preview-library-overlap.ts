import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import {
  projectImportRows,
  type ImportResult,
  type ImportRow,
} from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type LibraryMatch = Readonly<
  Pick<LibraryEntry, "id" | "origin" | "name" | "version">
> & {
  /** The skill commit or tool fingerprint recorded by this belt. */
  readonly pin: string;
};

export type LibraryOverlapRow = {
  readonly row: ImportRow;
  readonly exactMatches: readonly LibraryMatch[];
  readonly otherVersions: readonly LibraryMatch[];
};

export type ImportPreviewLibraryOverlap = {
  readonly previewId: string;
  readonly rows: readonly LibraryOverlapRow[];
  readonly unreadableCount: number;
};

function identity(row: ImportRow): string {
  return row.kind === "skill"
    ? JSON.stringify([row.kind, row.repo, row.path])
    : JSON.stringify([row.kind, row.server, row.address, row.tool]);
}

function pin(row: ImportRow): string {
  return row.kind === "skill" ? row.commit : row.fingerprint;
}

/** Compare only the supplied texts. A library reference says nothing about access or approval. */
export function projectImportPreviewLibraryOverlap(
  preview: ImportPreviewResult,
  entries: readonly LibraryEntry[],
): ImportPreviewLibraryOverlap {
  const rows = preview.rows.map((row) => ({
    row,
    exactMatches: new Array<LibraryMatch>(),
    otherVersions: new Array<LibraryMatch>(),
  }));
  // The belt reader enforces unique folders and unique tool names per server.
  const byIdentity = new Map(rows.map((item) => [identity(item.row), item]));
  let unreadableCount = 0;
  for (const { id, origin, name, version, text } of entries) {
    const parsed = readBelt(text, origin === "saved" ? "local" : "portable");
    if (
      !parsed.ok ||
      parsed.belt.name !== name ||
      parsed.belt.version !== version
    ) {
      unreadableCount++;
      continue;
    }
    for (const candidate of projectImportRows(parsed.belt)) {
      const item = byIdentity.get(identity(candidate));
      if (!item) continue;
      const match = { id, origin, name, version, pin: pin(candidate) };
      const group =
        match.pin === pin(item.row) ? item.exactMatches : item.otherVersions;
      group.push(match);
    }
  }
  return { previewId: importPreviewBinding(preview), rows, unreadableCount };
}

function matchCell(
  { exactMatches, otherVersions }: LibraryOverlapRow,
  emptyMessage: string,
): ViewElement {
  const details: ViewNode[] = [];
  const belt = (match: LibraryMatch) =>
    `${match.name} ${match.version} (${match.origin})`;
  if (exactMatches.length) {
    details.push(el("dt", {}, "Exact matches"));
    for (const match of exactMatches) details.push(el("dd", {}, belt(match)));
  }
  if (otherVersions.length) {
    details.push(el("dt", {}, "Other versions"));
    for (const match of otherVersions)
      details.push(el("dd", {}, belt(match), " — ", el("code", {}, match.pin)));
  }
  return el("td", {}, details.length ? el("dl", {}, ...details) : emptyMessage);
}

// The review renders one body row per preview row, in source order.
function annotateTable(
  table: ViewElement,
  cells: readonly ViewElement[],
): ViewElement {
  return {
    ...table,
    children: table.children.map((section) => {
      if (
        typeof section === "string" ||
        (section.tag !== "thead" && section.tag !== "tbody")
      )
        return section;
      return {
        ...section,
        children: section.children.map((tr, index) => {
          if (typeof tr === "string" || tr.tag !== "tr") return tr;
          const cell =
            section.tag === "thead"
              ? el("th", {}, "Library belts")
              : cells[index];
          return { ...tr, children: [...tr.children, cell] };
        }),
      };
    }),
  };
}

/** Add library references to the current review without changing its actions or preview binding. */
export function importPreviewLibraryOverlapView(
  result: ImportResult,
  entries: readonly LibraryEntry[],
  options?: ImportReviewScreenOptions,
): PickerView {
  const review = importReviewView(result, options);
  if (result.status !== "preview") return review;

  const { rows, unreadableCount } = projectImportPreviewLibraryOverlap(
    result,
    entries,
  );
  const emptyMessage =
    entries.length === unreadableCount
      ? "No comparison available."
      : "No match in the belts checked.";
  const cells = rows.map((row) => matchCell(row, emptyMessage));
  const notes: ViewNode[] = [];
  if (entries.length === 0) {
    notes.push(el("p", {}, "No library entries were supplied."));
  } else {
    notes.push(
      el(
        "p",
        {},
        "A library match does not grant approval. Review each item before continuing.",
      ),
    );
    if (unreadableCount > 0) {
      const count =
        unreadableCount === 1
          ? "1 library entry"
          : `${unreadableCount} library entries`;
      notes.push(el("p", {}, `${count} could not be compared.`));
    }
  }
  return {
    ...review,
    body: review.body.flatMap((node) =>
      typeof node !== "string" && node.tag === "table"
        ? [...notes, annotateTable(node, cells)]
        : [node],
    ),
  };
}
