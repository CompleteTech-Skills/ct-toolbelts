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

/** Summarize supplied cache answers without accessing the cache or their payloads. */
export function summarizeCacheResultAges(
  entries: readonly CacheResultAgeInput[],
  now: number,
): CacheResultAgeSummary {
  if (!Array.isArray(entries))
    throw new TypeError("Cache answers must be an array.");
  if (!Number.isFinite(now))
    throw new RangeError("Current time must be finite.");

  const grouped = new Map<string, CachePageAgeSummary[]>();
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
    if (entry.answer.ok) {
      if (!Array.isArray(entry.answer.results)) {
        throw new RangeError("Successful cached answers must contain results.");
      }
      const fetchedAt = entry.answer.fetchedAt;
      const validTime =
        typeof fetchedAt === "number" &&
        Number.isFinite(fetchedAt) &&
        fetchedAt <= now;
      page = Object.freeze({
        source: entry.source,
        page: entry.page,
        outcome: "success",
        empty: entry.answer.results.length === 0,
        fromCache: entry.answer.fromCache === true,
        fetchedAt: validTime ? fetchedAt : null,
        ageMs: validTime ? now - fetchedAt : null,
      });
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
    }
    pages.push(page);
    const sourcePages = grouped.get(entry.source) ?? [];
    sourcePages.push(page);
    grouped.set(entry.source, sourcePages);
  }

  const sources = [...grouped]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([source, sourcePages]) => {
      const successful = sourcePages.filter(
        (page) => page.outcome === "success",
      );
      const times = successful.map((page) => page.fetchedAt);
      const consistent = times.every((time): time is number => time !== null);
      const oldest = consistent && times.length ? Math.min(...times) : null;
      const newest = consistent && times.length ? Math.max(...times) : null;
      return Object.freeze({
        source,
        pageCount: sourcePages.length,
        successfulCount: successful.length,
        emptyCount: successful.filter((page) => page.empty).length,
        skippedCount: sourcePages.length - successful.length,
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
