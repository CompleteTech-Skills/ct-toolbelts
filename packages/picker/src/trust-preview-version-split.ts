/** Read-only grouping of trust coverage preview entries by repository and folder across versions. */

import type { TrustWarning } from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  previewTrustCoverage,
  type TrustCoverageEntry,
  type TrustCoverageListing,
  type TrustCoveragePreview,
  type TrustCoverageProviderIdentity,
} from "./trust-coverage-preview.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";

export type TrustVersionSplitRowStatus = "covered" | "paused" | "uncovered";

export type TrustVersionSplitRow = {
  readonly listingId: string;
  readonly status: TrustVersionSplitRowStatus;
  readonly entry: TrustCoverageEntry;
  readonly version: string;
  readonly sources: readonly string[];
  readonly matchedSources: readonly string[];
  readonly withinScope: boolean;
  readonly paused: boolean;
  readonly providerIdentity: TrustCoverageProviderIdentity;
};

export type TrustVersionSplitVersionSummary = {
  readonly version: string;
  readonly listingCount: number;
  readonly sharedCommit: boolean;
  readonly sources: readonly string[];
  readonly coveredListingIds: readonly string[];
  readonly pausedListingIds: readonly string[];
  readonly uncoveredListingIds: readonly string[];
  readonly coveredSources: readonly string[];
  readonly pausedSources: readonly string[];
  readonly uncoveredSources: readonly string[];
};

export type TrustVersionSplitSourceSummary = {
  readonly source: string;
  readonly versions: readonly string[];
  readonly coveredVersions: readonly string[];
  readonly pausedVersions: readonly string[];
  readonly uncoveredVersions: readonly string[];
  readonly coveredListingIds: readonly string[];
  readonly pausedListingIds: readonly string[];
  readonly uncoveredListingIds: readonly string[];
};

export type TrustVersionSplitGroup = {
  readonly groupKey: string;
  readonly repo: string;
  readonly path: string;
  readonly versions: readonly TrustVersionSplitVersionSummary[];
  readonly sources: readonly string[];
  readonly sourceSummaries: readonly TrustVersionSplitSourceSummary[];
  readonly hasVersionSplit: boolean;
  readonly hasSharedCommit: boolean;
  readonly hasUnknownProvider: boolean;
  readonly rows: readonly TrustVersionSplitRow[];
  readonly coveredRows: readonly TrustVersionSplitRow[];
  readonly pausedRows: readonly TrustVersionSplitRow[];
  readonly uncoveredRows: readonly TrustVersionSplitRow[];
  readonly unknownProviderRows: readonly TrustVersionSplitRow[];
};

export type TrustVersionSplitCounts = {
  readonly total: number;
  readonly groups: number;
  readonly splitGroups: number;
  readonly sharedCommitGroups: number;
  readonly covered: number;
  readonly paused: number;
  readonly pausedWithinScope: number;
  readonly pausedOutsideScope: number;
  readonly uncovered: number;
  readonly unknownProvider: number;
};

export type TrustPreviewVersionSplit = {
  readonly preview: TrustCoveragePreview;
  readonly warning: TrustWarning;
  readonly readOnlyNote: string;
  readonly pausedNote: string;
  readonly crossSiteNote: string;
  readonly groups: readonly TrustVersionSplitGroup[];
  readonly counts: TrustVersionSplitCounts;
};

export type TrustVersionSplitVerification = {
  readonly ok: boolean;
  readonly mismatches: readonly string[];
};

const READ_ONLY_NOTE =
  "Read-only version-split explanation derived from the trust coverage preview. No trust settings, grants, or retrieval state have been changed.";

const CROSS_SITE_NOTE =
  "A matching version on one listing site is never treated as evidence for another site.";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function normalizeFolderPath(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, "");
}

function makeGroupKey(repo: string, path: string): string {
  return JSON.stringify([repo.trim().toLowerCase(), normalizeFolderPath(path)]);
}

function rowStatusOf(entry: TrustCoverageEntry): TrustVersionSplitRowStatus {
  if (entry.paused) return "paused";
  if (entry.withinScope) return "covered";
  return "uncovered";
}

function uniqueSortedPreserve(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return Object.freeze(out);
}

function rowReachesSource(
  proposalScope: ProposedTrustSelection["scope"],
  row: TrustVersionSplitRow,
  source: string,
): boolean {
  if (proposalScope === "source") {
    return row.matchedSources.includes(source);
  }
  return row.withinScope && row.sources.includes(source);
}

function buildVersionSummaries(
  proposalScope: ProposedTrustSelection["scope"],
  rows: readonly TrustVersionSplitRow[],
): readonly TrustVersionSplitVersionSummary[] {
  const byVersion = new Map<string, TrustVersionSplitRow[]>();
  for (const row of rows) {
    const bucket = byVersion.get(row.version);
    if (bucket) {
      bucket.push(row);
    } else {
      byVersion.set(row.version, [row]);
    }
  }

  const summaries: TrustVersionSplitVersionSummary[] = [];
  for (const [version, versionRows] of byVersion) {
    const allSources: string[] = [];
    const coveredListingIds: string[] = [];
    const pausedListingIds: string[] = [];
    const uncoveredListingIds: string[] = [];
    const coveredSources: string[] = [];
    const pausedSources: string[] = [];
    const uncoveredSources: string[] = [];

    for (const row of versionRows) {
      for (const source of row.sources) {
        allSources.push(source);
      }
      if (row.status === "paused") {
        pausedListingIds.push(row.listingId);
        for (const source of row.sources) {
          pausedSources.push(source);
        }
      } else if (row.status === "covered") {
        coveredListingIds.push(row.listingId);
        for (const source of row.sources) {
          if (rowReachesSource(proposalScope, row, source)) {
            coveredSources.push(source);
          } else {
            uncoveredSources.push(source);
          }
        }
      } else {
        uncoveredListingIds.push(row.listingId);
        for (const source of row.sources) {
          uncoveredSources.push(source);
        }
      }
    }

    summaries.push(
      Object.freeze({
        version,
        listingCount: versionRows.length,
        sharedCommit: versionRows.length > 1,
        sources: uniqueSortedPreserve(allSources),
        coveredListingIds: Object.freeze(coveredListingIds),
        pausedListingIds: Object.freeze(pausedListingIds),
        uncoveredListingIds: Object.freeze(uncoveredListingIds),
        coveredSources: uniqueSortedPreserve(coveredSources),
        pausedSources: uniqueSortedPreserve(pausedSources),
        uncoveredSources: uniqueSortedPreserve(uncoveredSources),
      }),
    );
  }
  return Object.freeze(summaries);
}

function buildSourceSummaries(
  proposalScope: ProposedTrustSelection["scope"],
  rows: readonly TrustVersionSplitRow[],
  sources: readonly string[],
): readonly TrustVersionSplitSourceSummary[] {
  const summaries: TrustVersionSplitSourceSummary[] = [];
  for (const source of sources) {
    const versions: string[] = [];
    const coveredVersions: string[] = [];
    const pausedVersions: string[] = [];
    const uncoveredVersions: string[] = [];
    const coveredListingIds: string[] = [];
    const pausedListingIds: string[] = [];
    const uncoveredListingIds: string[] = [];

    for (const row of rows) {
      if (!row.sources.includes(source)) continue;
      versions.push(row.version);
      if (row.status === "paused") {
        pausedVersions.push(row.version);
        pausedListingIds.push(row.listingId);
      } else if (
        row.status === "covered" &&
        rowReachesSource(proposalScope, row, source)
      ) {
        coveredVersions.push(row.version);
        coveredListingIds.push(row.listingId);
      } else {
        uncoveredVersions.push(row.version);
        uncoveredListingIds.push(row.listingId);
      }
    }

    summaries.push(
      Object.freeze({
        source,
        versions: uniqueSortedPreserve(versions),
        coveredVersions: uniqueSortedPreserve(coveredVersions),
        pausedVersions: uniqueSortedPreserve(pausedVersions),
        uncoveredVersions: uniqueSortedPreserve(uncoveredVersions),
        coveredListingIds: Object.freeze(coveredListingIds),
        pausedListingIds: Object.freeze(pausedListingIds),
        uncoveredListingIds: Object.freeze(uncoveredListingIds),
      }),
    );
  }
  return Object.freeze(summaries);
}

/**
 * Group previewTrustCoverage entries by repository and folder to explain
 * which versions and listing sources a proposed scope reaches while keeping
 * paused rows visible and separate from uncovered rows.
 */
export function groupTrustPreviewByVersion(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): TrustPreviewVersionSplit {
  const preview = previewTrustCoverage(proposal, listings);
  const grouped = new Map<
    string,
    { repo: string; path: string; rows: TrustVersionSplitRow[] }
  >();

  for (const entry of preview.items) {
    const repo = entry.listing.repo;
    const path = normalizeFolderPath(entry.listing.path);
    const key = makeGroupKey(repo, path);
    const row: TrustVersionSplitRow = Object.freeze({
      listingId: entry.listing.listingId,
      status: rowStatusOf(entry),
      entry,
      version: entry.listing.version,
      sources: Object.freeze([...entry.listing.sources]),
      matchedSources: Object.freeze([...entry.matchedSources]),
      withinScope: entry.withinScope,
      paused: entry.paused,
      providerIdentity: entry.providerIdentity,
    });

    const existing = grouped.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      grouped.set(key, { repo, path, rows: [row] });
    }
  }

  const groups: TrustVersionSplitGroup[] = [];
  let covered = 0;
  let paused = 0;
  let pausedWithinScope = 0;
  let pausedOutsideScope = 0;
  let uncovered = 0;
  let unknownProvider = 0;

  for (const [key, group] of grouped) {
    const rows = Object.freeze(group.rows);
    const coveredRows = Object.freeze(
      rows.filter((row) => row.status === "covered"),
    );
    const pausedRows = Object.freeze(
      rows.filter((row) => row.status === "paused"),
    );
    const uncoveredRows = Object.freeze(
      rows.filter((row) => row.status === "uncovered"),
    );
    const unknownProviderRows = Object.freeze(
      rows.filter((row) => row.providerIdentity === "unknown"),
    );
    const sources = uniqueSortedPreserve(rows.flatMap((row) => row.sources));
    const versions = buildVersionSummaries(preview.proposal.scope, rows);
    const sourceSummaries = buildSourceSummaries(
      preview.proposal.scope,
      rows,
      sources,
    );

    covered += coveredRows.length;
    paused += pausedRows.length;
    for (const row of pausedRows) {
      if (row.withinScope) pausedWithinScope += 1;
      else pausedOutsideScope += 1;
    }
    uncovered += uncoveredRows.length;
    unknownProvider += unknownProviderRows.length;

    groups.push(
      Object.freeze({
        groupKey: key,
        repo: group.repo,
        path: group.path,
        versions,
        sources,
        sourceSummaries,
        hasVersionSplit: versions.length > 1,
        hasSharedCommit: versions.some((summary) => summary.sharedCommit),
        hasUnknownProvider: unknownProviderRows.length > 0,
        rows,
        coveredRows,
        pausedRows,
        uncoveredRows,
        unknownProviderRows,
      }),
    );
  }

  const frozenGroups = Object.freeze(groups);
  const counts: TrustVersionSplitCounts = Object.freeze({
    total: preview.items.length,
    groups: frozenGroups.length,
    splitGroups: frozenGroups.filter((group) => group.hasVersionSplit).length,
    sharedCommitGroups: frozenGroups.filter((group) => group.hasSharedCommit)
      .length,
    covered,
    paused,
    pausedWithinScope,
    pausedOutsideScope,
    uncovered,
    unknownProvider,
  });

  return Object.freeze({
    preview,
    warning: preview.warning,
    readOnlyNote: READ_ONLY_NOTE,
    pausedNote: preview.pausedNote,
    crossSiteNote: CROSS_SITE_NOTE,
    groups: frozenGroups,
    counts,
  });
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Verify that every row displayed in a version-split result matches the
 * original previewTrustCoverage output with no missing, duplicated, or altered outcomes.
 */
export function verifyVersionSplitAgainstPreview(
  split: TrustPreviewVersionSplit,
  preview: TrustCoveragePreview = split.preview,
): TrustVersionSplitVerification {
  const mismatches: string[] = [];
  const expectedById = new Map<string, TrustCoverageEntry>();
  for (const entry of preview.items) {
    expectedById.set(entry.listing.listingId, entry);
  }

  const seenIds = new Set<string>();
  for (const group of split.groups) {
    const bucketTotal =
      group.coveredRows.length +
      group.pausedRows.length +
      group.uncoveredRows.length;
    if (bucketTotal !== group.rows.length) {
      mismatches.push(
        `Group ${group.groupKey} bucket totals (${bucketTotal}) do not equal row count (${group.rows.length}).`,
      );
    }

    for (const row of group.rows) {
      if (seenIds.has(row.listingId)) {
        mismatches.push(`Duplicate listingId in groups: ${row.listingId}.`);
        continue;
      }
      seenIds.add(row.listingId);

      const expected = expectedById.get(row.listingId);
      if (!expected) {
        mismatches.push(
          `Unexpected listingId not present in preview: ${row.listingId}.`,
        );
        continue;
      }

      const expectedStatus = rowStatusOf(expected);
      if (row.status !== expectedStatus) {
        mismatches.push(
          `Listing ${row.listingId} status mismatch: got ${row.status}, expected ${expectedStatus}.`,
        );
      }
      if (row.withinScope !== expected.withinScope) {
        mismatches.push(
          `Listing ${row.listingId} withinScope mismatch: got ${row.withinScope}, expected ${expected.withinScope}.`,
        );
      }
      if (row.paused !== expected.paused) {
        mismatches.push(
          `Listing ${row.listingId} paused mismatch: got ${row.paused}, expected ${expected.paused}.`,
        );
      }
      if (row.version !== expected.listing.version) {
        mismatches.push(
          `Listing ${row.listingId} version mismatch: got ${row.version}, expected ${expected.listing.version}.`,
        );
      }
      if (row.providerIdentity !== expected.providerIdentity) {
        mismatches.push(
          `Listing ${row.listingId} providerIdentity mismatch: got ${row.providerIdentity}, expected ${expected.providerIdentity}.`,
        );
      }
      if (!sameStringList(row.sources, expected.listing.sources)) {
        mismatches.push(`Listing ${row.listingId} sources mismatch.`);
      }
      if (!sameStringList(row.matchedSources, expected.matchedSources)) {
        mismatches.push(`Listing ${row.listingId} matchedSources mismatch.`);
      }
      if (row.entry.explanation !== expected.explanation) {
        mismatches.push(`Listing ${row.listingId} explanation mismatch.`);
      }
      if (
        (row.entry.decision?.outcome ?? null) !==
        (expected.decision?.outcome ?? null)
      ) {
        mismatches.push(`Listing ${row.listingId} decision outcome mismatch.`);
      }
    }
  }

  for (const id of expectedById.keys()) {
    if (!seenIds.has(id)) {
      mismatches.push(`Missing listingId from preview: ${id}.`);
    }
  }

  return Object.freeze({
    ok: mismatches.length === 0,
    mismatches: Object.freeze(mismatches),
  });
}

function providerLabel(listing: TrustCoverageListing): string {
  const publisher = listing.publisher;
  if (publisher.status !== "official") {
    return publisher.status === "unknown"
      ? "unknown provider"
      : "unofficial publisher";
  }
  const name = publisher.name
    ? `${cleanText(publisher.name)} (${cleanText(publisher.providerId)})`
    : cleanText(publisher.providerId);
  return listing.commitOnDefaultBranch
    ? `verified provider ${name}`
    : `official provider ${name} (not on default branch)`;
}

function formatSources(sources: readonly string[]): string {
  return sources.length === 0
    ? "no source attribution"
    : sources.map(cleanText).join(", ");
}

function renderRow(row: TrustVersionSplitRow): ViewNode {
  const { entry } = row;
  const { listing } = entry;
  const badges: string[] = [];
  if (row.status === "covered") {
    badges.push("Covered");
  } else if (row.status === "paused") {
    badges.push(
      row.withinScope ? "Paused (within scope)" : "Paused (outside scope)",
    );
  } else {
    badges.push("Uncovered");
  }
  if (row.providerIdentity === "unknown") {
    badges.push("Unknown provider");
  }
  if (row.sources.length > 1) {
    badges.push("Multiple sources");
  }

  return el(
    "li",
    {},
    el("strong", {}, cleanText(listing.skillName)),
    ` [${badges.join(" · ")}] — listing `,
    cleanText(row.listingId),
    " · version ",
    cleanText(row.version),
    " · ",
    cleanText(listing.skillId),
    " · ",
    providerLabel(listing),
    " · sources: ",
    formatSources(row.sources),
    ". ",
    entry.explanation,
  );
}

function renderRowSection(
  heading: string,
  emptyText: string,
  rows: readonly TrustVersionSplitRow[],
): ViewNode {
  return el(
    "section",
    { "aria-label": heading },
    el("h4", {}, heading),
    rows.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...rows.map(renderRow)),
  );
}

function renderVersionSummary(
  summary: TrustVersionSplitVersionSummary,
): ViewNode {
  const tags: string[] = [];
  if (summary.sharedCommit) {
    tags.push(
      `shared by ${summary.listingCount} listings (separate by source)`,
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, cleanText(summary.version)),
    tags.length > 0 ? ` [${tags.join(" · ")}]` : "",
    " — sources: ",
    formatSources(summary.sources),
    ` · covered: ${summary.coveredListingIds.length}, paused: ${summary.pausedListingIds.length}, uncovered: ${summary.uncoveredListingIds.length}.`,
  );
}

function renderSourceSummary(
  summary: TrustVersionSplitSourceSummary,
): ViewNode {
  const coveredText =
    summary.coveredVersions.length === 0
      ? "none"
      : summary.coveredVersions.map(cleanText).join(", ");
  const pausedText =
    summary.pausedVersions.length === 0
      ? "none"
      : summary.pausedVersions.map(cleanText).join(", ");
  const uncoveredText =
    summary.uncoveredVersions.length === 0
      ? "none"
      : summary.uncoveredVersions.map(cleanText).join(", ");
  return el(
    "li",
    {},
    el("strong", {}, cleanText(summary.source)),
    " — lists: ",
    summary.versions.map(cleanText).join(", "),
    ` · covered versions: ${coveredText} · paused versions: ${pausedText} · uncovered versions: ${uncoveredText}.`,
  );
}

function renderGroup(group: TrustVersionSplitGroup): ViewNode {
  const label = `${cleanText(group.repo)} / ${cleanText(group.path)}`;
  const badges: string[] = [];
  if (group.hasVersionSplit) badges.push("Version split");
  if (group.hasSharedCommit) badges.push("Shared commit");
  if (group.hasUnknownProvider) badges.push("Unknown provider");

  return el(
    "section",
    { "aria-label": label },
    el("h3", {}, label, badges.length > 0 ? ` [${badges.join(" · ")}]` : ""),
    el(
      "section",
      { "aria-label": `Versions for ${label}` },
      el("h4", {}, "Versions in this folder"),
      el("ul", {}, ...group.versions.map(renderVersionSummary)),
    ),
    group.sourceSummaries.length === 0
      ? el("p", {}, "No listing sources are attributed in this folder.")
      : el(
          "section",
          { "aria-label": `Listing sources for ${label}` },
          el("h4", {}, "Listing sources in this folder"),
          el("ul", {}, ...group.sourceSummaries.map(renderSourceSummary)),
        ),
    renderRowSection(
      "Covered by proposed scope",
      "No unpaused rows in this folder are covered by the proposed scope.",
      group.coveredRows,
    ),
    renderRowSection(
      "Paused (separate from uncovered)",
      "No rows in this folder are paused by a failed security scan.",
      group.pausedRows,
    ),
    renderRowSection(
      "Uncovered by proposed scope",
      "No unpaused rows in this folder are outside the proposed scope.",
      group.uncoveredRows,
    ),
  );
}

/** Render a read-only, accessible view explaining trust coverage split across versions. */
export function trustPreviewVersionSplitView(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): PickerView {
  const result = groupTrustPreviewByVersion(proposal, listings);
  const { counts, preview } = result;
  const warningText = preview.warning.text;

  const body: ViewNode[] = [
    el("h2", {}, "Trust coverage by version and folder"),
    el("p", {}, result.readOnlyNote),
    el(
      "p",
      {},
      "Proposed scope: ",
      el("strong", {}, preview.proposal.scope),
      " — ",
      cleanText(preview.proposal.subjectName),
      " (",
      cleanText(preview.proposal.subjectId),
      ")",
    ),
    warningText === null
      ? el("p", {}, "Skill trust has no extra scope warning.")
      : el(
          "p",
          preview.warning.level === "strong" ? { class: "error" } : {},
          el("strong", {}, warningText),
        ),
    el("p", {}, el("strong", {}, result.pausedNote)),
    el("p", {}, result.crossSiteNote),
    el(
      "section",
      { "aria-label": "Version-split summary" },
      el("h3", {}, "Summary"),
      el(
        "ul",
        {},
        el("li", {}, `Listings reviewed: ${counts.total}`),
        el("li", {}, `Repository and folder groups: ${counts.groups}`),
        el("li", {}, `Groups with version splits: ${counts.splitGroups}`),
        el(
          "li",
          {},
          `Groups with shared commits: ${counts.sharedCommitGroups}`,
        ),
        el("li", {}, `Covered (not paused): ${counts.covered}`),
        el(
          "li",
          {},
          `Paused (separate from uncovered): ${counts.paused} (${counts.pausedWithinScope} within scope, ${counts.pausedOutsideScope} outside scope)`,
        ),
        el("li", {}, `Uncovered (not paused): ${counts.uncovered}`),
        el("li", {}, `Unknown provider identity: ${counts.unknownProvider}`),
      ),
    ),
    ...(result.groups.length === 0
      ? [el("p", {}, "No listings to group.")]
      : result.groups.map(renderGroup)),
  ];

  return {
    title: "Trust coverage by version and folder",
    body,
    announcement: `Read-only version-split preview: ${counts.groups} folder groups, ${counts.splitGroups} with split versions, ${counts.covered} covered, ${counts.paused} paused (separate from uncovered), ${counts.uncovered} uncovered. No trust has been saved.`,
  };
}
