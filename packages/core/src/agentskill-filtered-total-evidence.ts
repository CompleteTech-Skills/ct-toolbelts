import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import {
  summarizeConnectorTotalHistory,
  type ConnectorTotalChange,
  type ConnectorTotalHistoryEntry,
  type ConnectorTotalSnapshot,
} from "./connector-total-history.ts";

export type AgentskillSourceTotalStatus = "missing" | "approximate" | "exact";

export type AgentskillFilteredCountEvidence =
  "complete-local-scan" | "partial-local-scan";

export type AgentskillFilteredTotalOptions = {
  ownerFilter?: string;
};

export type AgentskillFilteredTotalPageSummary = {
  page: number;
  ok: boolean;
  sourceTotal: ConnectorTotalSnapshot | null;
  sourceTotalStatus: AgentskillSourceTotalStatus;
  matchedReturned: number | null;
  dropped: number | null;
  more: boolean | null;
  canContinueToNextPage: boolean;
  securityScoreCount: number | null;
  zeroSecurityScoreCount: number | null;
};

export type AgentskillFilteredTotalSummary = {
  query: string;
  ownerFilterApplied: boolean;
  ownerFilter: string | null;
  seenMatches: number;
  droppedCount: number;
  pagesScanned: number;
  successfulPages: number;
  failedPages: number;
  emptyMatchingPagesWithMore: number[];
  reachedLaterMatchAfterEmptyPage: boolean;
  hasMoreResults: boolean;
  nextPage: number | null;
  canContinuePaging: boolean;
  securityScoreCount: number;
  zeroSecurityScoreCount: number;
  sourceTotal: {
    latest: ConnectorTotalSnapshot | null;
    status: AgentskillSourceTotalStatus;
    scope: "whole-query";
    representsExactFilteredCount: boolean;
    changes: ConnectorTotalChange[];
  };
  filteredCount: {
    seen: number;
    exactEvidence: AgentskillFilteredCountEvidence;
    isExactCompleteScan: boolean;
  };
  pages: AgentskillFilteredTotalPageSummary[];
};

const SECURITY_SCORE_LABEL = "agentskill.sh security score";

function totalStatus(
  total: ConnectorTotalSnapshot | null,
): AgentskillSourceTotalStatus {
  if (total === null) return "missing";
  return total.exact ? "exact" : "approximate";
}

function countSecurityScores(listings: readonly SourceListing[]): {
  securityScoreCount: number;
  zeroSecurityScoreCount: number;
} {
  let securityScoreCount = 0;
  let zeroSecurityScoreCount = 0;
  for (const listing of listings) {
    const score = listing.scores.find(
      (item) =>
        item.label === SECURITY_SCORE_LABEL &&
        typeof item.value === "number" &&
        Number.isFinite(item.value) &&
        item.value >= 0 &&
        item.value <= 100,
    );
    if (score !== undefined) {
      securityScoreCount += 1;
      if (score.value === 0) zeroSecurityScoreCount += 1;
    }
  }
  return { securityScoreCount, zeroSecurityScoreCount };
}

function isContiguousFromFirstPage(
  pages: readonly AgentskillFilteredTotalPageSummary[],
): boolean {
  if (pages.length === 0 || pages[0].page !== 1) return false;
  for (let i = 1; i < pages.length; i += 1) {
    if (pages[i].page !== pages[i - 1].page + 1) return false;
  }
  return true;
}

/**
 * Summarizes agentskill.sh connector replay results when an owner filter is
 * applied locally, distinguishing the endpoint's whole-query total from the
 * matches actually seen and checking pagination reachability.
 */
export function summarizeAgentskillFilteredTotals(
  entries: readonly ConnectorTotalHistoryEntry[],
  options: AgentskillFilteredTotalOptions = {},
): AgentskillFilteredTotalSummary[] {
  const ownerFilter =
    options.ownerFilter === undefined ? null : options.ownerFilter.trim();
  if (options.ownerFilter !== undefined && ownerFilter === "") {
    throw new RangeError("ownerFilter must be a non-empty string when given.");
  }
  const ownerFilterApplied = ownerFilter !== null;

  const histories = summarizeConnectorTotalHistory(entries);
  const entriesByQueryAndPage = new Map<string, ConnectorTotalHistoryEntry>();
  for (const entry of entries) {
    entriesByQueryAndPage.set(`${entry.query}\0${entry.page}`, entry);
  }

  return histories.map((history) => {
    let seenMatches = 0;
    let droppedCount = 0;
    let successfulPages = 0;
    let failedPages = 0;
    let securityScoreCount = 0;
    let zeroSecurityScoreCount = 0;
    const emptyMatchingPagesWithMore: number[] = [];
    let sawEmptyPageWithMore = false;
    let reachedLaterMatchAfterEmptyPage = false;
    let latestSourceTotal: ConnectorTotalSnapshot | null = null;

    const pages: AgentskillFilteredTotalPageSummary[] = history.pages.map(
      (page) => {
        const entry = entriesByQueryAndPage.get(
          `${history.query}\0${page.page}`,
        );
        if (entry === undefined || !entry.result.ok) {
          failedPages += 1;
          return {
            page: page.page,
            ok: false,
            sourceTotal: null,
            sourceTotalStatus: "missing",
            matchedReturned: null,
            dropped: null,
            more: null,
            canContinueToNextPage: false,
            securityScoreCount: null,
            zeroSecurityScoreCount: null,
          };
        }

        successfulPages += 1;
        const matchedReturned = page.returned ?? 0;
        const dropped = page.dropped ?? 0;
        const more = page.more ?? false;
        seenMatches += matchedReturned;
        droppedCount += dropped;

        if (matchedReturned === 0 && more) {
          emptyMatchingPagesWithMore.push(page.page);
          sawEmptyPageWithMore = true;
        } else if (sawEmptyPageWithMore && matchedReturned > 0) {
          reachedLaterMatchAfterEmptyPage = true;
        }

        if (page.total !== null) {
          latestSourceTotal = { ...page.total };
        }

        const scoreCounts = countSecurityScores(entry.result.results);
        securityScoreCount += scoreCounts.securityScoreCount;
        zeroSecurityScoreCount += scoreCounts.zeroSecurityScoreCount;

        return {
          page: page.page,
          ok: true,
          sourceTotal: page.total === null ? null : { ...page.total },
          sourceTotalStatus: totalStatus(page.total),
          matchedReturned,
          dropped,
          more,
          canContinueToNextPage: more,
          securityScoreCount: scoreCounts.securityScoreCount,
          zeroSecurityScoreCount: scoreCounts.zeroSecurityScoreCount,
        };
      },
    );

    const lastPage = pages.length > 0 ? pages[pages.length - 1] : undefined;
    const hasMoreResults =
      lastPage !== undefined && lastPage.ok && lastPage.more === true;
    const nextPage =
      hasMoreResults && lastPage !== undefined ? lastPage.page + 1 : null;
    const canContinuePaging = hasMoreResults && nextPage !== null;

    const completeLocalScan =
      failedPages === 0 &&
      isContiguousFromFirstPage(pages) &&
      lastPage !== undefined &&
      lastPage.ok &&
      lastPage.more === false;

    const latestTotalStatus = totalStatus(latestSourceTotal);
    const sourceTotalRepresentsExactFilteredCount =
      !ownerFilterApplied &&
      completeLocalScan &&
      droppedCount === 0 &&
      latestSourceTotal !== null &&
      latestTotalStatus === "exact" &&
      (latestSourceTotal as ConnectorTotalSnapshot).count === seenMatches;

    return {
      query: history.query,
      ownerFilterApplied,
      ownerFilter,
      seenMatches,
      droppedCount,
      pagesScanned: pages.length,
      successfulPages,
      failedPages,
      emptyMatchingPagesWithMore,
      reachedLaterMatchAfterEmptyPage,
      hasMoreResults,
      nextPage,
      canContinuePaging,
      securityScoreCount,
      zeroSecurityScoreCount,
      sourceTotal: {
        latest: latestSourceTotal,
        status: latestTotalStatus,
        scope: "whole-query",
        representsExactFilteredCount: sourceTotalRepresentsExactFilteredCount,
        changes: history.changes,
      },
      filteredCount: {
        seen: seenMatches,
        exactEvidence: completeLocalScan
          ? "complete-local-scan"
          : "partial-local-scan",
        isExactCompleteScan: completeLocalScan,
      },
      pages,
    };
  });
}

/**
 * Formats a concise, honest count summary that never describes an unverified
 * whole-query source total as an exact filtered count.
 */
export function formatAgentskillCountSummary(
  summary: AgentskillFilteredTotalSummary,
): string {
  const matchLabel =
    summary.seenMatches === 1
      ? "1 matching skill seen"
      : `${summary.seenMatches} matching skills seen`;

  let totalLabel: string;
  if (summary.sourceTotal.latest === null) {
    totalLabel = "source total unavailable";
  } else if (summary.sourceTotal.status === "approximate") {
    totalLabel = `whole-query total ~${summary.sourceTotal.latest.count} (approximate; not filtered count)`;
  } else if (summary.sourceTotal.representsExactFilteredCount) {
    totalLabel = `source total ${summary.sourceTotal.latest.count}`;
  } else {
    totalLabel = `whole-query total ${summary.sourceTotal.latest.count} (unfiltered; not filtered count)`;
  }

  const parts = [matchLabel, totalLabel];
  if (summary.canContinuePaging && summary.nextPage !== null) {
    parts.push(`more results available on page ${summary.nextPage}`);
  } else if (summary.failedPages > 0) {
    parts.push("scan incomplete");
  }
  return parts.join("; ");
}
