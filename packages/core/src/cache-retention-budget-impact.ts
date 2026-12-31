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

function cloneAnswer(answer: SavedAnswer): SavedAnswer {
  return answer.ok ? structuredClone(answer) : { ...answer };
}

function validateAnswer(value: unknown, index: number): SavedAnswer {
  if (value === undefined) return EMPTY_ANSWER;
  if (!isPlainRecord(value) || typeof value.ok !== "boolean") {
    throw new RangeError(`Query at index ${index} has an invalid answer.`);
  }
  if (value.ok) {
    if (!Array.isArray(value.results)) {
      throw new RangeError(
        `Query at index ${index} ok answer must contain a results array.`,
      );
    }
    return value as SavedAnswer;
  }
  if (typeof value.kind !== "string" || value.kind.length === 0) {
    throw new RangeError(
      `Query at index ${index} failure answer must have a non-empty kind.`,
    );
  }
  if (typeof value.message !== "string") {
    throw new RangeError(
      `Query at index ${index} failure answer must have a string message.`,
    );
  }
  if (value.retryAt !== undefined && !Number.isFinite(value.retryAt)) {
    throw new RangeError(
      `Query at index ${index} failure answer retryAt must be finite.`,
    );
  }
  return value as SavedAnswer;
}

function validateOptions(options: RetentionReplayOptions): void {
  if (!isPlainRecord(options)) {
    throw new TypeError("Replay options must be an object.");
  }
  if (!Array.isArray(options.queries)) {
    throw new TypeError("Replay queries must be an array.");
  }
  if (!isPlainRecord(options.dailyLimits)) {
    throw new TypeError("Daily limits must be an object.");
  }
  if (!Number.isFinite(options.baselineKeepMs) || options.baselineKeepMs < 0) {
    throw new RangeError(
      "Baseline retention period must be a finite non-negative number.",
    );
  }
  if (
    !Number.isFinite(options.candidateKeepMs) ||
    options.candidateKeepMs < 0
  ) {
    throw new RangeError(
      "Candidate retention period must be a finite non-negative number.",
    );
  }

  for (const [source, limit] of Object.entries(options.dailyLimits)) {
    if (source.length === 0) {
      throw new RangeError("Daily limit source name must be non-empty.");
    }
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError(
        `Daily limit for ${source} must be a non-negative safe integer.`,
      );
    }
  }

  let previousAt = -Infinity;
  for (let index = 0; index < options.queries.length; index++) {
    const query = options.queries[index];
    if (!isPlainRecord(query)) {
      throw new RangeError(`Query at index ${index} must be an object.`);
    }
    if (typeof query.source !== "string" || query.source.length === 0) {
      throw new RangeError(
        `Query at index ${index} must have a non-empty source.`,
      );
    }
    if (typeof query.text !== "string") {
      throw new RangeError(`Query at index ${index} must have string text.`);
    }
    if (query.id !== undefined && (typeof query.id !== "string" || !query.id)) {
      throw new RangeError(
        `Query at index ${index} id must be a non-empty string when provided.`,
      );
    }
    if (query.owner !== undefined && typeof query.owner !== "string") {
      throw new RangeError(
        `Query at index ${index} owner must be a string when provided.`,
      );
    }
    if (
      query.limit !== undefined &&
      (typeof query.limit !== "number" ||
        !Number.isSafeInteger(query.limit) ||
        query.limit < 1)
    ) {
      throw new RangeError(
        `Query at index ${index} limit must be a positive safe integer when provided.`,
      );
    }
    if (
      query.page !== undefined &&
      (typeof query.page !== "number" ||
        !Number.isSafeInteger(query.page) ||
        query.page < 1)
    ) {
      throw new RangeError(
        `Query at index ${index} page must be a positive safe integer when provided.`,
      );
    }
    if (typeof query.at !== "number" || !Number.isFinite(query.at)) {
      throw new RangeError(
        `Query at index ${index} timestamp must be a finite number.`,
      );
    }
    if (query.at < previousAt) {
      throw new RangeError(
        `Query at index ${index} timestamp must not move backwards.`,
      );
    }
    previousAt = query.at;
    validateAnswer(query.answer, index);
  }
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
    const syntheticAnswer = query.answer ?? EMPTY_ANSWER;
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
        return cloneAnswer(syntheticAnswer);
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
  validateOptions(options);

  const baseline = await replayWithRetention(
    options.queries,
    options.dailyLimits,
    options.baselineKeepMs,
  );
  const candidate = await replayWithRetention(
    options.queries,
    options.dailyLimits,
    options.candidateKeepMs,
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
