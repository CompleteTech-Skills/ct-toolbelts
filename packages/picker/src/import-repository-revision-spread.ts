/** Read-only repository and commit grouping for existing import preview rows. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type ImportRevisionOccurrence = {
  /** One-based position in the original ImportRow array, including tool rows. */
  readonly rowPosition: number;
  readonly folder: string;
};

export type ImportRepositoryRevision = {
  readonly commit: string;
  readonly folders: readonly string[];
  readonly occurrences: readonly ImportRevisionOccurrence[];
};

export type ImportRepositoryRevisionGroup = {
  readonly repository: string;
  readonly revisions: readonly ImportRepositoryRevision[];
};

type MutableRevision = {
  readonly commit: string;
  readonly folders: string[];
  readonly occurrences: ImportRevisionOccurrence[];
  readonly seenFolders: Set<string>;
};

/** Group skill rows by their canonical repository and exact full commit ID. */
export function groupImportRepositoryRevisions(
  rows: readonly ImportRow[],
): readonly ImportRepositoryRevisionGroup[] {
  const repositories = new Map<string, Map<string, MutableRevision>>();

  for (const [index, row] of rows.entries()) {
    if (row.kind !== "skill") continue;

    let revisions = repositories.get(row.repo);
    if (revisions === undefined) {
      revisions = new Map();
      repositories.set(row.repo, revisions);
    }

    let revision = revisions.get(row.commit);
    if (revision === undefined) {
      revision = {
        commit: row.commit,
        folders: [],
        occurrences: [],
        seenFolders: new Set(),
      };
      revisions.set(row.commit, revision);
    }

    if (!revision.seenFolders.has(row.path)) {
      revision.folders.push(row.path);
      revision.seenFolders.add(row.path);
    }
    revision.occurrences.push(
      Object.freeze({ rowPosition: index + 1, folder: row.path }),
    );
  }

  return Object.freeze(
    [...repositories].map(([repository, revisions]) =>
      Object.freeze({
        repository,
        revisions: Object.freeze(
          [...revisions.values()].map((revision) =>
            Object.freeze({
              commit: revision.commit,
              folders: Object.freeze([...revision.folders]),
              occurrences: Object.freeze([...revision.occurrences]),
            }),
          ),
        ),
      }),
    ),
  );
}

function revisionNode(revision: ImportRepositoryRevision): ViewNode {
  return el(
    "li",
    {},
    el("p", {}, "Commit: ", el("code", {}, revision.commit)),
    el(
      "p",
      {},
      "Affected folders: ",
      ...revision.folders.flatMap((folder, index) =>
        index === 0 ? [el("code", {}, folder)] : [", ", el("code", {}, folder)],
      ),
      ".",
    ),
    el(
      "ul",
      {},
      ...revision.occurrences.map((occurrence) =>
        el(
          "li",
          {},
          `Preview row ${occurrence.rowPosition}: `,
          el("code", {}, occurrence.folder),
        ),
      ),
    ),
  );
}

/** Render a passive summary; return null when there are no skill preview rows. */
export function importRepositoryRevisionSpreadSection(
  rows: readonly ImportRow[],
): ViewElement | null {
  const groups = groupImportRepositoryRevisions(rows);
  if (groups.length === 0) return null;

  return el(
    "section",
    {},
    el("h2", {}, "Repository revision spread"),
    el(
      "p",
      {},
      "Different commits are shown as information. All pins remain unchanged.",
    ),
    el(
      "ul",
      {},
      ...groups.map((group) =>
        el(
          "li",
          {},
          el("h3", {}, el("code", {}, group.repository)),
          el("ul", {}, ...group.revisions.map(revisionNode)),
        ),
      ),
    ),
  );
}
