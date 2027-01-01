import {
  searchAllSources,
  type SearchAllResult,
  type SearchSource,
  type StartTimer,
} from "./parallel-search.ts";

export type ProgressiveRetryOptions<I = unknown> = {
  timeLimitMs: number;
  startTimer?: StartTimer;
  signal?: AbortSignal;
  copyInput?: (input: I) => I;
};

/** Retry a caller-selected subset of skipped sources from a completed search. */
export async function retrySkippedSources<I, R>(
  sources: readonly SearchSource<I, R>[],
  input: I,
  previous: SearchAllResult<R>,
  selectedSources: readonly string[],
  options: ProgressiveRetryOptions<I>,
): Promise<SearchAllResult<R>> {
  const sourceNames = sources.map(({ source }) => source);
  const sourceNameSet = new Set(sourceNames);
  if (sourceNameSet.size !== sourceNames.length) {
    throw new RangeError("source names must be unique");
  }

  const outcomes = new Map<
    string,
    SearchAllResult<R>["found"][number] | SearchAllResult<R>["skipped"][number]
  >();
  for (const outcome of [...previous.found, ...previous.skipped]) {
    if (!sourceNameSet.has(outcome.source) || outcomes.has(outcome.source)) {
      throw new RangeError("previous result must match original sources");
    }
    outcomes.set(outcome.source, cloneOutcome(outcome));
  }
  if (outcomes.size !== sourceNames.length) {
    throw new RangeError("previous result must match original sources");
  }

  const skippedNames = new Set(previous.skipped.map(({ source }) => source));
  const selected = new Set<string>();
  for (const name of selectedSources) {
    if (selected.has(name)) {
      throw new RangeError("selected sources must be unique");
    }
    selected.add(name);
    if (!sourceNameSet.has(name)) {
      throw new RangeError("selected source must match an original source");
    }
    if (!skippedNames.has(name)) {
      throw new RangeError(
        "selected source must be skipped in previous result",
      );
    }
  }

  if (selected.size === 0) return copyInSourceOrder(sourceNames, outcomes);

  const fresh = await searchAllSources(
    sources.filter(({ source }) => selected.has(source)),
    input,
    options,
  );
  for (const outcome of [...fresh.found, ...fresh.skipped]) {
    outcomes.set(outcome.source, outcome);
  }
  return copyInSourceOrder(sourceNames, outcomes);
}

function cloneOutcome<R>(
  outcome:
    SearchAllResult<R>["found"][number] | SearchAllResult<R>["skipped"][number],
): SearchAllResult<R>["found"][number] | SearchAllResult<R>["skipped"][number] {
  if ("results" in outcome) {
    return { ...outcome, results: [...outcome.results] };
  }
  return { ...outcome };
}

function copyInSourceOrder<R>(
  sourceNames: readonly string[],
  outcomes: ReadonlyMap<
    string,
    SearchAllResult<R>["found"][number] | SearchAllResult<R>["skipped"][number]
  >,
): SearchAllResult<R> {
  const found: SearchAllResult<R>["found"] = [];
  const skipped: SearchAllResult<R>["skipped"] = [];
  for (const source of sourceNames) {
    const outcome = outcomes.get(source);
    if (!outcome)
      throw new RangeError("previous result must match original sources");
    const copy = cloneOutcome(outcome);
    if ("results" in copy) {
      found.push(copy);
    } else {
      skipped.push(copy);
    }
  }
  return { found, skipped };
}
