import type { SkippedSource } from "./parallel-search.ts";
import type { SearchPageSnapshot } from "./search-page-lifecycle.ts";
import {
  analyzeSourcePageCycleHistory,
  type ResultIdentity,
  type SourcePageCycleHistoryReport,
  type SourcePageCycleSourceReport,
  type SourcePageHistoryEntry,
} from "./source-page-cycle-history.ts";

export type ParallelCycleLatestOutcome =
  | { readonly status: "found"; readonly page: number; readonly more: boolean }
  | { readonly status: "skipped"; readonly skip: SkippedSource }
  | { readonly status: "not-observed" };

export type ParallelCycleRecoverySourceReport = SourcePageCycleSourceReport & {
  readonly firstSuccessfulPageAfterCycle: SourcePageHistoryEntry | null;
  readonly intermediateSkips: readonly SkippedSource[];
  readonly latestOutcome: ParallelCycleLatestOutcome;
};

export type ParallelCycleRecoveryReport = {
  readonly history: SourcePageCycleHistoryReport;
  readonly recoveredCount: number;
  readonly sources: readonly ParallelCycleRecoverySourceReport[];
};

function copySkip(skip: SkippedSource): SkippedSource {
  return Object.freeze({
    source: skip.source,
    reason: skip.reason,
    message: skip.message,
    ...(skip.retryAt === undefined ? {} : { retryAt: skip.retryAt }),
  });
}

/**
 * Summarize whether each source returned a page with new identities after its
 * first detected cycle, retaining the original history and subsequent outcomes.
 */
export function analyzeParallelCycleRecovery<R>(
  snapshots: readonly SearchPageSnapshot<R>[],
  getIdentity: ResultIdentity<R>,
): ParallelCycleRecoveryReport {
  const history = analyzeSourcePageCycleHistory(snapshots, getIdentity);
  const sources = history.sources.map((source) => {
    const cycleEndRound = source.firstRepeatedSpan?.repeatedSpan.endRound;
    const firstSuccessfulPageAfterCycle =
      cycleEndRound === undefined
        ? null
        : (source.pages.find(
            (page) => page.round > cycleEndRound && page.hasNewIdentities,
          ) ?? null);

    const intermediateSkips: SkippedSource[] = [];
    let latestOutcome: ParallelCycleLatestOutcome = { status: "not-observed" };
    for (const snapshot of snapshots) {
      const progress = snapshot.progress.find(
        (entry) => entry.source === source.source,
      );
      const skipped = snapshot.skipped.find(
        (entry) => entry.source === source.source,
      );
      if (progress !== undefined) {
        latestOutcome = {
          status: "found",
          page: progress.page,
          more: progress.more,
        };
      } else if (skipped !== undefined) {
        const copy = copySkip(skipped);
        latestOutcome = { status: "skipped", skip: copy };
        if (cycleEndRound === undefined || snapshot.round > cycleEndRound) {
          intermediateSkips.push(copy);
        }
      }
    }

    return Object.freeze({
      ...source,
      firstSuccessfulPageAfterCycle,
      intermediateSkips: Object.freeze(intermediateSkips),
      latestOutcome: Object.freeze(latestOutcome),
    });
  });

  return Object.freeze({
    history,
    recoveredCount: sources.filter(
      (source) => source.firstSuccessfulPageAfterCycle !== null,
    ).length,
    sources: Object.freeze(sources),
  });
}
