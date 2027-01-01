import {
  createSearchCache,
  type CacheFile,
  type SavedAnswer,
  type SourcePolicy,
} from "./search-cache.ts";

/** One supplied query in a synthetic retention replay sequence. */
export type ReplayQuery = {
  readonly id?: string;
  readonly source: string;
  readonly text: string;
  readonly owner?: string;
  readonly limit?: number;
  readonly page?: number;
  /** Injected timestamp in milliseconds since Unix epoch. */
  readonly at: number;
  /** Synthetic answer returned if the source is called. Defaults to an empty ok result. */
  readonly answer?: SavedAnswer;
};

/** Options for replaying one query sequence under two retention periods. */
export type RetentionReplayOptions = {
  readonly queries: readonly ReplayQuery[];
  /** Per-source daily request limits shared identically by both runs. */
  readonly dailyLimits: Readonly<Record<string, number>>;
  /** Retention period in milliseconds for the baseline run. */
  readonly baselineKeepMs: number;
  /** Retention period in milliseconds for the candidate run. */
  readonly candidateKeepMs: number;
};

/** Details of the first query that became unavailable in a run or source. */
export type UnavailableQuery = {
  readonly index: number;
  readonly id?: string;
  readonly source: string;
  readonly text: string;
  readonly page?: number;
  readonly at: number;
  readonly kind: string;
  readonly message: string;
  readonly retryAt?: number;
};

/** Per-source counters and first unavailable query from one replay run. */
export type SourceRetentionSummary = {
  readonly source: string;
  readonly dailyLimit: number | null;
  readonly queries: number;
  readonly calls: number;
  readonly cacheHits: number;
  readonly emptyHits: number;
  readonly limitSkips: number;
  readonly otherFailures: number;
  readonly firstUnavailable: UnavailableQuery | null;
};

/** Result of replaying the sequence through one in-memory search cache. */
export type RetentionReplayRun = {
  readonly keepMs: number;
  readonly firstUnavailable: UnavailableQuery | null;
  readonly totalCalls: number;
  readonly totalCacheHits: number;
  readonly totalLimitSkips: number;
  readonly sources: readonly SourceRetentionSummary[];
};

/** Side-by-side comparison of two retention periods under identical daily limits. */
export type CacheRetentionBudgetImpact = {
  readonly baseline: RetentionReplayRun;
  readonly candidate: RetentionReplayRun;
  readonly delta: {
    readonly calls: number;
    readonly cacheHits: number;
    readonly limitSkips: number;
  };
};

type MutableSourceStats = {
  source: string;
  dailyLimit: number | null;
  queries: number;
  calls: number;
  cacheHits: number;
  emptyHits: number;
  limitSkips: number;
  otherFailures: number;
  firstUnavailable: UnavailableQuery | null;
};

const EMPTY_ANSWER: SavedAnswer = Object.freeze({
  ok: true,
  results: Object.freeze([]),
});

function createInMemoryCacheFile(): CacheFile {
  let text: string | undefined;
  return {
    async read() {
      return text;
    },
    async replace(next: string) {
      text = next;
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snapshotAnswer(
  value: unknown,
  index: number,
): SavedAnswer | undefined {
  if (value === undefined) return undefined;
  const answer = isPlainRecord(value) ? value : {};
  const { ok } = answer;
  if (typeof ok !== "boolean") {
    throw new RangeError(`Query at index ${index} has an invalid answer.`);
  }
  if (ok) {
    const { results } = answer;
    if (!Array.isArray(results)) {
      throw new RangeError(
        `Query at index ${index} ok answer must contain a results array.`,
      );
    }
    return { ok, results: structuredClone(results) };
  }
  const { kind, message, retryAt } = answer;
  if (typeof kind !== "string" || kind.length === 0) {
    throw new RangeError(
      `Query at index ${index} failure answer must have a non-empty kind.`,
    );
  }
  if (typeof message !== "string") {
    throw new RangeError(
      `Query at index ${index} failure answer must have a string message.`,
    );
  }
  if (
    retryAt !== undefined &&
    (typeof retryAt !== "number" || !Number.isFinite(retryAt))
  ) {
    throw new RangeError(
      `Query at index ${index} failure answer retryAt must be finite.`,
    );
  }
  return { ok, kind, message, retryAt };
}

function snapshotOptions(
  options: RetentionReplayOptions,
): RetentionReplayOptions {
  if (!isPlainRecord(options)) {
    throw new TypeError("Replay options must be an object.");
  }
  const {
    queries: suppliedQueries,
    dailyLimits: suppliedLimits,
    baselineKeepMs,
    candidateKeepMs,
  } = options;
  if (!Array.isArray(suppliedQueries)) {
    throw new TypeError("Replay queries must be an array.");
  }
  if (!isPlainRecord(suppliedLimits)) {
    throw new TypeError("Daily limits must be an object.");
  }
  if (!Number.isFinite(baselineKeepMs) || baselineKeepMs < 0) {
    throw new RangeError(
      "Baseline retention period must be a finite non-negative number.",
    );
  }
  if (!Number.isFinite(candidateKeepMs) || candidateKeepMs < 0) {
    throw new RangeError(
      "Candidate retention period must be a finite non-negative number.",
    );
  }

  const dailyLimits: Record<string, number> = Object.create(null);
  for (const source of Object.getOwnPropertyNames(suppliedLimits)) {
    const limit = suppliedLimits[source];
    if (source.length === 0) {
      throw new RangeError("Daily limit source name must be non-empty.");
    }
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError(
        `Daily limit for ${source} must be a non-negative safe integer.`,
      );
    }
    dailyLimits[source] = limit;
  }

  const queries: ReplayQuery[] = [];
  let previousAt = -Infinity;
  for (let index = 0; index < suppliedQueries.length; index++) {
    const query = suppliedQueries[index];
    if (!isPlainRecord(query)) {
      throw new RangeError(`Query at index ${index} must be an object.`);
    }
    const { id, source, text, owner, limit, page, at } = query;
    if (typeof source !== "string" || source.length === 0) {
      throw new RangeError(
        `Query at index ${index} must have a non-empty source.`,
      );
    }
    if (typeof text !== "string") {
      throw new RangeError(`Query at index ${index} must have string text.`);
    }
    if (id !== undefined && (typeof id !== "string" || !id)) {
      throw new RangeError(
        `Query at index ${index} id must be a non-empty string when provided.`,
      );
    }
    if (owner !== undefined && typeof owner !== "string") {
      throw new RangeError(
        `Query at index ${index} owner must be a string when provided.`,
      );
    }
    if (
      limit !== undefined &&
      (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
    ) {
      throw new RangeError(
        `Query at index ${index} limit must be a positive safe integer when provided.`,
      );
    }
    if (
      page !== undefined &&
      (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1)
    ) {
      throw new RangeError(
        `Query at index ${index} page must be a positive safe integer when provided.`,
      );
    }
    if (typeof at !== "number" || !Number.isFinite(at)) {
      throw new RangeError(
        `Query at index ${index} timestamp must be a finite number.`,
      );
    }
    if (at < previousAt) {
      throw new RangeError(
        `Query at index ${index} timestamp must not move backwards.`,
      );
    }
    previousAt = at;
    queries.push({
      id,
      source,
      text,
      owner,
      limit,
      page,
      at,
      answer: snapshotAnswer(query.answer, index),
    });
  }

  return { queries, dailyLimits, baselineKeepMs, candidateKeepMs };
}

async function replayWithRetention(
  queries: readonly ReplayQuery[],
  dailyLimits: Readonly<Record<string, number>>,
  keepMs: number,
): Promise<RetentionReplayRun> {
  let now = 0;
  const cache = createSearchCache({
    file: createInMemoryCacheFile(),
    now: () => now,
  });

  const statsBySource = new Map<string, MutableSourceStats>();
  let firstUnavailable: UnavailableQuery | null = null;
  let totalCalls = 0;
  let totalCacheHits = 0;
  let totalLimitSkips = 0;

  const getStats = (source: string): MutableSourceStats => {
    let stats = statsBySource.get(source);
    if (!stats) {
      const hasLimit = Object.hasOwn(dailyLimits, source);
      stats = {
        source,
        dailyLimit: hasLimit ? dailyLimits[source] : null,
        queries: 0,
        calls: 0,
        cacheHits: 0,
        emptyHits: 0,
        limitSkips: 0,
        otherFailures: 0,
        firstUnavailable: null,
      };
      statsBySource.set(source, stats);
    }
    return stats;
  };

  for (let index = 0; index < queries.length; index++) {
    const query = queries[index];
    now = query.at;
    const stats = getStats(query.source);
    stats.queries++;

    const hasLimit = Object.hasOwn(dailyLimits, query.source);
    const policy: SourcePolicy = {
      saveToDisk: false,
      keepMs,
      ...(hasLimit ? { dailyLimit: dailyLimits[query.source] } : {}),
    };
    let called = false;

    const answer = await cache.search(
      query.source,
      {
        text: query.text,
        ...(query.owner === undefined ? {} : { owner: query.owner }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.page === undefined ? {} : { page: query.page }),
      },
      policy,
      async () => {
        called = true;
        stats.calls++;
        totalCalls++;
        return query.answer ?? EMPTY_ANSWER;
      },
    );

    if (answer.ok) {
      if (answer.fromCache === true) {
        stats.cacheHits++;
        totalCacheHits++;
        if (answer.results.length === 0) stats.emptyHits++;
      }
      continue;
    }

    if (answer.kind === "limit-reached" && !called) {
      stats.limitSkips++;
      totalLimitSkips++;
    } else {
      stats.otherFailures++;
    }

    const unavailable: UnavailableQuery = Object.freeze({
      index,
      ...(query.id === undefined ? {} : { id: query.id }),
      source: query.source,
      text: query.text,
      ...(query.page === undefined ? {} : { page: query.page }),
      at: query.at,
      kind: answer.kind,
      message: answer.message,
      ...(answer.retryAt === undefined ? {} : { retryAt: answer.retryAt }),
    });

    if (stats.firstUnavailable === null) stats.firstUnavailable = unavailable;
    if (firstUnavailable === null) firstUnavailable = unavailable;
  }

  const sources = [...statsBySource.values()]
    .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0))
    .map((stats) => Object.freeze({ ...stats }));

  return Object.freeze({
    keepMs,
    firstUnavailable,
    totalCalls,
    totalCacheHits,
    totalLimitSkips,
    sources: Object.freeze(sources),
  });
}

/**
 * Replay the same supplied sequence of repeated and paged queries through two
 * separate in-memory search caches under two retention periods with identical
 * per-source daily request limits.
 */
export async function compareCacheRetentionBudgetImpact(
  options: RetentionReplayOptions,
): Promise<CacheRetentionBudgetImpact> {
  // Capture the validated workload before either cache can yield to the caller.
  const { queries, dailyLimits, baselineKeepMs, candidateKeepMs } =
    snapshotOptions(options);

  const baseline = await replayWithRetention(
    queries,
    dailyLimits,
    baselineKeepMs,
  );
  const candidate = await replayWithRetention(
    queries,
    dailyLimits,
    candidateKeepMs,
  );

  return Object.freeze({
    baseline,
    candidate,
    delta: Object.freeze({
      calls: candidate.totalCalls - baseline.totalCalls,
      cacheHits: candidate.totalCacheHits - baseline.totalCacheHits,
      limitSkips: candidate.totalLimitSkips - baseline.totalLimitSkips,
    }),
  });
}
