import {
  searchAllSources,
  type FoundSource,
  type SearchAllResult,
  type SearchSource,
  type SkippedSource,
  type SourceOutcome,
  type StartTimer,
} from "./parallel-search.ts";

export type ParallelProgressSnapshot<R> = {
  readonly found: readonly FoundSource<R>[];
  readonly skipped: readonly SkippedSource[];
  readonly pending: readonly string[];
  readonly cancelled: boolean;
};

export type ParallelProgressRun<R> = {
  readonly result: Promise<SearchAllResult<R>>;
  snapshot(): ParallelProgressSnapshot<R>;
};

function copyOutcome<R>(
  outcome: SourceOutcome<R>,
): FoundSource<R> | SkippedSource {
  if (outcome.status === "found") {
    return Object.freeze({
      source: outcome.source,
      results: Object.freeze([...outcome.results]) as unknown as R[],
      more: outcome.more,
    });
  }
  return Object.freeze({
    source: outcome.source,
    reason: outcome.reason,
    message: outcome.message,
    ...(outcome.retryAt === undefined ? {} : { retryAt: outcome.retryAt }),
  });
}

/** Run all sources while exposing stable, configured-order progress snapshots. */
export function searchAllSourcesWithProgress<I, R>(
  sources: readonly SearchSource<I, R>[],
  input: I,
  options: {
    timeLimitMs: number;
    startTimer?: StartTimer;
    signal?: AbortSignal;
  },
): ParallelProgressRun<R> {
  const sourceNames = sources.map((source) => source.source);
  const outcomes = new Map<string, FoundSource<R> | SkippedSource>();
  let cancelled = false;

  const snapshot = (): ParallelProgressSnapshot<R> => {
    const found: FoundSource<R>[] = [];
    const skipped: SkippedSource[] = [];
    const pending: string[] = [];
    for (const source of sourceNames) {
      const outcome = outcomes.get(source);
      if (!outcome) {
        if (!cancelled) pending.push(source);
      } else if ("results" in outcome) {
        found.push(outcome);
      } else {
        skipped.push(outcome);
      }
    }
    return Object.freeze({
      found: Object.freeze(found),
      skipped: Object.freeze(skipped),
      pending: Object.freeze(pending),
      cancelled,
    });
  };

  const result = searchAllSources(sources, input, {
    ...options,
    onSource(outcome) {
      outcomes.set(outcome.source, copyOutcome(outcome));
    },
  }).catch((error: unknown) => {
    if (options.signal?.aborted) cancelled = true;
    throw error;
  });

  return Object.freeze({ result, snapshot });
}
