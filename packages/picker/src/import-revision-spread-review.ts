/**
 * Read-only explanation of how an edit splits folders from one repository
 * across several commits, brings them back together, or redistributes them.
 * Composes groupImportRepositoryRevisions with compareImportPreviews without
 * fetching links, storing belts, downloading items, or changing approval state.
 */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  groupImportRepositoryRevisions,
  type ImportRepositoryRevision,
  type ImportRepositoryRevisionGroup,
} from "./import-repository-revision-spread.ts";
import {
  compareImportPreviews,
  importPreviewBinding,
  importRevisionReviewView,
  readImportRevisionReviewAction,
  type ImportRevisionComparison,
  type ImportRevisionReviewOptions,
} from "./import-revision-review.ts";
import type {
  ImportPreviewResult,
  ImportReviewActionResult,
} from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ImportRevisionSpreadStatus =
  "split" | "consolidated" | "redistributed" | "changed" | "unchanged";

export type ImportRevisionMovedFolder = {
  readonly folder: string;
  readonly name: string;
  readonly previousCommit: string;
  readonly currentCommit: string;
};

export type ImportRevisionFolderChange = {
  readonly folder: string;
  readonly name: string;
  readonly commit: string;
};

export type ImportRevisionSiblingPin = {
  readonly folder: string;
  readonly name: string;
  readonly commit: string;
  readonly pinnedElsewhere: boolean;
};

export type ImportRepositorySpreadChange = {
  readonly repository: string;
  readonly status: ImportRevisionSpreadStatus;
  readonly previousCommitCount: number;
  readonly currentCommitCount: number;
  readonly previousRevisions: readonly ImportRepositoryRevision[];
  readonly currentRevisions: readonly ImportRepositoryRevision[];
  readonly movedFolders: readonly ImportRevisionMovedFolder[];
  readonly addedFolders: readonly ImportRevisionFolderChange[];
  readonly removedFolders: readonly ImportRevisionFolderChange[];
  readonly unchangedSiblings: readonly ImportRevisionSiblingPin[];
};

export type ImportRevisionSpreadComparison = {
  readonly comparison: ImportRevisionComparison;
  readonly previousGroups: readonly ImportRepositoryRevisionGroup[];
  readonly currentGroups: readonly ImportRepositoryRevisionGroup[];
  readonly repositories: readonly ImportRepositorySpreadChange[];
  readonly splitCount: number;
  readonly consolidatedCount: number;
  readonly redistributedCount: number;
  readonly hasSpreadChanges: boolean;
  readonly hasRepositoryChanges: boolean;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function revisionMapByRepo(
  groups: readonly ImportRepositoryRevisionGroup[],
): Map<string, readonly ImportRepositoryRevision[]> {
  const map = new Map<string, readonly ImportRepositoryRevision[]>();
  for (const group of groups) {
    map.set(group.repository, group.revisions);
  }
  return map;
}

function skillFolderDistributionKey(
  row: Extract<ImportRow, { kind: "skill" }>,
): string {
  return JSON.stringify([row.repo, row.path]);
}

function unchangedSiblingsForRepo(
  repo: string,
  currentRows: readonly ImportRow[],
  changedKeys: ReadonlySet<string>,
  movedNewCommits: ReadonlySet<string>,
): readonly ImportRevisionSiblingPin[] {
  const seen = new Set<string>();
  const siblings: ImportRevisionSiblingPin[] = [];

  for (const row of currentRows) {
    if (row.kind !== "skill" || row.repo !== repo) continue;
    const key = skillFolderDistributionKey(row);
    if (changedKeys.has(key)) continue;
    const dedupeKey = JSON.stringify([row.path, row.name, row.commit]);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    siblings.push(
      Object.freeze({
        folder: row.path,
        name: row.name,
        commit: row.commit,
        pinnedElsewhere:
          movedNewCommits.size > 0 && !movedNewCommits.has(row.commit),
      }),
    );
  }

  siblings.sort(
    (a, b) =>
      compareCodeUnits(a.folder, b.folder) ||
      compareCodeUnits(a.name, b.name) ||
      compareCodeUnits(a.commit, b.commit),
  );
  return Object.freeze(siblings);
}

function classifyRepositoryStatus(
  previousCommitCount: number,
  currentCommitCount: number,
  hasFolderChanges: boolean,
): ImportRevisionSpreadStatus {
  if (!hasFolderChanges) return "unchanged";
  if (previousCommitCount === 0 || currentCommitCount === 0) return "changed";
  if (currentCommitCount > previousCommitCount) return "split";
  if (currentCommitCount < previousCommitCount) return "consolidated";
  return "redistributed";
}

/**
 * Compare repository revision spread between two import previews by composing
 * groupImportRepositoryRevisions with compareImportPreviews.
 */
export function compareImportRevisionSpread(
  previous: ImportPreviewResult,
  current: ImportPreviewResult,
): ImportRevisionSpreadComparison {
  const comparison = compareImportPreviews(previous, current);
  const previousGroups = groupImportRepositoryRevisions(previous.rows);
  const currentGroups = groupImportRepositoryRevisions(current.rows);

  const prevByRepo = revisionMapByRepo(previousGroups);
  const currByRepo = revisionMapByRepo(currentGroups);
  const allRepos = Array.from(
    new Set([...prevByRepo.keys(), ...currByRepo.keys()]),
  ).sort(compareCodeUnits);

  const repositories: ImportRepositorySpreadChange[] = [];
  let splitCount = 0;
  let consolidatedCount = 0;
  let redistributedCount = 0;

  for (const repository of allRepos) {
    const previousRevisions = prevByRepo.get(repository) ?? Object.freeze([]);
    const currentRevisions = currByRepo.get(repository) ?? Object.freeze([]);

    const movedFolders: ImportRevisionMovedFolder[] = [];
    const addedFolders: ImportRevisionFolderChange[] = [];
    const removedFolders: ImportRevisionFolderChange[] = [];
    const changedKeys = new Set<string>();
    const movedNewCommits = new Set<string>();

    for (const diff of comparison.revised) {
      if (diff.previous?.kind !== "skill" || diff.current?.kind !== "skill") {
        continue;
      }
      if (diff.current.repo !== repository) continue;
      if (diff.previous.commit === diff.current.commit) continue;
      movedFolders.push(
        Object.freeze({
          folder: diff.current.path,
          name: diff.current.name,
          previousCommit: diff.previous.commit,
          currentCommit: diff.current.commit,
        }),
      );
      changedKeys.add(skillFolderDistributionKey(diff.current));
      movedNewCommits.add(diff.current.commit);
    }

    for (const diff of comparison.added) {
      if (diff.current?.kind !== "skill") continue;
      if (diff.current.repo !== repository) continue;
      addedFolders.push(
        Object.freeze({
          folder: diff.current.path,
          name: diff.current.name,
          commit: diff.current.commit,
        }),
      );
      changedKeys.add(skillFolderDistributionKey(diff.current));
    }

    for (const diff of comparison.removed) {
      if (diff.previous?.kind !== "skill") continue;
      if (diff.previous.repo !== repository) continue;
      removedFolders.push(
        Object.freeze({
          folder: diff.previous.path,
          name: diff.previous.name,
          commit: diff.previous.commit,
        }),
      );
      changedKeys.add(skillFolderDistributionKey(diff.previous));
    }

    movedFolders.sort(
      (a, b) =>
        compareCodeUnits(a.folder, b.folder) ||
        compareCodeUnits(a.name, b.name) ||
        compareCodeUnits(a.previousCommit, b.previousCommit) ||
        compareCodeUnits(a.currentCommit, b.currentCommit),
    );
    addedFolders.sort(
      (a, b) =>
        compareCodeUnits(a.folder, b.folder) ||
        compareCodeUnits(a.name, b.name) ||
        compareCodeUnits(a.commit, b.commit),
    );
    removedFolders.sort(
      (a, b) =>
        compareCodeUnits(a.folder, b.folder) ||
        compareCodeUnits(a.name, b.name) ||
        compareCodeUnits(a.commit, b.commit),
    );

    const hasFolderChanges =
      movedFolders.length > 0 ||
      addedFolders.length > 0 ||
      removedFolders.length > 0;
    const status = classifyRepositoryStatus(
      previousRevisions.length,
      currentRevisions.length,
      hasFolderChanges,
    );

    if (status === "split") splitCount += 1;
    if (status === "consolidated") consolidatedCount += 1;
    if (status === "redistributed") redistributedCount += 1;

    const unchangedSiblings = unchangedSiblingsForRepo(
      repository,
      current.rows,
      changedKeys,
      movedNewCommits,
    );

    repositories.push(
      Object.freeze({
        repository,
        status,
        previousCommitCount: previousRevisions.length,
        currentCommitCount: currentRevisions.length,
        previousRevisions,
        currentRevisions,
        movedFolders: Object.freeze(movedFolders),
        addedFolders: Object.freeze(addedFolders),
        removedFolders: Object.freeze(removedFolders),
        unchangedSiblings,
      }),
    );
  }

  const hasSpreadChanges =
    splitCount > 0 || consolidatedCount > 0 || redistributedCount > 0;
  const hasRepositoryChanges = repositories.some(
    (entry) => entry.status !== "unchanged",
  );

  return Object.freeze({
    comparison,
    previousGroups,
    currentGroups,
    repositories: Object.freeze(repositories),
    splitCount,
    consolidatedCount,
    redistributedCount,
    hasSpreadChanges,
    hasRepositoryChanges,
  });
}

function describeCauses(entry: ImportRepositorySpreadChange): string {
  const parts: string[] = [];
  if (entry.movedFolders.length > 0) {
    parts.push(
      `${pluralize(entry.movedFolders.length, "folder revision", "folder revisions")}`,
    );
  }
  if (entry.addedFolders.length > 0) {
    parts.push(
      `${pluralize(entry.addedFolders.length, "added folder", "added folders")}`,
    );
  }
  if (entry.removedFolders.length > 0) {
    parts.push(
      `${pluralize(entry.removedFolders.length, "removed folder", "removed folders")}`,
    );
  }
  return parts.join(", ");
}

function describeRepositoryStatus(entry: ImportRepositorySpreadChange): string {
  const causes = describeCauses(entry);
  const commitCounts = `${pluralize(entry.previousCommitCount, "commit", "commits")} before, ${pluralize(entry.currentCommitCount, "commit", "commits")} now`;

  switch (entry.status) {
    case "split":
      return `Split across more commits (${commitCounts}) from ${causes}.`;
    case "consolidated":
      return `Brought back together across fewer commits (${commitCounts}) from ${causes}.`;
    case "redistributed":
      return `Same commit count (${commitCounts}), but the folder distribution changed from ${causes}.`;
    case "changed":
      return entry.previousCommitCount === 0
        ? `Added repository (${pluralize(entry.currentCommitCount, "commit", "commits")}) from ${causes}.`
        : `Removed repository (had ${pluralize(entry.previousCommitCount, "commit", "commits")}) from ${causes}.`;
    case "unchanged":
      return `No revision spread change (${pluralize(entry.currentCommitCount, "commit", "commits")}).`;
  }
}

function spreadSummarySentence(spread: ImportRevisionSpreadComparison): string {
  if (spread.repositories.length === 0) {
    return "No skill repositories to compare for revision spread.";
  }
  if (!spread.hasRepositoryChanges) {
    return "No repository revision spread changes.";
  }
  const parts: string[] = [];
  if (spread.splitCount > 0) {
    parts.push(`${spread.splitCount} split`);
  }
  if (spread.consolidatedCount > 0) {
    parts.push(`${spread.consolidatedCount} consolidated`);
  }
  if (spread.redistributedCount > 0) {
    parts.push(`${spread.redistributedCount} redistributed`);
  }
  const otherChanged = spread.repositories.filter(
    (entry) => entry.status === "changed",
  ).length;
  if (otherChanged > 0) {
    parts.push(`${otherChanged} added or removed`);
  }
  return `Repository revision spread: ${parts.join(", ")}.`;
}

function renderMovedFolders(
  movedFolders: readonly ImportRevisionMovedFolder[],
): ViewNode[] {
  if (movedFolders.length === 0) return [];
  return [
    el("h5", {}, `Revised folders (${movedFolders.length})`),
    el(
      "ul",
      {},
      ...movedFolders.map((item) =>
        el(
          "li",
          {},
          el("code", {}, cleanText(item.folder)),
          ` (${cleanText(item.name)}): `,
          "previous commit ",
          el("code", {}, cleanText(item.previousCommit)),
          ", current commit ",
          el("code", {}, cleanText(item.currentCommit)),
          ".",
        ),
      ),
    ),
  ];
}

function renderFolderChanges(
  heading: string,
  label: string,
  items: readonly ImportRevisionFolderChange[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("h5", {}, `${heading} (${items.length})`),
    el(
      "ul",
      {},
      ...items.map((item) =>
        el(
          "li",
          {},
          el("code", {}, cleanText(item.folder)),
          ` (${cleanText(item.name)}): `,
          `${label} `,
          el("code", {}, cleanText(item.commit)),
          ".",
        ),
      ),
    ),
  ];
}

function renderUnchangedSiblings(
  siblings: readonly ImportRevisionSiblingPin[],
): ViewNode[] {
  if (siblings.length === 0) return [];
  const pinnedElsewhere = siblings.filter((item) => item.pinnedElsewhere);
  const pinnedTogether = siblings.filter((item) => !item.pinnedElsewhere);

  const nodes: ViewNode[] = [];
  if (pinnedElsewhere.length > 0) {
    nodes.push(
      el(
        "h5",
        {},
        `Unchanged siblings still pinned elsewhere (${pinnedElsewhere.length})`,
      ),
      el(
        "ul",
        {},
        ...pinnedElsewhere.map((item) =>
          el(
            "li",
            {},
            el("code", {}, cleanText(item.folder)),
            ` (${cleanText(item.name)}): remains pinned at `,
            el("code", {}, cleanText(item.commit)),
            ".",
          ),
        ),
      ),
    );
  }
  if (pinnedTogether.length > 0) {
    nodes.push(
      el("h5", {}, `Unchanged siblings (${pinnedTogether.length})`),
      el(
        "ul",
        {},
        ...pinnedTogether.map((item) =>
          el(
            "li",
            {},
            el("code", {}, cleanText(item.folder)),
            ` (${cleanText(item.name)}): remains at `,
            el("code", {}, cleanText(item.commit)),
            ".",
          ),
        ),
      ),
    );
  }
  return nodes;
}

function renderRepositoryEntry(entry: ImportRepositorySpreadChange): ViewNode {
  const details: ViewNode[] = [
    el("h4", {}, el("code", {}, cleanText(entry.repository))),
    el("p", {}, describeRepositoryStatus(entry)),
  ];

  if (entry.status !== "unchanged") {
    details.push(
      ...renderMovedFolders(entry.movedFolders),
      ...renderFolderChanges(
        "Added folders (not revisions)",
        "added at commit",
        entry.addedFolders,
      ),
      ...renderFolderChanges(
        "Removed folders (not revisions)",
        "removed from commit",
        entry.removedFolders,
      ),
      ...renderUnchangedSiblings(entry.unchangedSiblings),
    );
  }

  return el("li", {}, ...details);
}

/**
 * Render a strictly read-only section explaining repository revision spread
 * changes between two import previews. Contains no forms, buttons, or inputs.
 */
export function importRevisionSpreadSection(
  spread: ImportRevisionSpreadComparison,
): ViewElement | null {
  if (spread.repositories.length === 0) return null;

  return el(
    "section",
    { "aria-label": "Repository revision spread changes" },
    el("h3", {}, "Repository revision spread changes"),
    el("p", {}, spreadSummarySentence(spread)),
    el("ul", {}, ...spread.repositories.map(renderRepositoryEntry)),
    el(
      "p",
      {},
      "This summary is read-only. All pins remain unchanged until you review the full list.",
    ),
  );
}

function insertSpreadSection(
  body: readonly ViewNode[],
  section: ViewElement,
): ViewNode[] {
  const next = [...body];
  const afterComparison = next.findIndex(
    (node) =>
      typeof node !== "string" &&
      node.tag === "section" &&
      node.attrs["aria-label"] === "Changes from previous preview",
  );
  if (afterComparison !== -1) {
    next.splice(afterComparison + 1, 0, section);
    return next;
  }

  const insertAt = next.findIndex(
    (node) =>
      typeof node !== "string" &&
      (node.tag === "h3" ||
        node.tag === "form" ||
        (node.tag === "p" &&
          node.children.length === 1 &&
          node.children[0] === "No items listed in this belt.")),
  );
  if (insertAt === -1) {
    next.push(section);
  } else {
    next.splice(insertAt, 0, section);
  }
  return next;
}

/**
 * Compose the full import revision review with the repository revision spread
 * explanation. Preserves the full skill and server preview and its current
 * continue and cancel actions.
 */
export function importRevisionSpreadReviewView(
  current: ImportResult,
  options?: ImportRevisionReviewOptions,
): PickerView {
  const base = importRevisionReviewView(current, options);
  const previous = options?.previous;
  if (
    current.status !== "preview" ||
    previous === undefined ||
    previous === null
  ) {
    return base;
  }

  const spread = compareImportRevisionSpread(previous, current);
  const section = importRevisionSpreadSection(spread);
  if (section === null) {
    return base;
  }

  const summary = spreadSummarySentence(spread);
  const announcementParts = [base.announcement, summary].filter(
    (part): part is string => part !== null && part.length > 0,
  );

  return {
    title: base.title,
    body: insertSpreadSection(base.body, section),
    announcement: announcementParts.join(" "),
  };
}

/**
 * Validate a cancel or continue submission against the current preview binding,
 * preserving the revision spread explanation on refresh or cancel.
 */
export function readImportRevisionSpreadReviewAction(
  values: ActionValues,
  current: ImportResult,
  options?: ImportRevisionReviewOptions,
): ImportReviewActionResult {
  const result = readImportRevisionReviewAction(values, current, options);
  if (result.status === "continue") {
    return result;
  }
  const previous = options?.previous;
  if (
    current.status !== "preview" ||
    previous === undefined ||
    previous === null
  ) {
    return result;
  }
  return {
    ...result,
    view: importRevisionSpreadReviewView(current, {
      ...options,
      notice: result.message,
    }),
  };
}

export { importPreviewBinding };
