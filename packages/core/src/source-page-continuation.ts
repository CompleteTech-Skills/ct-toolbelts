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
};

export type SourcePageState<R> = {
  progress: SourcePageProgress<R>[];
  skipped: SkippedSource[];
  /** Last successful pagination advertisements for sources that have since failed. */
  lastSuccessfulMoreBySource?: Readonly<Record<string, boolean>>;
};

export type SourcePageContinuationResult<R> = SearchAllResult<R> & {
  progress: SourcePageProgress<R>[];
  lastSuccessfulMoreBySource?: Readonly<Record<string, boolean>>;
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
  const sourceByName = new Map<string, SearchSource<I, R>>();
  for (const source of sources) {
    if (sourceByName.has(source.source)) {
      throw new RangeError("source names must be unique");
    }
    sourceByName.set(source.source, source);
  }
  const progressSnapshot: SourcePageProgress<R>[] = [];
  const knownNames = new Set<string>();
  for (const progress of state.progress) {
    const { source, page, results, more } = progress;
    if (
      knownNames.has(source) ||
      !sourceByName.has(source) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      typeof more !== "boolean" ||
      !Array.isArray(results)
    ) {
      throw new RangeError("Invalid source page progress.");
    }
    knownNames.add(source);
    progressSnapshot.push({
      source,
      page,
      results: [...results],
      more,
    });
  }

  const priorSkipped: SkippedSource[] = state.skipped.map((entry) => ({
    ...entry,
  }));
  const alreadySkipped = new Set(priorSkipped.map(({ source }) => source));
  const lastSuccessfulMoreBySource: Record<string, boolean> = {
    ...state.lastSuccessfulMoreBySource,
  };
  const continuing = progressSnapshot.filter(
    ({ source, more }) => more && !alreadySkipped.has(source),
  );
  const nextPages = continuing.map((progress) => {
    const nextPage = progress.page + 1;
    if (!Number.isSafeInteger(nextPage)) {
      throw new RangeError("Next source page must be a safe integer.");
    }
    return {
      progress,
      nextPage,
      source: sourceByName.get(progress.source)!,
    };
  });
  const next = await searchAllSources(
    nextPages.map(({ nextPage, source }) => {
      const pageInput = { ...input, page: nextPage } as I;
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
  const progress = progressSnapshot.map((previous) => {
    const answer = nextByName.get(previous.source);
    if (answer) {
      delete lastSuccessfulMoreBySource[previous.source];
      return {
        source: previous.source,
        page: previous.page + 1,
        results: [...previous.results, ...answer.results],
        more: answer.more,
      };
    }
    if (skippedByName.has(previous.source)) {
      lastSuccessfulMoreBySource[previous.source] =
        lastSuccessfulMoreBySource[previous.source] ?? previous.more;
      return {
        source: previous.source,
        page: previous.page,
        results: [...previous.results],
        more: false,
      };
    }
    return {
      source: previous.source,
      page: previous.page,
      results: [...previous.results],
      more: previous.more,
    };
  });
  const skipped = [
    ...priorSkipped,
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
    ...(Object.keys(lastSuccessfulMoreBySource).length === 0
      ? {}
      : { lastSuccessfulMoreBySource }),
  };
}
