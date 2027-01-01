import type { CachedAnswer, SavedAnswer } from "./search-cache.ts";

export type CacheResultAgeInput = {
  readonly source: string;
  readonly page: number;
  readonly answer: CachedAnswer<SavedAnswer>;
};

export type CachePageAgeSummary = {
  readonly source: string;
  readonly page: number;
  readonly outcome: "success" | "skipped";
  readonly empty: boolean;
  readonly fromCache: boolean;
  readonly fetchedAt: number | null;
  readonly ageMs: number | null;
  readonly retryAt?: number;
};

export type CacheSourceAgeSummary = {
  readonly source: string;
  readonly pageCount: number;
  readonly successfulCount: number;
  readonly emptyCount: number;
  readonly skippedCount: number;
  readonly oldestFetchedAt: number | null;
  readonly newestFetchedAt: number | null;
  readonly ageMs: number | null;
};

export type CacheResultAgeSummary = {
  readonly pages: readonly CachePageAgeSummary[];
  readonly sources: readonly CacheSourceAgeSummary[];
};

type SourceAccumulator = {
  pageCount: number;
  successfulCount: number;
  emptyCount: number;
  skippedCount: number;
  oldestFetchedAt: number | null;
  newestFetchedAt: number | null;
  hasUnknownTime: boolean;
};

/** Summarize supplied cache answers without accessing the cache or their payloads. */
export function summarizeCacheResultAges(
  entries: readonly CacheResultAgeInput[],
  now: number,
): CacheResultAgeSummary {
  if (!Array.isArray(entries))
    throw new TypeError("Cache answers must be an array.");
  if (!Number.isFinite(now))
    throw new RangeError("Current time must be finite.");

  const grouped = new Map<string, SourceAccumulator>();
  const pages: CachePageAgeSummary[] = [];
  for (const entry of entries) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.source !== "string" ||
      entry.source.length === 0 ||
      !Number.isSafeInteger(entry.page) ||
      entry.page < 1 ||
      typeof entry.answer !== "object" ||
      entry.answer === null ||
      typeof entry.answer.ok !== "boolean"
    )
      throw new RangeError("Invalid cached answer identity or value.");

    let page: CachePageAgeSummary;
    let sourceSummary = grouped.get(entry.source);
    if (sourceSummary === undefined) {
      sourceSummary = {
        pageCount: 0,
        successfulCount: 0,
        emptyCount: 0,
        skippedCount: 0,
        oldestFetchedAt: null,
        newestFetchedAt: null,
        hasUnknownTime: false,
      };
      grouped.set(entry.source, sourceSummary);
    }

    if (entry.answer.ok) {
      if (!Array.isArray(entry.answer.results)) {
        throw new RangeError("Successful cached answers must contain results.");
      }
      const empty = entry.answer.results.length === 0;
      const fetchedAt = entry.answer.fetchedAt;
      const validTime =
        typeof fetchedAt === "number" &&
        Number.isFinite(fetchedAt) &&
        fetchedAt <= now;
      page = Object.freeze({
        source: entry.source,
        page: entry.page,
        outcome: "success",
        empty,
        fromCache: entry.answer.fromCache === true,
        fetchedAt: validTime ? fetchedAt : null,
        ageMs: validTime ? now - fetchedAt : null,
      });
      sourceSummary.successfulCount += 1;
      if (empty) sourceSummary.emptyCount += 1;
      if (validTime) {
        if (!sourceSummary.hasUnknownTime) {
          if (
            sourceSummary.oldestFetchedAt === null ||
            fetchedAt < sourceSummary.oldestFetchedAt
          ) {
            sourceSummary.oldestFetchedAt = fetchedAt;
          }
          if (
            sourceSummary.newestFetchedAt === null ||
            fetchedAt > sourceSummary.newestFetchedAt
          ) {
            sourceSummary.newestFetchedAt = fetchedAt;
          }
        }
      } else {
        sourceSummary.hasUnknownTime = true;
      }
    } else {
      const retryAt = entry.answer.retryAt;
      if (retryAt !== undefined && !Number.isFinite(retryAt)) {
        throw new RangeError("Retry time must be finite.");
      }
      page = Object.freeze({
        source: entry.source,
        page: entry.page,
        outcome: "skipped",
        empty: false,
        fromCache: false,
        fetchedAt: null,
        ageMs: null,
        ...(retryAt === undefined ? {} : { retryAt }),
      });
      sourceSummary.skippedCount += 1;
    }
    sourceSummary.pageCount += 1;
    pages.push(page);
  }

  const sources = [...grouped]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([source, sourceSummary]) => {
      const hasConsistentTimes =
        !sourceSummary.hasUnknownTime && sourceSummary.successfulCount > 0;
      const oldest = hasConsistentTimes ? sourceSummary.oldestFetchedAt : null;
      const newest = hasConsistentTimes ? sourceSummary.newestFetchedAt : null;
      return Object.freeze({
        source,
        pageCount: sourceSummary.pageCount,
        successfulCount: sourceSummary.successfulCount,
        emptyCount: sourceSummary.emptyCount,
        skippedCount: sourceSummary.skippedCount,
        oldestFetchedAt: oldest,
        newestFetchedAt: newest,
        ageMs: oldest === null ? null : now - oldest,
      });
    });

  return Object.freeze({
    pages: Object.freeze(pages),
    sources: Object.freeze(sources),
  });
}
