/**
 * Read-only view joining import-review-item-locator with
 * import-repository-revision-spread against the complete bound preview.
 */

import {
  groupImportRepositoryRevisions,
  type ImportRepositoryRevision,
  type ImportRepositoryRevisionGroup,
} from "./import-repository-revision-spread.ts";
import {
  IMPORT_REVIEW_LOCATE_ACTION,
  IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
  importReviewItemLocatorView,
  readImportReviewItemLocatorAction,
  syncImportReviewItemLocator,
  type ImportReviewItemLocatorState,
  type ImportReviewItemMatch,
} from "./import-review-item-locator.ts";
import {
  importPreviewBinding,
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export {
  IMPORT_REVIEW_LOCATE_ACTION,
  IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
};

export type ImportMatchRepositorySpread = {
  readonly repository: string;
  readonly revisionCount: number;
  /** True when the repository appears at two or more full commits in the complete preview. */
  readonly hasDisagreement: boolean;
  /** Full commit IDs present across the complete preview for this repository. */
  readonly commits: readonly string[];
  /** All revisions for this repository in preview order, including rows outside the search filter. */
  readonly revisions: readonly ImportRepositoryRevision[];
  /** One-based preview row positions for this repository outside the current search matches. */
  readonly unmatchedRowPositions: readonly number[];
};

export type ImportFindVersionSpreadMatch = {
  readonly rowIndex: number;
  readonly rowPosition: number;
  readonly row: ImportReviewItemMatch["row"];
  readonly matchedFields: ImportReviewItemMatch["matchedFields"];
  /** Spread for the matched skill's repository across the complete preview; null for tool rows. */
  readonly repositorySpread: ImportMatchRepositorySpread | null;
  /** Other full commits for the same repository elsewhere in the complete preview. */
  readonly otherCommits: readonly string[];
};

export type ImportFindVersionSpreadReport = {
  readonly previewId: string;
  readonly query: string;
  readonly isFiltered: boolean;
  readonly totalRows: number;
  readonly activeMatchIndex: number | null;
  readonly activeMatch: ImportFindVersionSpreadMatch | null;
  readonly matches: readonly ImportFindVersionSpreadMatch[];
  /** Unique matched repositories that occur at multiple commits in the complete preview. */
  readonly spreadRepositories: readonly ImportMatchRepositorySpread[];
  readonly hasDisagreement: boolean;
  /** Navigation never downloads, saves, trusts, or approves items. */
  readonly approval: "none";
};

export type ImportFindVersionSpreadActionResult =
  | {
      readonly status: "updated";
      readonly reset: boolean;
      readonly state: ImportReviewItemLocatorState;
      readonly report: ImportFindVersionSpreadReport;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly reset: boolean;
      readonly state: ImportReviewItemLocatorState;
      readonly report: ImportFindVersionSpreadReport;
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-action" | "stale-preview-binding";
      readonly reset: boolean;
      readonly message: string;
      readonly state: ImportReviewItemLocatorState;
      readonly report: ImportFindVersionSpreadReport;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function buildRepositorySpread(
  group: ImportRepositoryRevisionGroup,
  matchedPositions: ReadonlySet<number>,
): ImportMatchRepositorySpread {
  const commits = Object.freeze(group.revisions.map((rev) => rev.commit));
  const unmatchedRowPositions: number[] = [];
  for (const revision of group.revisions) {
    for (const occurrence of revision.occurrences) {
      if (!matchedPositions.has(occurrence.rowPosition)) {
        unmatchedRowPositions.push(occurrence.rowPosition);
      }
    }
  }
  unmatchedRowPositions.sort((a, b) => a - b);

  return Object.freeze({
    repository: group.repository,
    revisionCount: group.revisions.length,
    hasDisagreement: group.revisions.length > 1,
    commits,
    revisions: group.revisions,
    unmatchedRowPositions: Object.freeze(unmatchedRowPositions),
  });
}

/**
 * Join locator matches against repository revision spread computed over the
 * complete bound preview. If the locator binding is stale, returns an
 * unfiltered report bound to the current preview.
 */
export function inspectImportFindVersionSpread(
  preview: ImportPreviewResult,
  state: ImportReviewItemLocatorState,
): ImportFindVersionSpreadReport {
  const synced = syncImportReviewItemLocator(state, preview);
  const current = synced.state;
  const previewId = importPreviewBinding(preview);

  if (synced.reset || !current.isFiltered) {
    return Object.freeze({
      previewId,
      query: current.query,
      isFiltered: false,
      totalRows: preview.rows.length,
      activeMatchIndex: null,
      activeMatch: null,
      matches: Object.freeze([]),
      spreadRepositories: Object.freeze([]),
      hasDisagreement: false,
      approval: "none",
    });
  }

  const groups = groupImportRepositoryRevisions(preview.rows);
  const groupsByRepo = new Map<string, ImportRepositoryRevisionGroup>();
  for (const group of groups) {
    groupsByRepo.set(group.repository, group);
  }

  const matchedPositions = new Set<number>(
    current.matches.map((match) => match.rowPosition),
  );
  const spreadByRepo = new Map<string, ImportMatchRepositorySpread>();
  const spreadRepositories: ImportMatchRepositorySpread[] = [];
  const seenSpreadRepos = new Set<string>();

  const matches: ImportFindVersionSpreadMatch[] = current.matches.map(
    (match) => {
      if (match.row.kind !== "skill") {
        return Object.freeze({
          rowIndex: match.rowIndex,
          rowPosition: match.rowPosition,
          row: match.row,
          matchedFields: match.matchedFields,
          repositorySpread: null,
          otherCommits: Object.freeze([]),
        });
      }

      const repo = match.row.repo;
      let spread = spreadByRepo.get(repo);
      if (spread === undefined) {
        const group = groupsByRepo.get(repo);
        if (group !== undefined) {
          spread = buildRepositorySpread(group, matchedPositions);
          spreadByRepo.set(repo, spread);
        }
      }

      if (spread !== undefined && spread.hasDisagreement) {
        if (!seenSpreadRepos.has(repo)) {
          seenSpreadRepos.add(repo);
          spreadRepositories.push(spread);
        }
      }

      const rowCommit = match.row.commit;
      const otherCommits =
        spread === undefined
          ? []
          : spread.commits.filter((commit) => commit !== rowCommit);

      return Object.freeze({
        rowIndex: match.rowIndex,
        rowPosition: match.rowPosition,
        row: match.row,
        matchedFields: match.matchedFields,
        repositorySpread: spread ?? null,
        otherCommits: Object.freeze(otherCommits),
      });
    },
  );

  const activeMatchIndex =
    matches.length > 0 ? (current.activeMatchIndex ?? 0) : null;
  const activeMatch =
    activeMatchIndex !== null ? (matches[activeMatchIndex] ?? null) : null;

  return Object.freeze({
    previewId,
    query: current.query,
    isFiltered: true,
    totalRows: current.totalRows,
    activeMatchIndex,
    activeMatch,
    matches: Object.freeze(matches),
    spreadRepositories: Object.freeze(spreadRepositories),
    hasDisagreement: spreadRepositories.length > 0,
    approval: "none",
  });
}

function renderRevisionOccurrenceList(
  revision: ImportRepositoryRevision,
  matchedPositions: ReadonlySet<number>,
  activeRowPosition: number | null,
): ViewElement {
  return el(
    "li",
    {},
    el("p", {}, "Commit: ", el("code", {}, cleanText(revision.commit))),
    el(
      "p",
      {},
      "Folders: ",
      ...revision.folders.flatMap((folder, index) =>
        index === 0
          ? [el("code", {}, cleanText(folder))]
          : [", ", el("code", {}, cleanText(folder))],
      ),
      ".",
    ),
    el(
      "ul",
      {},
      ...revision.occurrences.map((occurrence) => {
        const labels: string[] = [];
        if (occurrence.rowPosition === activeRowPosition) {
          labels.push("current match");
        } else if (matchedPositions.has(occurrence.rowPosition)) {
          labels.push("in current search");
        } else {
          labels.push("outside current search");
        }
        return el(
          "li",
          {},
          `Preview row ${occurrence.rowPosition} (${labels.join(", ")}): `,
          el("code", {}, cleanText(occurrence.folder)),
        );
      }),
    ),
  );
}

function renderSpreadWarningSection(
  report: ImportFindVersionSpreadReport,
): ViewElement | null {
  if (!report.isFiltered || !report.hasDisagreement) return null;

  const matchedPositions = new Set<number>(
    report.matches.map((match) => match.rowPosition),
  );
  const activeRowPosition = report.activeMatch?.rowPosition ?? null;

  return el(
    "section",
    { "aria-label": "Repository revision spread warning" },
    el("h3", {}, "Repository revision spread warning"),
    el(
      "p",
      {},
      "Checked against the complete preview file, including rows outside the current search. All pins remain unchanged.",
    ),
    ...report.spreadRepositories.map((spread) => {
      const outsideNote =
        spread.unmatchedRowPositions.length > 0
          ? ` Also appears outside this search at preview ${spread.unmatchedRowPositions.length === 1 ? "row" : "rows"} ${spread.unmatchedRowPositions.join(", ")}.`
          : "";
      return el(
        "section",
        {},
        el("h4", {}, el("code", {}, cleanText(spread.repository))),
        el(
          "p",
          {},
          `Warning: ${cleanText(spread.repository)} occurs at ${spread.revisionCount} different commits in this preview.${outsideNote}`,
        ),
        el(
          "ul",
          {},
          ...spread.revisions.map((revision) =>
            renderRevisionOccurrenceList(
              revision,
              matchedPositions,
              activeRowPosition,
            ),
          ),
        ),
      );
    }),
  );
}

function renderActiveMatchStatus(
  report: ImportFindVersionSpreadReport,
): ViewElement | null {
  const active = report.activeMatch;
  if (active === null) return null;

  if (active.row.kind !== "skill") {
    return el(
      "p",
      {},
      `Current match (row ${active.rowPosition}) is a tool on server `,
      el("code", {}, cleanText(active.row.server)),
      ". Repository revision spread applies to skill entries.",
    );
  }

  const spread = active.repositorySpread;
  if (spread === null || !spread.hasDisagreement) {
    return el(
      "p",
      {},
      `Current match (row ${active.rowPosition}): `,
      el("code", {}, cleanText(active.row.repo)),
      " uses 1 commit in the complete preview: ",
      el("code", {}, cleanText(active.row.commit)),
      ".",
    );
  }

  return el(
    "p",
    {},
    `Warning for current match (row ${active.rowPosition}): `,
    el("code", {}, cleanText(active.row.repo)),
    ` occurs at ${spread.revisionCount} different commits across the complete preview (`,
    ...active.otherCommits.flatMap((commit, index) =>
      index === 0
        ? ["other commit: ", el("code", {}, cleanText(commit))]
        : [", ", el("code", {}, cleanText(commit))],
    ),
    ").",
  );
}

function buildAnnouncement(
  baseAnnouncement: string | null,
  report: ImportFindVersionSpreadReport,
): string | null {
  if (!report.isFiltered || report.activeMatch === null) {
    return baseAnnouncement;
  }

  const prefix = baseAnnouncement === null ? "" : `${baseAnnouncement} `;
  const active = report.activeMatch;

  if (active.row.kind === "skill") {
    const spread = active.repositorySpread;
    if (spread !== null && spread.hasDisagreement) {
      return `${prefix}Warning: ${cleanText(active.row.repo)} occurs at ${spread.revisionCount} different commits in this preview.`;
    }
    return `${prefix}${cleanText(active.row.repo)} uses 1 commit in this preview.`;
  }

  if (report.hasDisagreement) {
    const count = report.spreadRepositories.length;
    return `${prefix}Active item is a tool; ${count} matched ${count === 1 ? "repository has" : "repositories have"} multiple commits in this preview.`;
  }

  return baseAnnouncement;
}

/**
 * Render the locator view enriched with complete-preview repository revision
 * spread warnings while keeping all filtered-subset safety guarantees.
 */
export function importFindVersionSpreadView(
  preview: ImportPreviewResult,
  state: ImportReviewItemLocatorState,
  options?: ImportReviewScreenOptions,
): PickerView {
  const baseView = importReviewItemLocatorView(preview, state, options);
  const report = inspectImportFindVersionSpread(preview, state);
  if (!report.isFiltered) {
    return baseView;
  }

  const extraNodes: ViewNode[] = [];
  const activeStatus = renderActiveMatchStatus(report);
  if (activeStatus !== null) extraNodes.push(activeStatus);
  const warningSection = renderSpreadWarningSection(report);
  if (warningSection !== null) extraNodes.push(warningSection);

  const body = [...baseView.body];
  if (extraNodes.length > 0) {
    const clearFormIndex = body.findIndex(
      (node) =>
        typeof node !== "string" &&
        node.tag === "form" &&
        node.children.some(
          (child) =>
            typeof child !== "string" &&
            child.tag === "input" &&
            child.attrs.name === "action" &&
            child.attrs.value === IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
        ),
    );
    const insertAt = clearFormIndex === -1 ? body.length : clearFormIndex;
    body.splice(insertAt, 0, ...extraNodes);
  }

  return {
    title: baseView.title,
    body,
    announcement: buildAnnouncement(baseView.announcement, report),
  };
}

/**
 * Handle locator actions and return the updated state, spread report, and view
 * without allowing continuation from a filtered subset or stale preview.
 */
export function readImportFindVersionSpreadAction(
  values: ActionValues,
  state: ImportReviewItemLocatorState,
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): ImportFindVersionSpreadActionResult {
  const result = readImportReviewItemLocatorAction(
    values,
    state,
    preview,
    options,
  );
  const report = inspectImportFindVersionSpread(preview, result.state);

  if (result.status === "returned") {
    return {
      status: "returned",
      reset: result.reset,
      state: result.state,
      report,
      view: importReviewView(preview, options),
    };
  }

  if (result.status === "refreshed") {
    const view =
      result.reason === "stale-preview-binding"
        ? result.view
        : importFindVersionSpreadView(preview, result.state, {
            ...options,
            notice: result.message,
          });
    return {
      status: "refreshed",
      reason: result.reason,
      reset: result.reset,
      message: result.message,
      state: result.state,
      report,
      view,
    };
  }

  return {
    status: "updated",
    reset: result.reset,
    state: result.state,
    report,
    view: importFindVersionSpreadView(preview, result.state, options),
  };
}
