import {
  searchAllSources,
  type SearchAllResult,
  type SearchSource,
  type StartTimer,
} from "./parallel-search.ts";
import {
  continueSourcePages,
  type SourcePageProgress,
  type SourcePageState,
} from "./source-page-continuation.ts";

const MAX_TIMER_MS = 2_147_483_647;

export type SearchPageLifecycleOptions = {
  timeLimitMs: number;
  startTimer?: StartTimer;
  signal?: AbortSignal;
};

export type SearchPageNextOptions = {
  timeLimitMs?: number;
  startTimer?: StartTimer;
  signal?: AbortSignal;
};

export type SearchPageSnapshot<R> = SearchAllResult<R> & {
  readonly progress: readonly SourcePageProgress<R>[];
  readonly hasMore: boolean;
  readonly round: number;
};

export type SearchPageLifecycle<R> = {
  snapshot(): SearchPageSnapshot<R>;
  lastSuccessfulMoreBySource(): Readonly<Record<string, boolean>> | undefined;
  next(options?: SearchPageNextOptions): Promise<SearchPageSnapshot<R>>;
  readonly hasMore: boolean;
};

function assertValidTimeLimit(timeLimitMs: number): void {
  if (
    !Number.isFinite(timeLimitMs) ||
    timeLimitMs < 1 ||
    timeLimitMs > MAX_TIMER_MS
  ) {
    throw new RangeError(
      "timeLimitMs must be between 1 and 2147483647 milliseconds",
    );
  }
}

function cloneResults<R>(results: readonly R[]): R[] {
  return results.map((result) => structuredClone(result));
}

function cloneState<R>(state: SourcePageState<R>): SourcePageState<R> {
  return {
    progress: state.progress.map((entry) => ({
      source: entry.source,
      page: entry.page,
      results: cloneResults(entry.results),
      more: entry.more,
    })),
    skipped: state.skipped.map((entry) => ({ ...entry })),
    ...(state.lastSuccessfulMoreBySource === undefined
      ? {}
      : {
          lastSuccessfulMoreBySource: {
            ...state.lastSuccessfulMoreBySource,
          },
        }),
  };
}

function hasContinuingSources<R>(state: SourcePageState<R>): boolean {
  const skipped = new Set(state.skipped.map((entry) => entry.source));
  return state.progress.some(
    (entry) => entry.more && !skipped.has(entry.source),
  );
}

function buildSnapshot<R>(
  state: SourcePageState<R>,
  round: number,
  shared = false,
): SearchPageSnapshot<R> {
  const snapshot = {
    get found() {
      return state.progress.map(({ source, results, more }) => ({
        source,
        results: cloneResults(results),
        more,
      }));
    },
    get skipped() {
      return state.skipped.map((entry) => ({ ...entry }));
    },
    get progress() {
      return structuredClone(state.progress);
    },
    hasMore: hasContinuingSources(state),
    round,
  };

  // A shared promise has one fulfillment value. Keep the getters for joined
  // callers, but materialize ordinary snapshots once for a single reader.
  return shared ? Object.freeze(snapshot) : { ...snapshot };
}

/**
 * Run page 1 across all sources with searchAllSources, initialize continuation
 * progress from the successful first pages while preserving named failures, and
 * return a lifecycle that advances only continuing sources via continueSourcePages.
 */
export async function startSearchPageLifecycle<I extends { page?: number }, R>(
  sources: readonly SearchSource<I, R>[],
  input: I,
  options: SearchPageLifecycleOptions,
): Promise<SearchPageLifecycle<R>> {
  const baseInput = { ...input, page: 1 } as I;
  const sourceList = [...sources];
  const initial = await searchAllSources(sourceList, baseInput, options);

  let current: SourcePageState<R> = {
    progress: initial.found.map((entry) => ({
      source: entry.source,
      page: 1,
      results: cloneResults(entry.results),
      more: entry.more,
    })),
    skipped: initial.skipped.map((entry) => ({ ...entry })),
  };
  let round = 1;
  let joinInFlight: (() => Promise<SearchPageSnapshot<R>>) | undefined;

  return {
    snapshot(): SearchPageSnapshot<R> {
      return buildSnapshot(current, round);
    },
    lastSuccessfulMoreBySource():
      Readonly<Record<string, boolean>> | undefined {
      return current.lastSuccessfulMoreBySource === undefined
        ? undefined
        : { ...current.lastSuccessfulMoreBySource };
    },
    get hasMore(): boolean {
      return hasContinuingSources(current);
    },
    next(nextOptions?: SearchPageNextOptions): Promise<SearchPageSnapshot<R>> {
      const timeLimitMs = nextOptions?.timeLimitMs ?? options.timeLimitMs;
      assertValidTimeLimit(timeLimitMs);

      if (nextOptions?.signal?.aborted) {
        return Promise.reject(nextOptions.signal.reason);
      }

      if (joinInFlight !== undefined) return joinInFlight();

      if (!hasContinuingSources(current)) {
        return Promise.resolve(buildSnapshot(current, round));
      }

      const startTimer = nextOptions?.startTimer ?? options.startTimer;
      let joined = false;
      const run = continueSourcePages(
        sourceList,
        baseInput,
        cloneState(current),
        {
          timeLimitMs,
          ...(startTimer === undefined ? {} : { startTimer }),
          ...(nextOptions?.signal === undefined
            ? {}
            : { signal: nextOptions.signal }),
        },
      ).then(
        (result) => {
          current = {
            progress: result.progress.map((entry) => ({
              source: entry.source,
              page: entry.page,
              results: cloneResults(entry.results),
              more: entry.more,
            })),
            skipped: result.skipped.map((entry) => ({ ...entry })),
            ...(result.lastSuccessfulMoreBySource === undefined
              ? {}
              : {
                  lastSuccessfulMoreBySource: {
                    ...result.lastSuccessfulMoreBySource,
                  },
                }),
          };
          round += 1;
          joinInFlight = undefined;
          return buildSnapshot(current, round, joined);
        },
        (error) => {
          joinInFlight = undefined;
          throw error;
        },
      );

      joinInFlight = () => {
        joined = true;
        return run;
      };
      return run;
    },
  };
}
