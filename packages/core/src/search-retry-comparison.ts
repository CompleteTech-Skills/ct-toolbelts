import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type SearchRetryComparison = {
  newlyResponding: string[];
  continuedFailures: {
    source: string;
    previous: SkippedSource;
    current: SkippedSource;
  }[];
  newlySkipped: SkippedSource[];
  absent: string[];
};

/** Summarizes source status changes between two attempts of the same query. */
export function compareSearchRetries<R>(
  previous: SearchAllResult<R>,
  current: SearchAllResult<R>,
): SearchRetryComparison {
  const previousFound = new Set(previous.found.map(({ source }) => source));
  const previousSkipped = new Map(
    previous.skipped.map((source) => [source.source, source]),
  );
  const currentNames = new Set([
    ...current.found.map(({ source }) => source),
    ...current.skipped.map(({ source }) => source),
  ]);

  const newlyResponding: string[] = [];
  const continuedFailures: SearchRetryComparison["continuedFailures"] = [];
  const newlySkipped: SkippedSource[] = [];

  for (const { source } of current.found) {
    if (!previousFound.has(source)) newlyResponding.push(source);
  }

  for (const source of current.skipped) {
    const oldFailure = previousSkipped.get(source.source);
    if (oldFailure) {
      continuedFailures.push({
        source: source.source,
        previous: oldFailure,
        current: source,
      });
    } else {
      newlySkipped.push(source);
    }
  }

  return {
    newlyResponding,
    continuedFailures,
    newlySkipped,
    absent: [...previousNames(previous)].filter(
      (source) => !currentNames.has(source),
    ),
  };
}

function previousNames<R>(result: SearchAllResult<R>): string[] {
  return [
    ...result.found.map(({ source }) => source),
    ...result.skipped.map(({ source }) => source),
  ];
}
