import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { MergedListing } from "../../core/src/merge-listings.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import {
  compareSelectionSourceCoverage,
  type SelectionItemSourceCoverage,
  type SkippedSourceReasonEntry,
} from "./picker-selection-source-coverage.ts";
import {
  compareSourceScoreChanges,
  type ScoreChangeEntry,
} from "./picker-source-score-changes.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { SearchSelectionSnapshot } from "./search-result-selection.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type ResolvedOrigin = {
  readonly repo: string;
  readonly path: string;
};

export type SubstitutionStatus =
  | "substituted"
  | "evidence-omitted"
  | "unchanged"
  | "missing"
  | "unresolved-origin"
  | "ambiguous-origin"
  | "query-changed"
  | "non-comparable-state";

export type EvidenceKind = "description" | "score";

export type DescriptionEvidenceSummary = {
  readonly previousSites: readonly string[];
  readonly currentSites: readonly string[];
  readonly retainedSites: readonly string[];
  readonly droppedSites: readonly string[];
  readonly addedSites: readonly string[];
  readonly allSitesChanged: boolean;
  readonly evidenceLost: boolean;
};

export type ScoreEvidenceSummary = {
  readonly previousSites: readonly string[];
  readonly currentSites: readonly string[];
  readonly retainedSites: readonly string[];
  readonly droppedSites: readonly string[];
  readonly addedSites: readonly string[];
  readonly omittedByUnchangedSites: readonly string[];
  readonly skippedPreviousSites: readonly SkippedSourceReasonEntry[];
  readonly restoredAfterSkipSites: readonly string[];
  readonly allSitesChanged: boolean;
  readonly evidenceLost: boolean;
  readonly changes: readonly ScoreChangeEntry[];
};

export type AttributableEvidenceSummary = {
  readonly descriptionSites: readonly string[];
  readonly scoreSites: readonly string[];
  readonly omittedScoreSites: readonly string[];
  readonly unretainedPreviousSites: readonly string[];
};

export type SelectionSubstitutionItem = {
  readonly previousId: string;
  readonly currentId: string | null;
  readonly name: string;
  readonly origin: ResolvedOrigin | null;
  readonly status: SubstitutionStatus;
  readonly affected: boolean;
  readonly substitutedEvidence: readonly EvidenceKind[];
  readonly sameSiteCount: boolean;
  readonly previousSites: readonly string[];
  readonly currentSites: readonly string[];
  readonly retainedSites: readonly string[];
  readonly removedSites: readonly string[];
  readonly addedSites: readonly string[];
  readonly descriptionEvidence: DescriptionEvidenceSummary;
  readonly scoreEvidence: ScoreEvidenceSummary;
  readonly attributable: AttributableEvidenceSummary;
  readonly coverage: SelectionItemSourceCoverage | null;
  readonly skippedCurrentSources: readonly SkippedSourceReasonEntry[];
  readonly restoredAfterSkip: boolean;
  readonly notice: string | null;
};

export type SelectionSourceSubstitutionInput = {
  readonly previous: Pick<
    SearchSelectionSnapshot,
    "text" | "rows" | "skipped" | "state" | "skillsById"
  >;
  readonly current: Pick<
    SearchSelectionSnapshot,
    "text" | "rows" | "skipped" | "state" | "skillsById"
  >;
  readonly selectedIds: readonly string[];
};

export type SelectionSourceSubstitutionResult = {
  readonly queryChanged: boolean;
  readonly state: SearchState["state"];
  readonly selectedIds: readonly string[];
  readonly unrelatedSelectedIds: readonly string[];
  readonly affectedCount: number;
  readonly substitutedCount: number;
  readonly items: readonly SelectionSubstitutionItem[];
};

const SKIPPED_REASON_LABELS: Readonly<Record<SkippedSource["reason"], string>> =
  {
    offline: "Offline",
    "limit-reached": "Rate limit reached",
    "sign-in-needed": "Sign-in needed",
    "bad-response": "Invalid response",
    "not-installed": "Not installed",
    timeout: "Timed out",
    error: "Search failed",
  };

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function uniqueSorted(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result.sort(compareStrings);
}

function resolveOrigin(
  merged: MergedListing<SourceListing> | undefined,
): ResolvedOrigin | null {
  if (merged === undefined || merged.origin === null) return null;
  const repo = merged.origin.repo.trim().toLowerCase();
  const path = merged.origin.path;
  if (repo === "" || typeof path !== "string" || path.trim() === "") {
    return null;
  }
  return { repo, path };
}

function originKey(origin: ResolvedOrigin): string {
  return JSON.stringify([origin.repo, origin.path]);
}

function indexRowsById(rows: readonly ResultRow[]): Map<string, ResultRow> {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return byId;
}

function indexByOrigin(
  snapshot: Pick<SearchSelectionSnapshot, "rows" | "skillsById">,
): {
  byOrigin: Map<
    string,
    {
      row: ResultRow;
      merged: MergedListing<SourceListing>;
      origin: ResolvedOrigin;
    }
  >;
  ambiguousOrigins: Set<string>;
} {
  const byOrigin = new Map<
    string,
    {
      row: ResultRow;
      merged: MergedListing<SourceListing>;
      origin: ResolvedOrigin;
    }
  >();
  const ambiguousOrigins = new Set<string>();

  for (const row of snapshot.rows) {
    const merged = snapshot.skillsById.get(row.id);
    const origin = resolveOrigin(merged);
    if (origin === null || merged === undefined) continue;
    const key = originKey(origin);
    if (byOrigin.has(key)) {
      ambiguousOrigins.add(key);
      continue;
    }
    byOrigin.set(key, { row, merged, origin });
  }

  return { byOrigin, ambiguousOrigins };
}

function indexSkippedBySource(
  skipped: readonly SkippedSource[],
): Map<string, SkippedSource["reason"][]> {
  const bySource = new Map<string, SkippedSource["reason"][]>();
  for (const entry of skipped) {
    const source = entry.source.trim();
    if (source === "") continue;
    const reasons = bySource.get(source) ?? [];
    if (!reasons.includes(entry.reason)) {
      reasons.push(entry.reason);
      bySource.set(source, reasons);
    }
  }
  return bySource;
}

function hasPublishedScoreValue(value: number | string): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.trim().length > 0;
  return false;
}

function descriptionProvidingSites(
  merged: MergedListing<SourceListing> | undefined,
): string[] {
  if (merged === undefined) return [];
  const sites: string[] = [];
  for (const listing of merged.listings) {
    if (
      typeof listing.description === "string" &&
      listing.description.trim() !== ""
    ) {
      sites.push(listing.source);
    }
  }
  return uniqueSorted(sites);
}

function scoreProvidingSites(row: ResultRow): string[] {
  const sites: string[] = [];
  for (const score of row.scores) {
    if (
      typeof score.source === "string" &&
      score.source.trim() !== "" &&
      typeof score.label === "string" &&
      score.label.trim() !== "" &&
      hasPublishedScoreValue(score.value)
    ) {
      sites.push(score.source);
    }
  }
  return uniqueSorted(sites);
}

function intersection(
  left: readonly string[],
  right: readonly string[],
): string[] {
  const rightSet = new Set(right);
  return left.filter((value) => rightSet.has(value));
}

function difference(
  left: readonly string[],
  right: readonly string[],
): string[] {
  const rightSet = new Set(right);
  return left.filter((value) => !rightSet.has(value));
}

function isComparableState(
  state: SearchState,
): state is Extract<SearchState, { state: "results" | "offline" }> {
  return state.state === "results" || state.state === "offline";
}

function skippedEntriesFor(
  sites: readonly string[],
  skippedBySource: ReadonlyMap<string, readonly SkippedSource["reason"][]>,
): SkippedSourceReasonEntry[] {
  const entries: SkippedSourceReasonEntry[] = [];
  for (const source of sites) {
    const reasons = skippedBySource.get(source);
    if (reasons === undefined) continue;
    for (const reason of reasons) {
      entries.push({ source, reason });
    }
  }
  return entries;
}

function emptyDescriptionEvidence(
  previousSites: readonly string[],
): DescriptionEvidenceSummary {
  return {
    previousSites,
    currentSites: [],
    retainedSites: [],
    droppedSites: previousSites,
    addedSites: [],
    allSitesChanged: false,
    evidenceLost: previousSites.length > 0,
  };
}

function emptyScoreEvidence(
  previousSites: readonly string[],
): ScoreEvidenceSummary {
  return {
    previousSites,
    currentSites: [],
    retainedSites: [],
    droppedSites: previousSites,
    addedSites: [],
    omittedByUnchangedSites: [],
    skippedPreviousSites: [],
    restoredAfterSkipSites: [],
    allSitesChanged: false,
    evidenceLost: previousSites.length > 0,
    changes: [],
  };
}

function formatSkippedList(
  entries: readonly SkippedSourceReasonEntry[],
): string {
  return entries
    .map((entry) => `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}`)
    .join(", ");
}

function buildConciseNotice(item: {
  name: string;
  status: SubstitutionStatus;
  substitutedEvidence: readonly EvidenceKind[];
  descriptionEvidence: DescriptionEvidenceSummary;
  scoreEvidence: ScoreEvidenceSummary;
  previousSites: readonly string[];
  currentSites: readonly string[];
  skippedCurrentSources: readonly SkippedSourceReasonEntry[];
}): string | null {
  if (item.status === "substituted") {
    const evidenceText =
      item.substitutedEvidence.length === 2
        ? "description and score"
        : item.substitutedEvidence[0]!;
    const siteCount = item.currentSites.length;
    const siteLabel = siteCount === 1 ? "1 site" : `${siteCount} sites`;
    const parts: string[] = [
      `Same ${siteLabel}, but all sites providing ${evidenceText} changed (${item.previousSites.join(", ")} to ${item.currentSites.join(", ")}).`,
    ];
    if (item.scoreEvidence.omittedByUnchangedSites.length > 0) {
      parts.push(
        `Score omitted by unchanged ${item.scoreEvidence.omittedByUnchangedSites.join(", ")}.`,
      );
    }
    if (item.skippedCurrentSources.length > 0) {
      parts.push(`Skipped: ${formatSkippedList(item.skippedCurrentSources)}.`);
    }
    return parts.join(" ");
  }

  if (item.status === "evidence-omitted") {
    const parts: string[] = [];
    if (item.scoreEvidence.omittedByUnchangedSites.length > 0) {
      parts.push(
        `Unchanged ${item.scoreEvidence.omittedByUnchangedSites.join(", ")} now omits its score.`,
      );
    } else if (item.scoreEvidence.evidenceLost) {
      parts.push(
        "Previous score evidence is no longer attributable to a current listing.",
      );
    }
    if (item.descriptionEvidence.evidenceLost) {
      parts.push(
        "Previous description evidence is no longer present on a current listing.",
      );
    }
    if (item.skippedCurrentSources.length > 0) {
      parts.push(`Skipped: ${formatSkippedList(item.skippedCurrentSources)}.`);
    }
    return parts.join(" ");
  }

  return null;
}

/**
 * Compare previously selected search results against a refreshed snapshot by
 * resolved origin (repo + path), reusing existing source coverage and score
 * change comparisons. Never mutates inputs or drops unrelated selections.
 */
export function analyzeSelectionSourceSubstitution(
  input: SelectionSourceSubstitutionInput,
): SelectionSourceSubstitutionResult {
  const selectedIds = [...new Set(input.selectedIds)];
  const queryChanged = input.previous.text.trim() !== input.current.text.trim();
  const prevComparableState = isComparableState(input.previous.state)
    ? input.previous.state
    : null;
  const currComparableState = isComparableState(input.current.state)
    ? input.current.state
    : null;

  const prevRowsById = indexRowsById(input.previous.rows);
  const currOriginIndex = indexByOrigin(input.current);
  const prevOriginIndex = indexByOrigin(input.previous);
  const prevSkippedBySource = indexSkippedBySource(input.previous.skipped);
  const currSkippedBySource = indexSkippedBySource(input.current.skipped);

  const items: SelectionSubstitutionItem[] = [];
  const unrelatedSelectedIds: string[] = [];
  let affectedCount = 0;
  let substitutedCount = 0;

  for (const previousId of selectedIds) {
    const prevRow = prevRowsById.get(previousId);
    const prevMerged = input.previous.skillsById.get(previousId);
    const name = prevRow?.name ?? prevMerged?.name ?? previousId;
    const origin = resolveOrigin(prevMerged);
    const previousSites = uniqueSorted(
      prevRow?.sources ?? prevMerged?.foundOn ?? [],
    );
    const prevDescSites = descriptionProvidingSites(prevMerged);
    const prevScoreSites =
      prevRow === undefined ? [] : scoreProvidingSites(prevRow);

    if (prevComparableState === null || currComparableState === null) {
      items.push({
        previousId,
        currentId: null,
        name,
        origin,
        status: "non-comparable-state",
        affected: false,
        substitutedEvidence: [],
        sameSiteCount: false,
        previousSites,
        currentSites: [],
        retainedSites: [],
        removedSites: previousSites,
        addedSites: [],
        descriptionEvidence: emptyDescriptionEvidence(prevDescSites),
        scoreEvidence: emptyScoreEvidence(prevScoreSites),
        attributable: {
          descriptionSites: [],
          scoreSites: [],
          omittedScoreSites: [],
          unretainedPreviousSites: previousSites,
        },
        coverage: null,
        skippedCurrentSources: [],
        restoredAfterSkip: false,
        notice: null,
      });
      unrelatedSelectedIds.push(previousId);
      continue;
    }

    if (queryChanged) {
      const coverageSummary = compareSelectionSourceCoverage({
        previousText: input.previous.text,
        previousSelection: [
          {
            id: previousId,
            name,
            ...(prevRow === undefined ? {} : { kind: prevRow.kind }),
            sources: previousSites,
          },
        ],
        currentState: input.current.state,
      });
      items.push({
        previousId,
        currentId: null,
        name,
        origin,
        status: "query-changed",
        affected: false,
        substitutedEvidence: [],
        sameSiteCount: false,
        previousSites,
        currentSites: [],
        retainedSites: [],
        removedSites: previousSites,
        addedSites: [],
        descriptionEvidence: emptyDescriptionEvidence(prevDescSites),
        scoreEvidence: emptyScoreEvidence(prevScoreSites),
        attributable: {
          descriptionSites: [],
          scoreSites: [],
          omittedScoreSites: [],
          unretainedPreviousSites: previousSites,
        },
        coverage: coverageSummary.items[0] ?? null,
        skippedCurrentSources: skippedEntriesFor(
          previousSites,
          currSkippedBySource,
        ),
        restoredAfterSkip: false,
        notice: null,
      });
      unrelatedSelectedIds.push(previousId);
      continue;
    }

    if (origin === null) {
      items.push({
        previousId,
        currentId: null,
        name,
        origin: null,
        status: "unresolved-origin",
        affected: false,
        substitutedEvidence: [],
        sameSiteCount: false,
        previousSites,
        currentSites: [],
        retainedSites: [],
        removedSites: previousSites,
        addedSites: [],
        descriptionEvidence: emptyDescriptionEvidence(prevDescSites),
        scoreEvidence: emptyScoreEvidence(prevScoreSites),
        attributable: {
          descriptionSites: [],
          scoreSites: [],
          omittedScoreSites: [],
          unretainedPreviousSites: previousSites,
        },
        coverage: null,
        skippedCurrentSources: skippedEntriesFor(
          previousSites,
          currSkippedBySource,
        ),
        restoredAfterSkip: false,
        notice: null,
      });
      unrelatedSelectedIds.push(previousId);
      continue;
    }

    const key = originKey(origin);
    if (
      prevOriginIndex.ambiguousOrigins.has(key) ||
      currOriginIndex.ambiguousOrigins.has(key)
    ) {
      items.push({
        previousId,
        currentId: null,
        name,
        origin,
        status: "ambiguous-origin",
        affected: false,
        substitutedEvidence: [],
        sameSiteCount: false,
        previousSites,
        currentSites: [],
        retainedSites: [],
        removedSites: previousSites,
        addedSites: [],
        descriptionEvidence: emptyDescriptionEvidence(prevDescSites),
        scoreEvidence: emptyScoreEvidence(prevScoreSites),
        attributable: {
          descriptionSites: [],
          scoreSites: [],
          omittedScoreSites: [],
          unretainedPreviousSites: previousSites,
        },
        coverage: null,
        skippedCurrentSources: skippedEntriesFor(
          previousSites,
          currSkippedBySource,
        ),
        restoredAfterSkip: false,
        notice: null,
      });
      unrelatedSelectedIds.push(previousId);
      continue;
    }

    const currentMatch = currOriginIndex.byOrigin.get(key);
    if (currentMatch === undefined) {
      const coverageSummary = compareSelectionSourceCoverage({
        previousText: input.previous.text,
        previousSelection: [
          {
            id: previousId,
            name,
            ...(prevRow === undefined ? {} : { kind: prevRow.kind }),
            sources: previousSites,
          },
        ],
        currentState: input.current.state,
      });
      items.push({
        previousId,
        currentId: null,
        name,
        origin,
        status: "missing",
        affected: false,
        substitutedEvidence: [],
        sameSiteCount: false,
        previousSites,
        currentSites: [],
        retainedSites: [],
        removedSites: previousSites,
        addedSites: [],
        descriptionEvidence: emptyDescriptionEvidence(prevDescSites),
        scoreEvidence: emptyScoreEvidence(prevScoreSites),
        attributable: {
          descriptionSites: [],
          scoreSites: [],
          omittedScoreSites: [],
          unretainedPreviousSites: previousSites,
        },
        coverage: coverageSummary.items[0] ?? null,
        skippedCurrentSources: skippedEntriesFor(
          previousSites,
          currSkippedBySource,
        ),
        restoredAfterSkip: false,
        notice: null,
      });
      unrelatedSelectedIds.push(previousId);
      continue;
    }

    const { row: currRow, merged: currMerged } = currentMatch;
    const currentSites = uniqueSorted(currRow.sources);
    const retainedSites = intersection(previousSites, currentSites);
    const removedSites = difference(previousSites, currentSites);
    const addedSites = difference(currentSites, previousSites);
    const sameSiteCount =
      previousSites.length > 0 && previousSites.length === currentSites.length;

    // Align the origin-matched pair onto a shared synthetic ID so the existing
    // coverage and score-change helpers compare the same skill even when
    // merged.id changed because contributing listings were replaced.
    const pairId = currRow.id;
    const coverageSummary = compareSelectionSourceCoverage({
      previousText: input.previous.text,
      previousSelection: [
        {
          id: pairId,
          name: prevRow?.name ?? name,
          kind: prevRow?.kind ?? currRow.kind,
          sources: previousSites,
        },
      ],
      currentState: {
        ...currComparableState,
        rows: [currRow],
        skipped: input.current.skipped,
      },
    });
    const coverage = coverageSummary.items[0] ?? null;

    const scoreComparison =
      prevRow === undefined
        ? null
        : compareSourceScoreChanges(
            {
              ...prevComparableState,
              rows: [{ ...prevRow, id: pairId }],
              skipped: input.previous.skipped,
            },
            {
              ...currComparableState,
              rows: [currRow],
              skipped: input.current.skipped,
            },
          );
    const scoreChanges: readonly ScoreChangeEntry[] =
      scoreComparison !== null && scoreComparison.status === "compared"
        ? (scoreComparison.results[0]?.changes ?? [])
        : [];

    const currDescSites = descriptionProvidingSites(currMerged);
    const retainedDescSites = intersection(prevDescSites, currDescSites);
    const droppedDescSites = difference(prevDescSites, currDescSites);
    const addedDescSites = difference(currDescSites, prevDescSites);
    const allDescSitesChanged =
      prevDescSites.length > 0 &&
      retainedDescSites.length === 0 &&
      currDescSites.length > 0;
    const descEvidenceLost =
      prevDescSites.length > 0 && currDescSites.length === 0;

    const currScoreSites = scoreProvidingSites(currRow);
    const retainedScoreSites = intersection(prevScoreSites, currScoreSites);
    const droppedScoreSites = difference(prevScoreSites, currScoreSites);
    const addedScoreSites = difference(currScoreSites, prevScoreSites);
    const allScoreSitesChanged =
      prevScoreSites.length > 0 &&
      retainedScoreSites.length === 0 &&
      currScoreSites.length > 0;
    const scoreEvidenceLost =
      prevScoreSites.length > 0 && currScoreSites.length === 0;

    const omittedByUnchangedSites = uniqueSorted(
      droppedScoreSites.filter(
        (site) => currentSites.includes(site) && !currSkippedBySource.has(site),
      ),
    );
    const skippedPreviousScoreSites = skippedEntriesFor(
      droppedScoreSites,
      currSkippedBySource,
    );
    const restoredAfterSkipSites = uniqueSorted(
      currentSites.filter((site) => prevSkippedBySource.has(site)),
    );
    const skippedCurrentSources = skippedEntriesFor(
      removedSites,
      currSkippedBySource,
    );

    const descriptionEvidence: DescriptionEvidenceSummary = {
      previousSites: prevDescSites,
      currentSites: currDescSites,
      retainedSites: retainedDescSites,
      droppedSites: droppedDescSites,
      addedSites: addedDescSites,
      allSitesChanged: allDescSitesChanged,
      evidenceLost: descEvidenceLost,
    };

    const scoreEvidence: ScoreEvidenceSummary = {
      previousSites: prevScoreSites,
      currentSites: currScoreSites,
      retainedSites: retainedScoreSites,
      droppedSites: droppedScoreSites,
      addedSites: addedScoreSites,
      omittedByUnchangedSites,
      skippedPreviousSites: skippedPreviousScoreSites,
      restoredAfterSkipSites,
      allSitesChanged: allScoreSitesChanged,
      evidenceLost: scoreEvidenceLost,
      changes: scoreChanges,
    };

    const substitutedEvidence: EvidenceKind[] = [];
    if (allDescSitesChanged) substitutedEvidence.push("description");
    if (allScoreSitesChanged) substitutedEvidence.push("score");

    let status: SubstitutionStatus;
    if (sameSiteCount && substitutedEvidence.length > 0) {
      status = "substituted";
    } else if (
      omittedByUnchangedSites.length > 0 ||
      descEvidenceLost ||
      scoreEvidenceLost
    ) {
      status = "evidence-omitted";
    } else {
      status = "unchanged";
    }

    const affected = status === "substituted" || status === "evidence-omitted";
    if (affected) affectedCount += 1;
    if (status === "substituted") substitutedCount += 1;
    if (!affected) unrelatedSelectedIds.push(previousId);

    const notice = buildConciseNotice({
      name: currRow.name,
      status,
      substitutedEvidence,
      descriptionEvidence,
      scoreEvidence,
      previousSites,
      currentSites,
      skippedCurrentSources,
    });

    items.push({
      previousId,
      currentId: currRow.id,
      name: currRow.name,
      origin,
      status,
      affected,
      substitutedEvidence,
      sameSiteCount,
      previousSites,
      currentSites,
      retainedSites,
      removedSites,
      addedSites,
      descriptionEvidence,
      scoreEvidence,
      attributable: {
        descriptionSites: retainedDescSites,
        scoreSites: retainedScoreSites,
        omittedScoreSites: omittedByUnchangedSites,
        unretainedPreviousSites: removedSites,
      },
      coverage,
      skippedCurrentSources,
      restoredAfterSkip: restoredAfterSkipSites.length > 0,
      notice,
    });
  }

  return {
    queryChanged,
    state: input.current.state.state,
    selectedIds,
    unrelatedSelectedIds,
    affectedCount,
    substitutedCount,
    items,
  };
}

/**
 * Return concise plain-text notices keyed by affected selection ID.
 * Unrelated selections are omitted so callers leave them intact.
 */
export function selectionSourceSubstitutionNotices(
  result: SelectionSourceSubstitutionResult,
): ReadonlyMap<string, string> {
  const notices = new Map<string, string>();
  for (const item of result.items) {
    if (item.affected && item.notice !== null) {
      notices.set(item.previousId, item.notice);
    }
  }
  return notices;
}

function renderItemSection(item: SelectionSubstitutionItem): ViewNode {
  const children: ViewNode[] = [el("h3", {}, item.name)];
  if (item.notice !== null) {
    children.push(el("p", { role: "note" }, item.notice));
  }

  const descriptionAttr =
    item.attributable.descriptionSites.length > 0
      ? item.attributable.descriptionSites.join(", ")
      : "None retained";
  const scoreAttr =
    item.attributable.scoreSites.length > 0
      ? item.attributable.scoreSites.join(", ")
      : "None retained";

  children.push(
    el(
      "dl",
      {},
      el("dt", {}, "Origin"),
      el(
        "dd",
        {},
        item.origin === null
          ? "Unresolved"
          : `${item.origin.repo} (${item.origin.path})`,
      ),
      el("dt", {}, "Attributable description sites"),
      el("dd", {}, descriptionAttr),
      el("dt", {}, "Attributable score sites"),
      el("dd", {}, scoreAttr),
    ),
  );

  if (item.attributable.omittedScoreSites.length > 0) {
    children.push(
      el(
        "p",
        {},
        `Score omitted by unchanged sites: ${item.attributable.omittedScoreSites.join(", ")}.`,
      ),
    );
  }

  if (item.skippedCurrentSources.length > 0) {
    children.push(
      el(
        "p",
        {},
        `Skipped previous sources: ${formatSkippedList(item.skippedCurrentSources)}.`,
      ),
    );
  }

  return el("li", {}, ...children);
}

/**
 * Render an accessible plain-text section showing concise notices beside
 * affected selections while leaving unrelated choices intact.
 */
export function selectionSourceSubstitutionSection(
  input: SelectionSourceSubstitutionInput,
): ViewNode {
  const result = analyzeSelectionSourceSubstitution(input);
  const affectedItems = result.items.filter((item) => item.affected);

  if (affectedItems.length === 0) {
    return el(
      "section",
      { "aria-label": "Selection source substitution notices" },
      el("h2", {}, "Selection source changes"),
      el(
        "p",
        {},
        "No selected skills had all description or score sites replaced or omitted.",
      ),
    );
  }

  const unrelatedCount = result.unrelatedSelectedIds.length;
  const summary =
    unrelatedCount === 0
      ? `${affectedItems.length} ${affectedItems.length === 1 ? "selection needs" : "selections need"} source review.`
      : `${affectedItems.length} ${affectedItems.length === 1 ? "selection needs" : "selections need"} source review. ${unrelatedCount} unrelated ${unrelatedCount === 1 ? "choice" : "choices"} unchanged.`;

  return el(
    "section",
    { "aria-label": "Selection source substitution notices" },
    el("h2", {}, "Selection source changes"),
    el("p", {}, summary),
    el("ul", {}, ...affectedItems.map(renderItemSection)),
  );
}

/**
 * Render a standalone PickerView for selection source substitution notices.
 */
export function selectionSourceSubstitutionView(
  input: SelectionSourceSubstitutionInput,
): PickerView {
  const result = analyzeSelectionSourceSubstitution(input);
  const affectedCount = result.affectedCount;
  const announcement =
    affectedCount === 0
      ? "No selection source substitutions detected."
      : `${affectedCount} ${affectedCount === 1 ? "selection affected" : "selections affected"} by source substitution or omitted evidence.`;

  return {
    title: "Selection source changes",
    body: [selectionSourceSubstitutionSection(input)],
    announcement,
  };
}
