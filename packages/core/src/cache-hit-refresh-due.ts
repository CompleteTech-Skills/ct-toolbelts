import {
  summarizeCacheResultAges,
  type CacheResultAgeInput,
  type CacheResultAgeSummary,
} from "./cache-result-age-summary.ts";
import type { SourcePolicy } from "./search-cache.ts";

/** Retention portion of a search cache policy needed to project expiry. */
export type RetentionPolicyLike = Pick<SourcePolicy, "keepMs">;

/** Input for explaining when repeated searches stop reusing each saved page. */
export type CacheHitRefreshDueOptions = {
  readonly entries: readonly CacheResultAgeInput[];
  readonly originalPolicy: RetentionPolicyLike;
  readonly currentPolicy: RetentionPolicyLike;
  readonly now: () => number;
};

/** Distinct classification for each summarized page in the refresh projection. */
export type CachePageRefreshStatus =
  | "cached-fresh"
  | "cached-expired"
  | "fresh-noncached"
  | "missing-timestamp"
  | "skipped";

/** Which retention policy sets the effective freshness boundary. */
export type LimitingRetentionPolicy = "original" | "current" | "same";

/** Per-page freshness boundary, remaining time, and reuse projection. */
export type CachePageRefreshReport = {
  readonly source: string;
  readonly page: number;
  readonly outcome: "success" | "skipped";
  readonly status: CachePageRefreshStatus;
  readonly empty: boolean;
  readonly fromCache: boolean;
  readonly fetchedAt: number | null;
  readonly ageMs: number | null;
  readonly expiresAt: number | null;
  readonly remainingMs: number | null;
  readonly wouldReuse: boolean | null;
  readonly limitingPolicy: LimitingRetentionPolicy | null;
  readonly retryAt?: number;
};

/** Earliest group of still-reusable pages that expire at the same instant. */
export type NextExpiryGroup = {
  readonly expiresAt: number;
  readonly remainingMs: number;
  readonly pages: readonly CachePageRefreshReport[];
};

/** Combined age summary and expiry projection across supplied cache entries. */
export type CacheHitRefreshDueReport = {
  readonly now: number;
  readonly originalKeepMs: number;
  readonly currentKeepMs: number;
  readonly effectiveKeepMs: number;
  readonly summary: CacheResultAgeSummary;
  readonly pages: readonly CachePageRefreshReport[];
  readonly nextExpiry: NextExpiryGroup | null;
};

function readKeepMs(policy: unknown, label: string): number {
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    throw new TypeError(`${label} retention policy must be an object.`);
  }
  const keepMs = (policy as { keepMs?: unknown }).keepMs;
  if (typeof keepMs !== "number" || !Number.isFinite(keepMs) || keepMs < 0) {
    throw new RangeError(
      `${label} retention keepMs must be a finite non-negative number.`,
    );
  }
  return keepMs;
}

/**
 * Combine the existing cache age summary with the original and current
 * retention policies and an injected clock to explain when repeated searches
 * stop reusing each saved page. Never accesses a cache or issues requests.
 */
export function explainCacheHitRefreshDue(
  options: CacheHitRefreshDueOptions,
): CacheHitRefreshDueReport {
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError("Refresh projection options must be an object.");
  }
  if (typeof options.now !== "function") {
    throw new TypeError("Clock function 'now' must be provided.");
  }

  const originalKeepMs = readKeepMs(options.originalPolicy, "Original");
  const currentKeepMs = readKeepMs(options.currentPolicy, "Current");
  const now = options.now();
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new RangeError("Current time must be finite.");
  }

  const effectiveKeepMs = Math.min(originalKeepMs, currentKeepMs);
  const limitingPolicy: LimitingRetentionPolicy =
    originalKeepMs < currentKeepMs
      ? "original"
      : currentKeepMs < originalKeepMs
        ? "current"
        : "same";

  const summary = summarizeCacheResultAges(options.entries, now);

  const pages: CachePageRefreshReport[] = summary.pages.map((page) => {
    if (page.outcome === "skipped") {
      return Object.freeze({
        source: page.source,
        page: page.page,
        outcome: page.outcome,
        status: "skipped",
        empty: false,
        fromCache: false,
        fetchedAt: null,
        ageMs: null,
        expiresAt: null,
        remainingMs: null,
        wouldReuse: false,
        limitingPolicy: null,
        ...(page.retryAt === undefined ? {} : { retryAt: page.retryAt }),
      });
    }

    if (page.fetchedAt === null) {
      return Object.freeze({
        source: page.source,
        page: page.page,
        outcome: page.outcome,
        status: "missing-timestamp",
        empty: page.empty,
        fromCache: page.fromCache,
        fetchedAt: null,
        ageMs: null,
        expiresAt: null,
        remainingMs: null,
        wouldReuse: null,
        limitingPolicy: null,
      });
    }

    const expiresAt = page.fetchedAt + effectiveKeepMs;
    const wouldReuse = now < expiresAt;
    const remainingMs = wouldReuse ? expiresAt - now : 0;
    const status: CachePageRefreshStatus = page.fromCache
      ? wouldReuse
        ? "cached-fresh"
        : "cached-expired"
      : "fresh-noncached";

    return Object.freeze({
      source: page.source,
      page: page.page,
      outcome: page.outcome,
      status,
      empty: page.empty,
      fromCache: page.fromCache,
      fetchedAt: page.fetchedAt,
      ageMs: page.ageMs,
      expiresAt,
      remainingMs,
      wouldReuse,
      limitingPolicy,
    });
  });

  let earliestExpiry: number | null = null;
  const earliestPages: CachePageRefreshReport[] = [];
  for (const page of pages) {
    if (page.wouldReuse !== true || page.expiresAt === null) continue;
    if (earliestExpiry === null || page.expiresAt < earliestExpiry) {
      earliestExpiry = page.expiresAt;
      earliestPages.length = 0;
      earliestPages.push(page);
    } else if (page.expiresAt === earliestExpiry) {
      earliestPages.push(page);
    }
  }
  let nextExpiry: NextExpiryGroup | null = null;
  if (earliestExpiry !== null) {
    nextExpiry = Object.freeze({
      expiresAt: earliestExpiry,
      remainingMs: earliestExpiry - now,
      pages: Object.freeze(earliestPages),
    });
  }

  return Object.freeze({
    now,
    originalKeepMs,
    currentKeepMs,
    effectiveKeepMs,
    summary,
    pages: Object.freeze(pages),
    nextExpiry,
  });
}
