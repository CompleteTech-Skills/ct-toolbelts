import type { SkippedSource } from "./parallel-search.ts";
import type { SearchPageSnapshot } from "./search-page-lifecycle.ts";
import type { SourcePageProgress } from "./source-page-continuation.ts";
import type { ResultIdentity } from "./source-page-stall-report.ts";

export type { ResultIdentity };

export type SourcePageCycleStatus =
  | "cycle-detected"
  | "revisited-page"
  | "empty-page"
  | "progressed"
  | "failed"
  | "no-pages";

export type SourcePageCycleKind = "repeated-sequence" | "revisited-page";

export type SourcePageHistoryEntry = {
  readonly round: number;
  readonly page: number;
  readonly more: boolean;
  readonly resultCount: number;
  readonly empty: boolean;
  readonly identities: readonly string[];
  readonly newIdentities: readonly string[];
  readonly repeatedIdentities: readonly string[];
  readonly hasNewIdentities: boolean;
  readonly signature: string;
};

export type SourcePageSpan = {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startRound: number;
  readonly endRound: number;
  readonly startPage: number;
  readonly endPage: number;
  readonly length: number;
  readonly pages: readonly number[];
  readonly rounds: readonly number[];
  readonly allMore: boolean;
};

export type SourcePageRepeatedSpan = {
  readonly kind: SourcePageCycleKind;
  readonly firstSpan: SourcePageSpan;
  readonly repeatedSpan: SourcePageSpan;
  readonly length: number;
  readonly allRepeatedMore: boolean;
  readonly newIdentitiesInRepeatedSpan: readonly string[];
  readonly hasNewIdentitiesInRepeatedSpan: boolean;
};

export type SourcePageCycleSourceReport = {
  readonly source: string;
  readonly status: SourcePageCycleStatus;
  readonly cycleDetected: boolean;
  readonly cycleKind: SourcePageCycleKind | null;
  readonly cycleWhileMore: boolean;
  readonly firstRepeatedSpan: SourcePageRepeatedSpan | null;
  readonly pageCount: number;
  readonly emptyPageCount: number;
  readonly totalResultCount: number;
  readonly uniqueIdentityCount: number;
  readonly newIdentities: readonly string[];
  readonly hasNewIdentities: boolean;
  readonly lastPageHasNewIdentities: boolean;
  readonly more: boolean;
  readonly exhausted: boolean;
  readonly failed: boolean;
  readonly hadResultsBeforeFailure: boolean;
  readonly pages: readonly SourcePageHistoryEntry[];
  readonly skipReason?: SkippedSource["reason"];
  readonly skipMessage?: string;
  readonly retryAt?: number;
};

export type SourcePageCycleHistoryReport = {
  readonly snapshotCount: number;
  readonly firstRound: number | null;
  readonly lastRound: number | null;
  readonly hasMore: boolean;
  readonly sourceCount: number;
  readonly cycleCount: number;
  readonly revisitedCount: number;
  readonly emptyPageSourceCount: number;
  readonly failedCount: number;
  readonly cycleSources: readonly string[];
  readonly revisitedSources: readonly string[];
  readonly skipped: readonly SkippedSource[];
  readonly sources: readonly SourcePageCycleSourceReport[];
};

export type SourcePageCycleHistory<R> = {
  record(snapshot: SearchPageSnapshot<R>): SourcePageCycleHistoryReport;
  report(): SourcePageCycleHistoryReport;
  readonly snapshotCount: number;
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
  index: number,
): ParsedSnapshot<R> {
  if (!isRecord(snapshot)) {
    throw new TypeError(`snapshot[${index}] must be an object.`);
  }
  if (!Number.isSafeInteger(snapshot.round) || snapshot.round < 1) {
    throw new RangeError(
      `snapshot[${index}] round must be a positive safe integer.`,
    );
  }
  if (typeof snapshot.hasMore !== "boolean") {
    throw new TypeError(`snapshot[${index}] hasMore must be a boolean.`);
  }
  if (!Array.isArray(snapshot.progress) || !Array.isArray(snapshot.skipped)) {
    throw new TypeError(
      `snapshot[${index}] progress and skipped must be arrays.`,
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
      throw new RangeError(
        `Invalid snapshot[${index}] source page progress entry.`,
      );
    }
    if (progressBySource.has(entry.source)) {
      throw new RangeError(
        `Duplicate snapshot[${index}] source progress entry: ${entry.source}`,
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
      throw new RangeError(`Invalid snapshot[${index}] skipped source entry.`);
    }
    if (skippedBySource.has(entry.source)) {
      throw new RangeError(
        `Duplicate snapshot[${index}] skipped source entry: ${entry.source}`,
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

function buildPageEntry<R>(
  round: number,
  page: number,
  more: boolean,
  pageSlice: readonly R[],
  seenBefore: Set<string>,
  getIdentity: ResultIdentity<R>,
  source: string,
): SourcePageHistoryEntry {
  const uniqueOnPage = new Set<string>();
  const identities: string[] = [];
  const newIdentities: string[] = [];
  const repeatedIdentities: string[] = [];

  for (const result of pageSlice) {
    const id = readIdentity(getIdentity, result, source);
    if (uniqueOnPage.has(id)) {
      continue;
    }
    uniqueOnPage.add(id);
    identities.push(id);
    if (seenBefore.has(id)) {
      repeatedIdentities.push(id);
    } else {
      newIdentities.push(id);
    }
  }

  for (const id of uniqueOnPage) {
    seenBefore.add(id);
  }

  const empty = pageSlice.length === 0;
  const signature = empty
    ? ""
    : JSON.stringify([...uniqueOnPage].sort(compareText));

  return Object.freeze({
    round,
    page,
    more,
    resultCount: pageSlice.length,
    empty,
    identities: Object.freeze(identities),
    newIdentities: Object.freeze(newIdentities),
    repeatedIdentities: Object.freeze(repeatedIdentities),
    hasNewIdentities: newIdentities.length > 0,
    signature,
  });
}

function buildSpan(
  pages: readonly SourcePageHistoryEntry[],
  startIndex: number,
  length: number,
): SourcePageSpan {
  const slice = pages.slice(startIndex, startIndex + length);
  const first = slice[0]!;
  const last = slice[slice.length - 1]!;
  return Object.freeze({
    startIndex,
    endIndex: startIndex + length - 1,
    startRound: first.round,
    endRound: last.round,
    startPage: first.page,
    endPage: last.page,
    length,
    pages: Object.freeze(slice.map((entry) => entry.page)),
    rounds: Object.freeze(slice.map((entry) => entry.round)),
    allMore: slice.every((entry) => entry.more),
  });
}

function collectNewIdentitiesInSpan(
  pages: readonly SourcePageHistoryEntry[],
  startIndex: number,
  length: number,
): readonly string[] {
  const seen = new Set<string>();
  const added: string[] = [];
  for (let idx = startIndex; idx < startIndex + length; idx += 1) {
    for (const id of pages[idx]!.newIdentities) {
      if (!seen.has(id)) {
        seen.add(id);
        added.push(id);
      }
    }
  }
  return Object.freeze(added);
}

function findFirstRepeatedSpan(
  pages: readonly SourcePageHistoryEntry[],
): SourcePageRepeatedSpan | null {
  const count = pages.length;

  // Prefer the earliest contiguous repeated sequence of non-empty pages.
  for (let start = 0; start < count - 1; start += 1) {
    const maxLength = Math.floor((count - start) / 2);
    for (let length = 1; length <= maxLength; length += 1) {
      let matched = true;
      for (let offset = 0; offset < length; offset += 1) {
        const left = pages[start + offset]!;
        const right = pages[start + length + offset]!;
        if (left.empty || right.empty || left.signature !== right.signature) {
          matched = false;
          break;
        }
      }
      if (matched) {
        const firstSpan = buildSpan(pages, start, length);
        const repeatedSpan = buildSpan(pages, start + length, length);
        const newIdentitiesInRepeatedSpan = collectNewIdentitiesInSpan(
          pages,
          start + length,
          length,
        );
        return Object.freeze({
          kind: "repeated-sequence" as const,
          firstSpan,
          repeatedSpan,
          length,
          allRepeatedMore: repeatedSpan.allMore,
          newIdentitiesInRepeatedSpan,
          hasNewIdentitiesInRepeatedSpan:
            newIdentitiesInRepeatedSpan.length > 0,
        });
      }
    }
  }

  // Otherwise check for the earliest non-contiguous revisit of a non-empty page.
  const firstSeenBySignature = new Map<string, number>();
  for (let index = 0; index < count; index += 1) {
    const entry = pages[index]!;
    if (entry.empty) {
      continue;
    }
    const previousIndex = firstSeenBySignature.get(entry.signature);
    if (previousIndex !== undefined) {
      const firstSpan = buildSpan(pages, previousIndex, 1);
      const repeatedSpan = buildSpan(pages, index, 1);
      const newIdentitiesInRepeatedSpan = collectNewIdentitiesInSpan(
        pages,
        index,
        1,
      );
      return Object.freeze({
        kind: "revisited-page" as const,
        firstSpan,
        repeatedSpan,
        length: 1,
        allRepeatedMore: repeatedSpan.allMore,
        newIdentitiesInRepeatedSpan,
        hasNewIdentitiesInRepeatedSpan: newIdentitiesInRepeatedSpan.length > 0,
      });
    }
    firstSeenBySignature.set(entry.signature, index);
  }

  return null;
}

type SourceAccumulator = {
  readonly pages: SourcePageHistoryEntry[];
  readonly seenIdentities: Set<string>;
  readonly newIdentities: string[];
  lastPage: number | null;
  lastResultCount: number;
  lastMore: boolean;
  totalResultCount: number;
  emptyPageCount: number;
  skip?: SkippedSource;
};

/**
 * Purely inspect an ordered continuation history of SearchPageSnapshot values
 * using a caller-supplied result identity function.
 *
 * Detects repeated contiguous page sequences (of length 1 or more) and
 * non-contiguous page revisits per source, reports the first repeated span and
 * whether any new identities appeared, and preserves all source data without
 * declaring a cycling source exhausted.
 */
export function analyzeSourcePageCycleHistory<R>(
  snapshots: readonly SearchPageSnapshot<R>[],
  getIdentity: ResultIdentity<R>,
): SourcePageCycleHistoryReport {
  if (!Array.isArray(snapshots)) {
    throw new TypeError("snapshots must be an array.");
  }
  if (typeof getIdentity !== "function") {
    throw new TypeError("getIdentity must be a function.");
  }

  if (snapshots.length === 0) {
    return Object.freeze({
      snapshotCount: 0,
      firstRound: null,
      lastRound: null,
      hasMore: false,
      sourceCount: 0,
      cycleCount: 0,
      revisitedCount: 0,
      emptyPageSourceCount: 0,
      failedCount: 0,
      cycleSources: Object.freeze([]),
      revisitedSources: Object.freeze([]),
      skipped: Object.freeze([]),
      sources: Object.freeze([]),
    });
  }

  const accumulators = new Map<string, SourceAccumulator>();
  const ensure = (source: string): SourceAccumulator => {
    let acc = accumulators.get(source);
    if (!acc) {
      acc = {
        pages: [],
        seenIdentities: new Set<string>(),
        newIdentities: [],
        lastPage: null,
        lastResultCount: 0,
        lastMore: false,
        totalResultCount: 0,
        emptyPageCount: 0,
      };
      accumulators.set(source, acc);
    }
    return acc;
  };

  let firstRound: number | null = null;
  let lastRound: number | null = null;

  for (let index = 0; index < snapshots.length; index += 1) {
    const parsed = parseSnapshot<R>(snapshots[index]!, index);
    if (lastRound !== null && parsed.round < lastRound) {
      throw new RangeError(
        `snapshot[${index}] round ${parsed.round} decreased from ${lastRound}.`,
      );
    }
    if (firstRound === null) {
      firstRound = parsed.round;
    }
    lastRound = parsed.round;

    for (const [source, progress] of parsed.progressBySource) {
      const acc = ensure(source);
      if (acc.lastPage !== null && progress.page < acc.lastPage) {
        throw new RangeError(
          `Source "${source}" page decreased from ${acc.lastPage} to ${progress.page}.`,
        );
      }
      if (acc.lastPage === null && progress.page !== 1) {
        throw new RangeError(
          `Source "${source}" must start at page 1, got page ${progress.page}.`,
        );
      }
      if (acc.lastPage === null || progress.page > acc.lastPage) {
        if (acc.lastPage !== null && progress.page !== acc.lastPage + 1) {
          throw new RangeError(
            `Source "${source}" advanced from page ${acc.lastPage} to page ${progress.page}; pages must be consecutive.`,
          );
        }
        if (
          acc.lastPage !== null &&
          progress.results.length < acc.lastResultCount
        ) {
          throw new RangeError(
            `Source "${source}" results shrank from ${acc.lastResultCount} to ${progress.results.length} while advancing to page ${progress.page}.`,
          );
        }
        const pageSlice: readonly R[] =
          acc.lastPage === null
            ? progress.results
            : progress.results.slice(acc.lastResultCount);
        const pageEntry = buildPageEntry(
          parsed.round,
          progress.page,
          progress.more,
          pageSlice,
          acc.seenIdentities,
          getIdentity,
          source,
        );
        acc.pages.push(pageEntry);
        for (const id of pageEntry.newIdentities) {
          acc.newIdentities.push(id);
        }
        if (pageEntry.empty) {
          acc.emptyPageCount += 1;
        }
        acc.totalResultCount += pageSlice.length;
        acc.lastPage = progress.page;
        acc.lastResultCount = progress.results.length;
      }
      acc.lastMore = progress.more;
    }

    for (const [source, skip] of parsed.skippedBySource) {
      const acc = ensure(source);
      acc.skip = skip;
      acc.lastMore = false;
    }
  }

  const sourceNames = [...accumulators.keys()].sort(compareText);
  const sources: SourcePageCycleSourceReport[] = [];
  const cycleSources: string[] = [];
  const revisitedSources: string[] = [];
  const skipped: SkippedSource[] = [];

  let cycleCount = 0;
  let revisitedCount = 0;
  let emptyPageSourceCount = 0;
  let failedCount = 0;

  for (const name of sourceNames) {
    const acc = accumulators.get(name)!;
    const firstRepeatedSpan = findFirstRepeatedSpan(acc.pages);
    const cycleDetected =
      firstRepeatedSpan !== null &&
      firstRepeatedSpan.kind === "repeated-sequence";
    const revisitedDetected =
      firstRepeatedSpan !== null && firstRepeatedSpan.kind === "revisited-page";

    const failed = acc.skip !== undefined;
    const hadResultsBeforeFailure = failed && acc.totalResultCount > 0;
    const more = !failed && acc.lastPage !== null && acc.lastMore;
    const exhausted = !failed && acc.lastPage !== null && !acc.lastMore;
    const lastPage =
      acc.pages.length > 0 ? acc.pages[acc.pages.length - 1]! : null;
    const cycleWhileMore =
      firstRepeatedSpan !== null && (more || firstRepeatedSpan.allRepeatedMore);

    if (cycleDetected) {
      cycleCount += 1;
      cycleSources.push(name);
    } else if (revisitedDetected) {
      revisitedCount += 1;
      revisitedSources.push(name);
    }
    if (acc.emptyPageCount > 0) {
      emptyPageSourceCount += 1;
    }
    if (failed && acc.skip !== undefined) {
      failedCount += 1;
      skipped.push(acc.skip);
    }

    let status: SourcePageCycleStatus;
    if (cycleDetected) {
      status = "cycle-detected";
    } else if (failed) {
      status = "failed";
    } else if (revisitedDetected) {
      status = "revisited-page";
    } else if (lastPage !== null && lastPage.empty) {
      status = "empty-page";
    } else if (acc.pages.length > 0) {
      status = "progressed";
    } else {
      status = "no-pages";
    }

    const entry: SourcePageCycleSourceReport = {
      source: name,
      status,
      cycleDetected,
      cycleKind: firstRepeatedSpan === null ? null : firstRepeatedSpan.kind,
      cycleWhileMore,
      firstRepeatedSpan,
      pageCount: acc.pages.length,
      emptyPageCount: acc.emptyPageCount,
      totalResultCount: acc.totalResultCount,
      uniqueIdentityCount: acc.seenIdentities.size,
      newIdentities: Object.freeze([...acc.newIdentities]),
      hasNewIdentities: acc.newIdentities.length > 0,
      lastPageHasNewIdentities:
        lastPage !== null ? lastPage.hasNewIdentities : false,
      more,
      exhausted,
      failed,
      hadResultsBeforeFailure,
      pages: Object.freeze([...acc.pages]),
      ...(acc.skip === undefined
        ? {}
        : {
            skipReason: acc.skip.reason,
            skipMessage: acc.skip.message,
            ...(acc.skip.retryAt === undefined
              ? {}
              : { retryAt: acc.skip.retryAt }),
          }),
    };
    sources.push(Object.freeze(entry));
  }

  const hasMore = sources.some((entry) => entry.more);

  return Object.freeze({
    snapshotCount: snapshots.length,
    firstRound,
    lastRound,
    hasMore,
    sourceCount: sources.length,
    cycleCount,
    revisitedCount,
    emptyPageSourceCount,
    failedCount,
    cycleSources: Object.freeze(cycleSources),
    revisitedSources: Object.freeze(revisitedSources),
    skipped: Object.freeze(sortSkipped(skipped)),
    sources: Object.freeze(sources),
  });
}

/**
 * Create an isolated, per-query history collector that records successive
 * SearchPageSnapshot values without sharing state across independent queries.
 */
export function createSourcePageCycleHistory<R>(
  getIdentity: ResultIdentity<R>,
): SourcePageCycleHistory<R> {
  if (typeof getIdentity !== "function") {
    throw new TypeError("getIdentity must be a function.");
  }

  const snapshots: SearchPageSnapshot<R>[] = [];

  return {
    record(snapshot: SearchPageSnapshot<R>): SourcePageCycleHistoryReport {
      const next = [...snapshots, snapshot];
      const result = analyzeSourcePageCycleHistory(next, getIdentity);
      snapshots.push(structuredClone(snapshot));
      return result;
    },
    report(): SourcePageCycleHistoryReport {
      return analyzeSourcePageCycleHistory(snapshots, getIdentity);
    },
    get snapshotCount(): number {
      return snapshots.length;
    },
  };
}
