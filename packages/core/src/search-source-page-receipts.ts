import type { SkippedSource } from "./parallel-search.ts";
import type { SearchPageSnapshot } from "./search-page-lifecycle.ts";
import {
  summarizePagedSearchProgress,
  type PagedSearchProgressSummary,
} from "./paged-search-progress-summary.ts";

export type SearchSourcePageReceiptStep = {
  readonly page: number;
  readonly newResultCount: number;
};

export type SearchSourcePageReceipt = {
  readonly source: string;
  readonly firstSuccessfulPage: number | null;
  readonly lastSuccessfulPage: number | null;
  readonly steps: readonly SearchSourcePageReceiptStep[];
  readonly skipReason?: SkippedSource["reason"];
  readonly skipMessage?: string;
  readonly retryAt?: number;
};

export type SearchSourcePageReceipts<R> = {
  readonly summary: PagedSearchProgressSummary;
  readonly sources: readonly SearchSourcePageReceipt[];
};

type ObservedProgress = {
  page: number;
  resultCount: number;
};

/** Build read-only per-source page receipts from cumulative lifecycle snapshots. */
export function buildSearchSourcePageReceipts<R>(
  snapshots: readonly SearchPageSnapshot<R>[],
): SearchSourcePageReceipts<R> {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    throw new RangeError("At least one search page snapshot is required.");
  }

  const lastObserved = new Map<string, ObservedProgress>();
  const seenProgress = new Map<string, Set<string>>();
  const stepsBySource = new Map<string, SearchSourcePageReceiptStep[]>();
  const seenSnapshots = new WeakSet<object>();
  for (const snapshot of snapshots) {
    if (seenSnapshots.has(snapshot)) continue;
    seenSnapshots.add(snapshot);
    // The existing summary validates each snapshot and supplies the final totals.
    summarizePagedSearchProgress(snapshot);
    for (const progress of snapshot.progress) {
      const previous = lastObserved.get(progress.source);
      const key = `${progress.page}:${progress.results.length}`;
      const seen = seenProgress.get(progress.source) ?? new Set<string>();
      if (previous === undefined && progress.page !== 1) {
        throw new RangeError(
          "The first observed successful page for a source must be page 1.",
        );
      }
      if (previous !== undefined) {
        if (
          progress.page < previous.page ||
          progress.results.length < previous.resultCount
        ) {
          throw new RangeError("Search page snapshots must be cumulative.");
        }
        if (seen.has(key)) continue;
        if (progress.page === previous.page) {
          if (progress.results.length !== previous.resultCount) {
            throw new RangeError(
              "Result count changed without a successful page advance.",
            );
          }
          continue;
        }
        if (progress.page !== previous.page + 1) {
          throw new RangeError(
            "Newly observed successful pages must advance by one page.",
          );
        }
      }

      const steps = stepsBySource.get(progress.source) ?? [];
      steps.push(
        Object.freeze({
          page: progress.page,
          newResultCount:
            progress.results.length - (previous?.resultCount ?? 0),
        }),
      );
      stepsBySource.set(progress.source, steps);
      lastObserved.set(progress.source, {
        page: progress.page,
        resultCount: progress.results.length,
      });
      seen.add(key);
      seenProgress.set(progress.source, seen);
    }
  }

  const finalSnapshot = snapshots.reduce((latest, snapshot) =>
    snapshot.round > latest.round ? snapshot : latest,
  );
  const summary = summarizePagedSearchProgress(finalSnapshot);
  const sources = summary.sources.map((source) => {
    const steps = stepsBySource.get(source.source) ?? [];
    return Object.freeze({
      source: source.source,
      firstSuccessfulPage: steps[0]?.page ?? null,
      lastSuccessfulPage: steps.at(-1)?.page ?? null,
      steps: Object.freeze([...steps]),
      ...(source.skipReason === undefined
        ? {}
        : {
            skipReason: source.skipReason,
            skipMessage: source.skipMessage,
            ...(source.retryAt === undefined
              ? {}
              : { retryAt: source.retryAt }),
          }),
    });
  });

  return Object.freeze({ summary, sources: Object.freeze(sources) });
}
