/** Read-only reverse lookup of import preview folders and their pinned commits. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type ImportFolderPinOccurrence = {
  /** One-based position in the original ImportRow array, including tool rows. */
  readonly rowNumber: number;
  readonly provider: string;
  readonly commit: string;
};

export type ImportFolderPinLookup = {
  readonly repo: string;
  readonly folder: string;
  /** Distinct full commit strings, in order of first appearance. */
  readonly commits: readonly string[];
  readonly hasMultipleCommits: boolean;
  /** True when this folder has multiple rows at least one of its commit pins. */
  readonly repeatedAtSameCommit: boolean;
  readonly occurrences: readonly ImportFolderPinOccurrence[];
};

type MutableFolderPin = {
  readonly repo: string;
  readonly folder: string;
  readonly commits: string[];
  readonly seenCommits: Set<string>;
  readonly commitCounts: Map<string, number>;
  readonly occurrences: ImportFolderPinOccurrence[];
};

/**
 * Index skill preview rows by exact repository and folder. Full commit strings
 * and every original row are retained; tool rows only affect row numbering.
 */
export function findImportFolderPinConflicts(
  rows: readonly ImportRow[],
): readonly ImportFolderPinLookup[] {
  const folders = new Map<string, Map<string, MutableFolderPin>>();

  for (const [index, row] of rows.entries()) {
    if (row.kind !== "skill") continue;
    let byFolder = folders.get(row.repo);
    if (byFolder === undefined) {
      byFolder = new Map();
      folders.set(row.repo, byFolder);
    }

    let pin = byFolder.get(row.path);
    if (pin === undefined) {
      pin = {
        repo: row.repo,
        folder: row.path,
        commits: [],
        seenCommits: new Set(),
        commitCounts: new Map(),
        occurrences: [],
      };
      byFolder.set(row.path, pin);
    }
    if (!pin.seenCommits.has(row.commit)) {
      pin.seenCommits.add(row.commit);
      pin.commits.push(row.commit);
    }
    pin.commitCounts.set(
      row.commit,
      (pin.commitCounts.get(row.commit) ?? 0) + 1,
    );
    pin.occurrences.push(
      Object.freeze({
        rowNumber: index + 1,
        provider: row.provider,
        commit: row.commit,
      }),
    );
  }

  return Object.freeze(
    [...folders.values()].flatMap((byFolder) =>
      [...byFolder.values()].map((pin) =>
        Object.freeze({
          repo: pin.repo,
          folder: pin.folder,
          commits: Object.freeze([...pin.commits]),
          hasMultipleCommits: pin.commits.length > 1,
          repeatedAtSameCommit: [...pin.commitCounts.values()].some(
            (count) => count > 1,
          ),
          occurrences: Object.freeze([...pin.occurrences]),
        }),
      ),
    ),
  );
}

function conflictNode(conflict: ImportFolderPinLookup): ViewNode {
  return el(
    "li",
    {},
    el("p", {}, "Folder: ", el("code", {}, conflict.folder)),
    el("p", {}, "Repository: ", el("code", {}, conflict.repo)),
    el(
      "ul",
      {},
      ...conflict.occurrences.map((occurrence) =>
        el(
          "li",
          {},
          `Row ${occurrence.rowNumber}: `,
          el("strong", {}, occurrence.provider),
          " — commit ",
          el("code", {}, occurrence.commit),
        ),
      ),
    ),
  );
}

/** Highlight exact folders named at more than one commit, without choosing one. */
export function importFolderPinConflictsSection(
  rows: readonly ImportRow[],
): ViewElement | null {
  const conflicts = findImportFolderPinConflicts(rows).filter(
    (folder) => folder.hasMultipleCommits,
  );
  if (conflicts.length === 0) return null;

  return el(
    "section",
    { class: "highlight" },
    el("h2", {}, "Folder appears at multiple commits"),
    el(
      "p",
      {},
      "Each listed folder has more than one distinct pin. Repeated rows at one pin are shown alongside the other rows; no revision is selected.",
    ),
    el("ul", {}, ...conflicts.map(conflictNode)),
  );
}
