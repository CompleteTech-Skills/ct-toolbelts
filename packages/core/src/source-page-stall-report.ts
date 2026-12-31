import type { SkippedSource } from "./parallel-search.ts";
import type { SearchPageSnapshot } from "./search-page-lifecycle.ts";
import type { SourcePageProgress } from "./source-page-continuation.ts";

export type ResultIdentity<R> = (result: R) => string;

export type SourcePageComparisonStatus =
  | "progressed"
  | "repeated-page"
  | "empty-page"
  | "unchanged"
  | "first-failure"
  | "skipped";

export type SourcePageStallEntry = {
  readonly source: string;
  readonly status: SourcePageComparisonStatus;
  readonly advanced: boolean;
  readonly answered: boolean;
  readonly previousPage: number | null;
  readonly currentPage: number | null;
  readonly previousResultCount: number;
  readonly currentResultCount: number;
  readonly pageResultCount: number;
  readonly emptyPage: boolean;
  readonly repeatedPage: boolean;
  readonly more: boolean;
  readonly exhausted: boolean;
  readonly firstFailure: boolean;
  readonly hadResultsBeforeFailure: boolean;
  readonly newIdentities: readonly string[];
  readonly repeatedIdentities: readonly string[];
  readonly repeatedFromPreviousIdentities: readonly string[];
  readonly repeatedWithinPageIdentities: readonly string[];
  readonly newIdentityCount: number;
  readonly repeatedIdentityCount: number;
  readonly repeatedFromPreviousCount: number;
  readonly repeatedWithinPageCount: number;
  readonly skipReason?: SkippedSource["reason"];
  readonly skipMessage?: string;
  readonly retryAt?: number;
};

export type SourcePageStallReport = {
  readonly previousRound: number;
  readonly currentRound: number;
  readonly hasMore: boolean;
  readonly sourceCount: number;
  readonly advancedCount: number;
  readonly repeatedPageCount: number;
  readonly emptyPageCount: number;
  readonly firstFailureCount: number;
  readonly skippedCount: number;
  readonly sources: readonly SourcePageStallEntry[];
  readonly repeatedSources: readonly string[];
  readonly firstFailures: readonly SkippedSource[];
  readonly skipped: readonly SkippedSource[];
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

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function cloneSkipped(entry: SkippedSource): SkippedSource {
  const copy: SkippedSource = {
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  };
  return Object.freeze(copy);
}

function sortSkipped(entries: SkippedSource[]): SkippedSource[] {
  return entries.sort(
    (left, right) =>
      compareText(left.source, right.source) ||
      compareText(left.reason, right.reason) ||
      compareText(left.message, right.message),
  );
}

type ParsedSnapshot<R> = {
  readonly round: number;
  readonly progressBySource: Map<string, SourcePageProgress<R>>;
  readonly skippedBySource: Map<string, SkippedSource>;
};

function parseSnapshot<R>(
  snapshot: SearchPageSnapshot<R>,
  label: string,
): ParsedSnapshot<R> {
  if (!isRecord(snapshot)) {
    throw new TypeError(`${label} snapshot must be an object.`);
  }
  if (!Number.isSafeInteger(snapshot.round) || snapshot.round < 1) {
    throw new RangeError(
      `${label} snapshot round must be a positive safe integer.`,
    );
  }
  if (typeof snapshot.hasMore !== "boolean") {
    throw new TypeError(`${label} snapshot hasMore must be a boolean.`);
  }
  if (!Array.isArray(snapshot.progress) || !Array.isArray(snapshot.skipped)) {
    throw new TypeError(
      `${label} snapshot progress and skipped must be arrays.`,
    );
  }

  const progressBySource = new Map<string, SourcePageProgress<R>>();
  for (const entry of snapshot.progress) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== "string" ||
      entry.source.length === 0 ||
      typeof entry.page !== "number" ||
      !Number.isSafeInteger(entry.page) ||
      entry.page < 1 ||
      typeof entry.more !== "boolean" ||
      !Array.isArray(entry.results)
    ) {
      throw new RangeError(`Invalid ${label} source page progress entry.`);
    }
    if (progressBySource.has(entry.source)) {
      throw new RangeError(
        `Duplicate ${label} source progress entry: ${entry.source}`,
      );
    }
    progressBySource.set(entry.source, entry as SourcePageProgress<R>);
  }

  const skippedBySource = new Map<string, SkippedSource>();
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
      throw new RangeError(`Invalid ${label} skipped source entry.`);
    }
    if (skippedBySource.has(entry.source)) {
      throw new RangeError(
        `Duplicate ${label} skipped source entry: ${entry.source}`,
      );
    }
    skippedBySource.set(entry.source, cloneSkipped(entry as SkippedSource));
  }

  return {
    round: snapshot.round,
    progressBySource,
    skippedBySource,
  };
}

function readIdentity<R>(
  getIdentity: ResultIdentity<R>,
  result: R,
  source: string,
): string {
  const id = getIdentity(result);
  if (typeof id !== "string" || id.length === 0) {
    throw new RangeError(
      `Result identity for source "${source}" must be a non-empty string.`,
    );
  }
  return id;
}

function collectIdentities<R>(
  results: readonly R[],
  getIdentity: ResultIdentity<R>,
  source: string,
): Set<string> {
  const ids = new Set<string>();
  for (const result of results) {
    ids.add(readIdentity(getIdentity, result, source));
  }
  return ids;
}

function analyzePageSlice<R>(
  pageResults: readonly R[],
  previousIds: ReadonlySet<string>,
  getIdentity: ResultIdentity<R>,
  source: string,
): {
  newIdentities: readonly string[];
  repeatedIdentities: readonly string[];
  repeatedFromPreviousIdentities: readonly string[];
  repeatedWithinPageIdentities: readonly string[];
} {
  const newIdentities: string[] = [];
  const repeatedIdentities: string[] = [];
  const repeatedFromPreviousIdentities: string[] = [];
  const repeatedWithinPageIdentities: string[] = [];

  const seenOnPage = new Set<string>();
  const addedRepeated = new Set<string>();
  const addedFromPrevious = new Set<string>();
  const addedWithinPage = new Set<string>();

  const recordRepeated = (id: string) => {
    if (!addedRepeated.has(id)) {
      addedRepeated.add(id);
      repeatedIdentities.push(id);
    }
  };

  for (const result of pageResults) {
    const id = readIdentity(getIdentity, result, source);
    const seenBefore = previousIds.has(id);
    const seenEarlierOnPage = seenOnPage.has(id);

    if (seenBefore) {
      if (!addedFromPrevious.has(id)) {
        addedFromPrevious.add(id);
        repeatedFromPreviousIdentities.push(id);
      }
      recordRepeated(id);
    }
    if (seenEarlierOnPage) {
      if (!addedWithinPage.has(id)) {
        addedWithinPage.add(id);
        repeatedWithinPageIdentities.push(id);
      }
      recordRepeated(id);
    }
    if (!seenBefore && !seenEarlierOnPage) {
      newIdentities.push(id);
    }
    seenOnPage.add(id);
  }

  return {
    newIdentities: Object.freeze(newIdentities),
    repeatedIdentities: Object.freeze(repeatedIdentities),
    repeatedFromPreviousIdentities: Object.freeze(
      repeatedFromPreviousIdentities,
    ),
    repeatedWithinPageIdentities: Object.freeze(repeatedWithinPageIdentities),
  };
}

/**
 * Purely compare two successive SearchPageSnapshot values using a caller-supplied
 * result identity function. Reports new and repeated identities per source,
 * empty successful pages, first failures, and skipped sources with their reasons.
 *
 * A repeated page is an observation only: it never alters scheduling, retry rules,
 * or another source's continuation state.
 */
export function compareSearchPageSnapshots<R>(
  previous: SearchPageSnapshot<R>,
  current: SearchPageSnapshot<R>,
  getIdentity: ResultIdentity<R>,
): SourcePageStallReport {
  if (typeof getIdentity !== "function") {
    throw new TypeError("getIdentity must be a function.");
  }

  const prev = parseSnapshot(previous, "previous");
  const curr = parseSnapshot(current, "current");

  if (curr.round < prev.round) {
    throw new RangeError(
      "Current snapshot round must be greater than or equal to previous snapshot round.",
    );
  }

  const sourceNames = [
    ...new Set([
      ...prev.progressBySource.keys(),
      ...prev.skippedBySource.keys(),
      ...curr.progressBySource.keys(),
      ...curr.skippedBySource.keys(),
    ]),
  ].sort(compareText);

  let advancedCount = 0;
  let repeatedPageCount = 0;
  let emptyPageCount = 0;
  let firstFailureCount = 0;
  let skippedCount = 0;

  const sources: SourcePageStallEntry[] = [];
  const repeatedSources: string[] = [];
  const firstFailures: SkippedSource[] = [];
  const skipped: SkippedSource[] = [];

  for (const name of sourceNames) {
    const prevProgress = prev.progressBySource.get(name);
    const currProgress = curr.progressBySource.get(name);
    const prevSkip = prev.skippedBySource.get(name);
    const currSkip = curr.skippedBySource.get(name);

    const previousPage = prevProgress ? prevProgress.page : null;
    const currentPage = currProgress ? currProgress.page : null;
    const previousResultCount = prevProgress ? prevProgress.results.length : 0;
    const currentResultCount = currProgress ? currProgress.results.length : 0;

    if (
      prevProgress !== undefined &&
      currProgress !== undefined &&
      currProgress.page < prevProgress.page
    ) {
      throw new RangeError(
        `Source "${name}" page decreased from ${prevProgress.page} to ${currProgress.page}.`,
      );
    }

    const advanced =
      currProgress !== undefined &&
      (prevProgress === undefined || currProgress.page > prevProgress.page);

    if (
      advanced &&
      prevProgress !== undefined &&
      currProgress.results.length < prevProgress.results.length
    ) {
      throw new RangeError(
        `Source "${name}" results shrank from ${prevProgress.results.length} to ${currProgress.results.length} while advancing to page ${currProgress.page}.`,
      );
    }

    const answered = currProgress !== undefined || prevProgress !== undefined;
    const skip = currSkip;
    const firstFailure = skip !== undefined && prevSkip === undefined;
    const hadResultsBeforeFailure =
      skip !== undefined && (currentResultCount > 0 || previousResultCount > 0);

    let pageResults: readonly R[] = [];
    let previousIds: ReadonlySet<string> = new Set();
    if (advanced && currProgress !== undefined) {
      advancedCount += 1;
      if (prevProgress !== undefined) {
        previousIds = collectIdentities(
          prevProgress.results,
          getIdentity,
          name,
        );
        pageResults = currProgress.results.slice(prevProgress.results.length);
      } else {
        pageResults = currProgress.results;
      }
    }

    const analyzed = advanced
      ? analyzePageSlice(pageResults, previousIds, getIdentity, name)
      : {
          newIdentities: Object.freeze([] as string[]),
          repeatedIdentities: Object.freeze([] as string[]),
          repeatedFromPreviousIdentities: Object.freeze([] as string[]),
          repeatedWithinPageIdentities: Object.freeze([] as string[]),
        };

    const pageResultCount = pageResults.length;
    const emptyPage = advanced && pageResultCount === 0;
    const repeatedPage =
      advanced &&
      pageResultCount > 0 &&
      analyzed.newIdentities.length === 0 &&
      analyzed.repeatedFromPreviousIdentities.length > 0;

    if (emptyPage) emptyPageCount += 1;
    if (repeatedPage) {
      repeatedPageCount += 1;
      repeatedSources.push(name);
    }

    const more =
      skip === undefined && currProgress !== undefined && currProgress.more;
    const exhausted =
      skip === undefined && currProgress !== undefined && !currProgress.more;

    let status: SourcePageComparisonStatus;
    if (skip !== undefined) {
      skippedCount += 1;
      skipped.push(skip);
      if (firstFailure) {
        firstFailureCount += 1;
        firstFailures.push(skip);
        status = "first-failure";
      } else {
        status = "skipped";
      }
    } else if (repeatedPage) {
      status = "repeated-page";
    } else if (emptyPage) {
      status = "empty-page";
    } else if (advanced) {
      status = "progressed";
    } else {
      status = "unchanged";
    }

    const entry: SourcePageStallEntry = {
      source: name,
      status,
      advanced,
      answered,
      previousPage,
      currentPage,
      previousResultCount,
      currentResultCount,
      pageResultCount,
      emptyPage,
      repeatedPage,
      more,
      exhausted,
      firstFailure,
      hadResultsBeforeFailure,
      newIdentities: analyzed.newIdentities,
      repeatedIdentities: analyzed.repeatedIdentities,
      repeatedFromPreviousIdentities: analyzed.repeatedFromPreviousIdentities,
      repeatedWithinPageIdentities: analyzed.repeatedWithinPageIdentities,
      newIdentityCount: analyzed.newIdentities.length,
      repeatedIdentityCount: analyzed.repeatedIdentities.length,
      repeatedFromPreviousCount: analyzed.repeatedFromPreviousIdentities.length,
      repeatedWithinPageCount: analyzed.repeatedWithinPageIdentities.length,
      ...(skip === undefined
        ? {}
        : {
            skipReason: skip.reason,
            skipMessage: skip.message,
            ...(skip.retryAt === undefined ? {} : { retryAt: skip.retryAt }),
          }),
    };
    sources.push(Object.freeze(entry));
  }

  const hasMore = sources.some((entry) => entry.more);

  return Object.freeze({
    previousRound: prev.round,
    currentRound: curr.round,
    hasMore,
    sourceCount: sources.length,
    advancedCount,
    repeatedPageCount,
    emptyPageCount,
    firstFailureCount,
    skippedCount,
    sources: Object.freeze(sources),
    repeatedSources: Object.freeze(repeatedSources),
    firstFailures: Object.freeze(sortSkipped(firstFailures)),
    skipped: Object.freeze(sortSkipped(skipped)),
  });
}
