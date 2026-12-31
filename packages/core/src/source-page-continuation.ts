import {
  searchAllSources,
  type SearchAllResult,
  type SearchSource,
  type SkippedSource,
  type StartTimer,
} from "./parallel-search.ts";

export type SourcePageProgress<R> = {
  source: string;
  page: number;
  results: readonly R[];
  more: boolean;
  /** Last successful page's pagination advertisement, retained after a failure. */
  lastSuccessfulMore?: boolean;
};

export type SourcePageState<R> = {
  progress: SourcePageProgress<R>[];
  skipped: SkippedSource[];
};

export type SourcePageContinuationResult<R> = SearchAllResult<R> & {
  progress: SourcePageProgress<R>[];
};

/** Fetch one further page for each source whose latest successful page has more results. */
export async function continueSourcePages<I extends { page?: number }, R>(
  sources: readonly SearchSource<I, R>[],
  input: I,
  state: SourcePageState<R>,
  options: {
    timeLimitMs: number;
    startTimer?: StartTimer;
    signal?: AbortSignal;
  },
): Promise<SourcePageContinuationResult<R>> {
  const sourceByName = new Map(
    sources.map((source) => [source.source, source]),
  );
  const knownNames = new Set<string>();
  for (const progress of state.progress) {
    if (
      knownNames.has(progress.source) ||
      !sourceByName.has(progress.source) ||
      !Number.isSafeInteger(progress.page) ||
      progress.page < 1 ||
      typeof progress.more !== "boolean" ||
      (progress.lastSuccessfulMore !== undefined &&
        typeof progress.lastSuccessfulMore !== "boolean") ||
      !Array.isArray(progress.results)
    ) {
      throw new RangeError("Invalid source page progress.");
    }
    knownNames.add(progress.source);
  }

  const alreadySkipped = new Set(state.skipped.map(({ source }) => source));
  const continuing = state.progress.filter(
    ({ source, more }) => more && !alreadySkipped.has(source),
  );
  const next = await searchAllSources(
    continuing.map((progress) => {
      const source = sourceByName.get(progress.source)!;
      const pageInput = { ...input, page: progress.page + 1 } as I;
      return {
        source: source.source,
        search: (_sharedInput: I, signal?: AbortSignal) =>
          source.search(pageInput, signal),
      };
    }),
    input,
    options,
  );

  const nextByName = new Map(next.found.map((entry) => [entry.source, entry]));
  const skippedByName = new Map(
    next.skipped.map((entry) => [entry.source, entry]),
  );
  const progress = state.progress.map((previous) => {
    const answer = nextByName.get(previous.source);
    if (answer) {
      return {
        source: previous.source,
        page: previous.page + 1,
        results: [...previous.results, ...answer.results],
        more: answer.more,
        lastSuccessfulMore: answer.more,
      };
    }
    if (skippedByName.has(previous.source)) {
      return {
        ...previous,
        more: false,
        lastSuccessfulMore: previous.lastSuccessfulMore ?? previous.more,
      };
    }
    return { ...previous, results: [...previous.results] };
  });
  const skipped = [
    ...state.skipped,
    ...next.skipped.filter(({ source }) => !alreadySkipped.has(source)),
  ];

  return {
    found: progress.map(({ source, results, more }) => ({
      source,
      results: [...results],
      more,
    })),
    skipped,
    progress,
  };
}
