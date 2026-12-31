import type { SearchAllResult, SearchSource } from "./parallel-search.ts";

export type ParallelPageRetryInput<I> = {
  source: string;
  input: I;
};

export type ParallelPageRetryUnavailable =
  | { source: string; reason: "already-succeeded" }
  | { source: string; reason: "source-unavailable" }
  | { source: string; reason: "request-unavailable" }
  | { source: string; reason: "retry-not-due"; retryAt: number };

export type ParallelPageRetrySelection<I, R> = {
  requests: { source: SearchSource<I, R>; input: I }[];
  unavailable: ParallelPageRetryUnavailable[];
};

/** Selects only failed sources whose original page request can be retried now. */
export function selectParallelPageRetries<I, R>(
  sources: readonly SearchSource<I, R>[],
  requests: readonly ParallelPageRetryInput<I>[],
  completed: SearchAllResult<R>,
  now: number,
): ParallelPageRetrySelection<I, R> {
  if (!Number.isFinite(now)) {
    throw new RangeError("now must be a finite timestamp");
  }

  const sourceByName = new Map<string, SearchSource<I, R>>();
  for (const source of sources) {
    if (sourceByName.has(source.source)) {
      throw new RangeError("source names must be unique");
    }
    sourceByName.set(source.source, source);
  }

  const inputByName = new Map<string, I>();
  for (const request of requests) {
    if (inputByName.has(request.source)) {
      throw new RangeError("request source names must be unique");
    }
    inputByName.set(request.source, request.input);
  }

  const succeeded = new Set<string>();
  for (const entry of completed.found) {
    if (succeeded.has(entry.source)) {
      throw new RangeError("found source names must be unique");
    }
    succeeded.add(entry.source);
  }

  const failed = new Set<string>();
  const selected: ParallelPageRetrySelection<I, R> = {
    requests: [],
    unavailable: [],
  };
  for (const entry of completed.skipped) {
    if (failed.has(entry.source)) {
      throw new RangeError("skipped source names must be unique");
    }
    failed.add(entry.source);

    if (succeeded.has(entry.source)) {
      selected.unavailable.push({
        source: entry.source,
        reason: "already-succeeded",
      });
      continue;
    }
    if (entry.retryAt !== undefined && entry.retryAt > now) {
      selected.unavailable.push({
        source: entry.source,
        reason: "retry-not-due",
        retryAt: entry.retryAt,
      });
      continue;
    }

    const source = sourceByName.get(entry.source);
    if (source === undefined) {
      selected.unavailable.push({
        source: entry.source,
        reason: "source-unavailable",
      });
      continue;
    }
    const input = inputByName.get(entry.source);
    if (input === undefined && !inputByName.has(entry.source)) {
      selected.unavailable.push({
        source: entry.source,
        reason: "request-unavailable",
      });
      continue;
    }
    selected.requests.push({ source, input: input as I });
  }

  return selected;
}
