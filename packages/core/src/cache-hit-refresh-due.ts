import {
  summarizeCacheResultAges,
  type CachePageAgeSummary,
  type CacheResultAgeInput,
  type CacheResultAgeSummary,
} from "./cache-result-age-summary.ts";
import type { SourcePolicy } from "./search-cache.ts";

/** Retention portion of a search cache policy needed to project expiry. */
export type RetentionPolicyLike = Pick<SourcePolicy, "keepMs">;

/** Input for explaining when repeated searches stop reusing each saved page. */
export type CacheHitRefreshDueOptions = {
  readonly entries: readonly (CacheResultAgeInput & {
    readonly originalPolicy?: never;
  })[];
  readonly originalPolicy: RetentionPolicyLike;
  readonly currentPolicy: RetentionPolicyLike;
  readonly now: () => number;
};

/** Omit the shared original policy when each entry carries its own. */
export type PerPageRefreshDueOptions = {
  readonly entries: readonly (CacheResultAgeInput & {
    readonly originalPolicy: RetentionPolicyLike;
  })[];
  readonly originalPolicy?: never;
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

type Retention = {
  readonly originalKeepMs: number;
  readonly effectiveKeepMs: number;
};

/** Earliest group of still-reusable pages that expire at the same instant. */
export type NextExpiryGroup<
  Page extends CachePageRefreshReport = CachePageRefreshReport,
> = {
  readonly expiresAt: number;
  readonly remainingMs: number;
  readonly pages: readonly Page[];
};

type RefreshReport<Page extends CachePageRefreshReport> = {
  readonly now: number;
  readonly currentKeepMs: number;
  readonly summary: CacheResultAgeSummary;
  readonly pages: readonly Page[];
  readonly nextExpiry: NextExpiryGroup<Page> | null;
};

/** With a shared original policy, both lifetimes apply to the entire report. */
export type CacheHitRefreshDueReport = RefreshReport<CachePageRefreshReport> &
  Retention;

/** With individual policies, the original and effective lifetimes belong to each page. */
export type PerPageRefreshDueReport = RefreshReport<
  CachePageRefreshReport & Retention
>;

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

function nextExpiry<Page extends CachePageRefreshReport>(
  pages: readonly Page[],
  now: number,
): NextExpiryGroup<Page> | null {
  const reusable = pages.filter(
    (page): page is Page & { expiresAt: number } =>
      page.wouldReuse === true && page.expiresAt !== null,
  );
  if (reusable.length === 0) return null;
  const earliest = Math.min(...reusable.map((page) => page.expiresAt));
  return Object.freeze({
    expiresAt: earliest,
    remainingMs: earliest - now,
    pages: Object.freeze(
      reusable.filter((page) => page.expiresAt === earliest),
    ),
  });
}

/**
 * Supply originalPolicy on each entry or once for the entire report.
 * A longer current policy cannot extend the lifetime saved with a page.
 * Never accesses a cache or issues requests.
 */
export function explainCacheHitRefreshDue(
  options: PerPageRefreshDueOptions,
): PerPageRefreshDueReport;
export function explainCacheHitRefreshDue(
  options: CacheHitRefreshDueOptions,
): CacheHitRefreshDueReport;
export function explainCacheHitRefreshDue(
  options: CacheHitRefreshDueOptions | PerPageRefreshDueOptions,
): CacheHitRefreshDueReport | PerPageRefreshDueReport {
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

  const { entries, originalPolicy } = options;
  const currentKeepMs = readKeepMs(options.currentPolicy, "Current");
  function retention(policy: unknown, label: string): Retention {
    const originalKeepMs = readKeepMs(policy, label);
    return {
      originalKeepMs,
      effectiveKeepMs: Math.min(originalKeepMs, currentKeepMs),
    };
  }

  const shared =
    originalPolicy === undefined ? null : retention(originalPolicy, "Original");
  const now = options.now();
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new RangeError("Current time must be finite.");
  }

  const summary = summarizeCacheResultAges(entries, now);

  function project(
    page: CachePageAgeSummary,
    { originalKeepMs, effectiveKeepMs }: Retention,
  ): CachePageRefreshReport {
    if (page.outcome === "skipped" || page.fetchedAt === null) {
      const skipped = page.outcome === "skipped";
      return {
        source: page.source,
        page: page.page,
        outcome: page.outcome,
        status: skipped ? "skipped" : "missing-timestamp",
        empty: page.empty,
        fromCache: page.fromCache,
        fetchedAt: null,
        ageMs: null,
        expiresAt: null,
        remainingMs: null,
        wouldReuse: skipped ? false : null,
        limitingPolicy: null,
        ...(page.retryAt === undefined ? {} : { retryAt: page.retryAt }),
      };
    }

    const limitingPolicy: LimitingRetentionPolicy =
      originalKeepMs < currentKeepMs
        ? "original"
        : currentKeepMs < originalKeepMs
          ? "current"
          : "same";
    const expiresAt = page.fetchedAt + effectiveKeepMs;
    const wouldReuse = now < expiresAt;
    const remainingMs = wouldReuse ? expiresAt - now : 0;
    const status: CachePageRefreshStatus = page.fromCache
      ? wouldReuse
        ? "cached-fresh"
        : "cached-expired"
      : "fresh-noncached";

    return {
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
    };
  }

  if (shared) {
    if (entries.some((entry) => entry.originalPolicy !== undefined)) {
      throw new TypeError(
        "Supply originalPolicy either once or on each entry.",
      );
    }
    const pages = summary.pages.map((page) =>
      Object.freeze(project(page, shared)),
    );
    return Object.freeze({
      now,
      originalKeepMs: shared.originalKeepMs,
      currentKeepMs,
      effectiveKeepMs: shared.effectiveKeepMs,
      summary,
      pages: Object.freeze(pages),
      nextExpiry: nextExpiry(pages, now),
    });
  }

  // The age summary preserves input order, even for repeated source/page pairs.
  const pages = summary.pages.map((page, index) => {
    const limits = retention(
      entries[index].originalPolicy,
      `Original at index ${index}`,
    );
    return Object.freeze({ ...project(page, limits), ...limits });
  });
  return Object.freeze({
    now,
    currentKeepMs,
    summary,
    pages: Object.freeze(pages),
    nextExpiry: nextExpiry(pages, now),
  });
}
