import type {
  FoundSource,
  SearchAllResult,
  SkippedSource,
} from "./parallel-search.ts";

export type RetryResultRetractionRow<R> = {
  readonly id: string;
  readonly result: R;
  readonly status: "supported" | "confirmed-removal" | "unresolved";
  readonly previousSources: readonly string[];
  readonly supportingSources: readonly string[];
  readonly withdrawnSources: readonly string[];
  readonly unattemptedSources: readonly string[];
  readonly unresolvedSources: readonly SkippedSource[];
};

export type ParallelRetryResultRetractions<R> = {
  readonly supported: readonly RetryResultRetractionRow<R>[];
  readonly confirmedRemovals: readonly RetryResultRetractionRow<R>[];
  readonly unresolved: readonly RetryResultRetractionRow<R>[];
  readonly skipped: readonly SkippedSource[];
  readonly unattemptedSources: readonly string[];
};

const VALID_SKIP_REASONS = new Set<string>([
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
  "timeout",
  "error",
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function copySkippedSource(entry: SkippedSource): SkippedSource {
  return entry.retryAt === undefined
    ? Object.freeze({
        source: entry.source,
        reason: entry.reason,
        message: entry.message,
      })
    : Object.freeze({
        source: entry.source,
        reason: entry.reason,
        message: entry.message,
        retryAt: entry.retryAt,
      });
}

function readSnapshot<R>(
  snapshot: SearchAllResult<R>,
  label: string,
): {
  found: Map<string, FoundSource<R>>;
  skipped: Map<string, SkippedSource>;
} {
  if (
    !isRecord(snapshot) ||
    !Array.isArray(snapshot.found) ||
    !Array.isArray(snapshot.skipped)
  ) {
    throw new TypeError(`${label} must have found and skipped arrays.`);
  }

  const found = new Map<string, FoundSource<R>>();
  const skipped = new Map<string, SkippedSource>();

  for (const entry of snapshot.found) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== "string" ||
      entry.source.length === 0 ||
      !Array.isArray(entry.results)
    ) {
      throw new RangeError(`${label}.found contains an invalid source entry.`);
    }
    if (found.has(entry.source) || skipped.has(entry.source)) {
      throw new RangeError(
        `${label} contains duplicate source: ${entry.source}`,
      );
    }
    found.set(entry.source, entry as FoundSource<R>);
  }

  for (const entry of snapshot.skipped) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== "string" ||
      entry.source.length === 0 ||
      typeof entry.reason !== "string" ||
      !VALID_SKIP_REASONS.has(entry.reason) ||
      typeof entry.message !== "string" ||
      (entry.retryAt !== undefined &&
        (typeof entry.retryAt !== "number" || !Number.isFinite(entry.retryAt)))
    ) {
      throw new RangeError(
        `${label}.skipped contains an invalid source entry.`,
      );
    }
    if (found.has(entry.source) || skipped.has(entry.source)) {
      throw new RangeError(
        `${label} contains duplicate source: ${entry.source}`,
      );
    }
    skipped.set(entry.source, copySkippedSource(entry as SkippedSource));
  }

  return { found, skipped };
}

function readResultId<R>(
  getResultId: (result: R) => string,
  result: R,
  label: string,
): string {
  const id = getResultId(result);
  if (typeof id !== "string" || id.length === 0) {
    throw new RangeError(`${label} returned an invalid result identity.`);
  }
  return id;
}

/**
 * Explains which previously displayed search hits still have support, lost
 * their last responding source authoritatively, or remain unresolved because a
 * previously supporting source was skipped on retry.
 *
 * Uses caller-supplied stable result identities for the same query and page.
 * Sources present in `previous` but absent from `current` are treated as
 * unattempted and kept intact. All output arrays are sorted deterministically.
 */
export function explainParallelRetryResultRetractions<R>(
  previous: SearchAllResult<R>,
  current: SearchAllResult<R>,
  getResultId: (result: R) => string,
): ParallelRetryResultRetractions<R> {
  if (typeof getResultId !== "function") {
    throw new TypeError("getResultId must be a function.");
  }

  const prev = readSnapshot(previous, "previous");
  const curr = readSnapshot(current, "current");

  // Index previous hits in sorted source order so representative `result`
  // objects are deterministic regardless of response order.
  const prevById = new Map<string, { result: R; sources: Set<string> }>();
  const sortedPrevFoundSources = [...prev.found.keys()].sort(compareText);
  for (const source of sortedPrevFoundSources) {
    const entry = prev.found.get(source)!;
    for (const item of entry.results) {
      const id = readResultId(getResultId, item, "getResultId");
      let record = prevById.get(id);
      if (!record) {
        record = { result: item, sources: new Set<string>() };
        prevById.set(id, record);
      }
      record.sources.add(source);
    }
  }

  // Index current hits by id -> set of responding sources.
  const currById = new Map<string, Set<string>>();
  for (const [source, entry] of curr.found) {
    for (const item of entry.results) {
      const id = readResultId(getResultId, item, "getResultId");
      let sources = currById.get(id);
      if (!sources) {
        sources = new Set<string>();
        currById.set(id, sources);
      }
      sources.add(source);
    }
  }

  const unattemptedSourcesSet = new Set<string>();
  const effectiveSkipped = new Map<string, SkippedSource>();

  for (const [source, skippedEntry] of curr.skipped) {
    effectiveSkipped.set(source, skippedEntry);
  }
  for (const source of prev.found.keys()) {
    if (!curr.found.has(source) && !curr.skipped.has(source)) {
      unattemptedSourcesSet.add(source);
    }
  }
  for (const [source, skippedEntry] of prev.skipped) {
    if (!curr.found.has(source) && !curr.skipped.has(source)) {
      unattemptedSourcesSet.add(source);
      effectiveSkipped.set(source, skippedEntry);
    }
  }

  const supported: RetryResultRetractionRow<R>[] = [];
  const confirmedRemovals: RetryResultRetractionRow<R>[] = [];
  const unresolved: RetryResultRetractionRow<R>[] = [];

  const sortedIds = [...prevById.keys()].sort(compareText);
  for (const id of sortedIds) {
    const prevRecord = prevById.get(id)!;
    const previousSources = [...prevRecord.sources].sort(compareText);
    const currentSupporters = currById.get(id);

    const supportingSet = new Set<string>();
    const withdrawnSources: string[] = [];
    const unattemptedForRow: string[] = [];
    const unresolvedForRow: SkippedSource[] = [];

    if (currentSupporters) {
      for (const source of currentSupporters) {
        supportingSet.add(source);
      }
    }

    for (const source of previousSources) {
      if (curr.found.has(source)) {
        if (!currentSupporters?.has(source)) {
          withdrawnSources.push(source);
        }
      } else if (curr.skipped.has(source)) {
        unresolvedForRow.push(curr.skipped.get(source)!);
      } else {
        // Unattempted source kept intact: prior coverage still supports this hit.
        unattemptedForRow.push(source);
        supportingSet.add(source);
      }
    }

    const supportingSources = [...supportingSet].sort(compareText);
    const status: RetryResultRetractionRow<R>["status"] =
      supportingSources.length > 0
        ? "supported"
        : unresolvedForRow.length > 0
          ? "unresolved"
          : "confirmed-removal";

    const row: RetryResultRetractionRow<R> = Object.freeze({
      id,
      result: prevRecord.result,
      status,
      previousSources: Object.freeze(previousSources),
      supportingSources: Object.freeze(supportingSources),
      withdrawnSources: Object.freeze(withdrawnSources),
      unattemptedSources: Object.freeze(unattemptedForRow),
      unresolvedSources: Object.freeze(unresolvedForRow),
    });

    if (status === "supported") supported.push(row);
    else if (status === "unresolved") unresolved.push(row);
    else confirmedRemovals.push(row);
  }

  const skipped = [...effectiveSkipped.values()].sort((left, right) =>
    compareText(left.source, right.source),
  );
  const unattemptedSources = [...unattemptedSourcesSet].sort(compareText);

  return Object.freeze({
    supported: Object.freeze(supported),
    confirmedRemovals: Object.freeze(confirmedRemovals),
    unresolved: Object.freeze(unresolved),
    skipped: Object.freeze(skipped),
    unattemptedSources: Object.freeze(unattemptedSources),
  });
}
