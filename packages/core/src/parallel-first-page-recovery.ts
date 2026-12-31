import {
  searchAllSources,
  type SearchAllResult,
  type SearchSource,
  type StartTimer,
} from "./parallel-search.ts";

export type FirstPageSnapshot<I, R> = {
  readonly request: I;
  readonly result: SearchAllResult<R>;
};

export type FirstPageRecoveryOptions = {
  timeLimitMs: number;
  startTimer?: StartTimer;
  signal?: AbortSignal;
};

/** Re-run selected failed first-page sources for the same request. */
export async function recoverFirstPage<I, R>(
  sources: readonly SearchSource<I, R>[],
  request: I,
  previous: FirstPageSnapshot<I, R>,
  selectedSources: readonly string[],
  options: FirstPageRecoveryOptions,
): Promise<FirstPageSnapshot<I, R>> {
  if (!sameValue(request, previous.request)) {
    throw new RangeError("recovery request must match the original request");
  }

  const sourceNames = sources.map(({ source }) => source);
  const sourceNameSet = new Set(sourceNames);
  if (sourceNameSet.size !== sourceNames.length) {
    throw new RangeError("source names must be unique");
  }

  const outcomes = new Map<
    string,
    SearchAllResult<R>["found"][number] | SearchAllResult<R>["skipped"][number]
  >();
  for (const outcome of [
    ...previous.result.found,
    ...previous.result.skipped,
  ]) {
    if (!sourceNameSet.has(outcome.source) || outcomes.has(outcome.source)) {
      throw new RangeError("previous result must match original sources");
    }
    outcomes.set(outcome.source, outcome);
  }
  if (outcomes.size !== sourceNames.length) {
    throw new RangeError("previous result must match original sources");
  }

  const selected = new Set<string>();
  for (const name of selectedSources) {
    if (selected.has(name)) {
      throw new RangeError("selected sources must be unique");
    }
    selected.add(name);
    if (!sourceNameSet.has(name)) {
      throw new RangeError("selected source must match an original source");
    }
    if (!previous.result.skipped.some((entry) => entry.source === name)) {
      throw new RangeError(
        "selected source must be skipped in previous result",
      );
    }
  }

  if (selected.size > 0) {
    const fresh = await searchAllSources(
      sources.filter(({ source }) => selected.has(source)),
      request,
      options,
    );
    for (const outcome of [...fresh.found, ...fresh.skipped]) {
      outcomes.set(outcome.source, outcome);
    }
  }

  const found: SearchAllResult<R>["found"] = [];
  const skipped: SearchAllResult<R>["skipped"] = [];
  for (const source of sourceNames) {
    const outcome = outcomes.get(source);
    if (!outcome) {
      throw new RangeError("previous result must match original sources");
    }
    if ("results" in outcome)
      found.push({ ...outcome, results: [...outcome.results] });
    else skipped.push({ ...outcome });
  }
  return { request: copyValue(request), result: { found, skipped } };
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameValue(value, right[index]))
    );
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] &&
        sameValue(leftRecord[key], rightRecord[key]),
    )
  );
}

function copyValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => copyValue(entry)) as T;
  if (typeof value === "object" && value !== null) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value))
      copy[key] = copyValue(entry);
    return copy as T;
  }
  return value;
}
