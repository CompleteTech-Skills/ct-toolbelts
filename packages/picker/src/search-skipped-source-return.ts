import type {
  SearchAllResult,
  SkippedSource,
} from "../../core/src/parallel-search.ts";

export type CompletedSourceSearch<R> = {
  query: string;
  requestedSources: readonly string[];
  outcome: SearchAllResult<R>;
};

export type SearchSkippedSourceReturn = {
  queryChanged: boolean;
  contributingMatches: readonly { source: string; count: number }[];
  answeredWithoutMatches: readonly string[];
  continuingFailures: readonly SkippedSource[];
  removedSources: readonly string[];
  newlySkippedSources: readonly SkippedSource[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Compares completed searches without treating removed sources as empty replies. */
export function searchSkippedSourceReturn<R>(
  previous: CompletedSourceSearch<R>,
  current: CompletedSourceSearch<R>,
): SearchSkippedSourceReturn {
  const queryChanged = previous.query !== current.query;
  const currentRequested = new Set(current.requestedSources);
  const previousSkipped = new Set(
    previous.outcome.skipped.map(({ source }) => source),
  );
  const currentFound = new Map(
    current.outcome.found.map(({ source, results }) => [source, results]),
  );
  const currentSkipped = new Map(
    current.outcome.skipped.map((entry) => [entry.source, entry]),
  );

  const contributingMatches: { source: string; count: number }[] = [];
  const answeredWithoutMatches: string[] = [];
  const continuingFailures: SkippedSource[] = [];
  const removedSources: string[] = [];
  const newlySkippedSources: SkippedSource[] = [];

  for (const source of previousSkipped) {
    if (!currentRequested.has(source)) {
      removedSources.push(source);
      continue;
    }
    const failure = currentSkipped.get(source);
    if (failure) {
      continuingFailures.push({ ...failure });
      continue;
    }
    if (queryChanged) continue;

    const results = currentFound.get(source);
    if (results !== undefined) {
      if (results.length > 0)
        contributingMatches.push({ source, count: results.length });
      else answeredWithoutMatches.push(source);
      continue;
    }
  }

  for (const [source, failure] of currentSkipped) {
    if (previousSkipped.has(source)) continue;
    newlySkippedSources.push({ ...failure });
  }

  contributingMatches.sort((a, b) => compare(a.source, b.source));
  answeredWithoutMatches.sort(compare);
  continuingFailures.sort((a, b) => compare(a.source, b.source));
  removedSources.sort(compare);
  newlySkippedSources.sort((a, b) => compare(a.source, b.source));

  return {
    queryChanged,
    contributingMatches,
    answeredWithoutMatches,
    continuingFailures,
    removedSources,
    newlySkippedSources,
  };
}
