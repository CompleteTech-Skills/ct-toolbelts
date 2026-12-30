import type { SkippedSource } from "./parallel-search.ts";
import type { SearchPageSnapshot } from "./search-page-lifecycle.ts";

export type PagedSourceCoverageStatus =
  "complete" | "more-available" | "partial-failure" | "failed-before-answer";

export type PagedSourceCoverageSummary = {
  readonly source: string;
  readonly status: PagedSourceCoverageStatus;
  readonly answered: boolean;
  readonly empty: boolean;
  readonly lastSuccessfulPage: number | null;
  readonly resultCount: number;
  readonly more: boolean;
  readonly skipReason?: SkippedSource["reason"];
  readonly skipMessage?: string;
  readonly retryAt?: number;
};

export type PagedSearchProgressSummary = {
  readonly round: number;
  readonly hasMore: boolean;
  readonly totalResults: number;
  readonly sourceCount: number;
  readonly answeredCount: number;
  readonly failedBeforeAnswerCount: number;
  readonly partialFailureCount: number;
  readonly sources: readonly PagedSourceCoverageSummary[];
  readonly skipped: readonly SkippedSource[];
};

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function cloneSkipped(entry: SkippedSource): SkippedSource {
  const copy: SkippedSource = {
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  };
  return Object.freeze(copy);
}

function assertValidSnapshot<R>(snapshot: SearchPageSnapshot<R>): void {
  if (typeof snapshot !== "object" || snapshot === null) {
    throw new TypeError("Invalid search page snapshot.");
  }
  if (!Number.isSafeInteger(snapshot.round) || snapshot.round < 1) {
    throw new RangeError("Snapshot round must be a positive safe integer.");
  }
  if (typeof snapshot.hasMore !== "boolean") {
    throw new TypeError("Snapshot hasMore must be a boolean.");
  }
  if (!Array.isArray(snapshot.progress) || !Array.isArray(snapshot.skipped)) {
    throw new TypeError("Snapshot progress and skipped must be arrays.");
  }
}

/**
 * Build a read-only, deterministic coverage summary from a startSearchPageLifecycle
 * snapshot. Distinguishes sources that never answered from those that contributed
 * pages before a later failure, and keeps empty successful pages distinct from
 * timeouts or other failures.
 */
export function summarizePagedSearchProgress<R>(
  snapshot: SearchPageSnapshot<R>,
): PagedSearchProgressSummary {
  assertValidSnapshot(snapshot);

  const progressBySource = new Map<
    string,
    { source: string; page: number; resultCount: number; more: boolean }
  >();
  for (const entry of snapshot.progress) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.source !== "string" ||
      !Number.isSafeInteger(entry.page) ||
      entry.page < 1 ||
      typeof entry.more !== "boolean" ||
      !Array.isArray(entry.results)
    ) {
      throw new RangeError("Invalid source page progress entry.");
    }
    if (progressBySource.has(entry.source)) {
      throw new RangeError(`Duplicate source progress entry: ${entry.source}`);
    }
    progressBySource.set(entry.source, {
      source: entry.source,
      page: entry.page,
      resultCount: entry.results.length,
      more: entry.more,
    });
  }

  const skippedBySource = new Map<string, SkippedSource>();
  for (const entry of snapshot.skipped) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.source !== "string" ||
      typeof entry.reason !== "string" ||
      typeof entry.message !== "string" ||
      (entry.retryAt !== undefined &&
        (typeof entry.retryAt !== "number" || !Number.isFinite(entry.retryAt)))
    ) {
      throw new RangeError("Invalid skipped source entry.");
    }
    if (skippedBySource.has(entry.source)) {
      throw new RangeError(`Duplicate skipped source entry: ${entry.source}`);
    }
    skippedBySource.set(entry.source, cloneSkipped(entry));
  }

  const sourceNames = [
    ...new Set([...progressBySource.keys(), ...skippedBySource.keys()]),
  ].sort(compareText);

  let totalResults = 0;
  let answeredCount = 0;
  let failedBeforeAnswerCount = 0;
  let partialFailureCount = 0;

  const sources: PagedSourceCoverageSummary[] = sourceNames.map((name) => {
    const progress = progressBySource.get(name);
    const skip = skippedBySource.get(name);

    if (progress) {
      answeredCount += 1;
      totalResults += progress.resultCount;
      const more = skip === undefined && progress.more;
      const status: PagedSourceCoverageStatus = skip
        ? "partial-failure"
        : more
          ? "more-available"
          : "complete";
      if (skip) partialFailureCount += 1;

      const summary: PagedSourceCoverageSummary = {
        source: name,
        status,
        answered: true,
        empty: progress.resultCount === 0,
        lastSuccessfulPage: progress.page,
        resultCount: progress.resultCount,
        more,
        ...(skip === undefined
          ? {}
          : {
              skipReason: skip.reason,
              skipMessage: skip.message,
              ...(skip.retryAt === undefined ? {} : { retryAt: skip.retryAt }),
            }),
      };
      return Object.freeze(summary);
    }

    failedBeforeAnswerCount += 1;
    const summary: PagedSourceCoverageSummary = {
      source: name,
      status: "failed-before-answer",
      answered: false,
      empty: false,
      lastSuccessfulPage: null,
      resultCount: 0,
      more: false,
      skipReason: skip!.reason,
      skipMessage: skip!.message,
      ...(skip!.retryAt === undefined ? {} : { retryAt: skip!.retryAt }),
    };
    return Object.freeze(summary);
  });

  const skipped = [...skippedBySource.values()].sort(
    (left, right) =>
      compareText(left.source, right.source) ||
      compareText(left.reason, right.reason) ||
      compareText(left.message, right.message),
  );

  const hasMore = sources.some((entry) => entry.more);

  return Object.freeze({
    round: snapshot.round,
    hasMore,
    totalResults,
    sourceCount: sources.length,
    answeredCount,
    failedBeforeAnswerCount,
    partialFailureCount,
    sources: Object.freeze(sources),
    skipped: Object.freeze(skipped),
  });
}
