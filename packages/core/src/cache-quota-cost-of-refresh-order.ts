import {
  createSearchCache,
  type CacheFile,
  type SavedAnswer,
  type SourcePolicy,
} from "./search-cache.ts";

/** Normalized page identity for a source search request. */
export type RefreshPageQuery = {
  readonly source: string;
  readonly text: string;
  readonly owner?: string;
  readonly limit?: number;
  readonly page?: number;
};

/** One pre-seeded cache entry shared identically as the starting state of both replays. */
export type StartingCacheEntry = RefreshPageQuery & {
  readonly fetchedAt: number;
  readonly keepMs: number;
  readonly results: readonly unknown[];
};

/** Per-source retention and daily request allowance. */
export type RefreshSourceAllowance = {
  readonly keepMs: number;
  readonly dailyLimit?: number;
};

/** A named multi-page query and its required pages. */
export type RequiredMultiPageQuery = {
  readonly id: string;
  readonly pages: readonly RefreshPageQuery[];
};

/** One caller-supplied request step in a refresh order. */
export type RefreshOrderStep = RefreshPageQuery & {
  /** Synthetic answer returned if the source is called. Defaults to an empty ok result. */
  readonly answer?: SavedAnswer;
  /** Optional injected timestamp in ms; defaults to the previous timestamp (starting at `now`). */
  readonly at?: number;
};

/** A caller-supplied named refresh ordering to replay. */
export type RefreshOrder = {
  readonly name: string;
  readonly steps: readonly RefreshOrderStep[];
};

/** Inputs for an offline rehearsal comparing two caller-supplied refresh orders. */
export type RefreshOrderRehearsalOptions = {
  /** Fixed starting clock in milliseconds since Unix epoch. */
  readonly now: number;
  /** Per-source cache retention and daily request allowance. */
  readonly sources: Readonly<Record<string, RefreshSourceAllowance>>;
  /** Optional pre-seeded starting cache entries shared identically by both runs. */
  readonly startingCache?: readonly StartingCacheEntry[];
  /** Multi-page queries evaluated for completeness using distinct required pages. */
  readonly requiredQueries: readonly RequiredMultiPageQuery[];
  /** First caller-supplied refresh order to replay. */
  readonly first: RefreshOrder;
  /** Second caller-supplied refresh order to replay. */
  readonly second: RefreshOrder;
};

/** Outcome of replaying one step through the search cache. */
export type RefreshPageOutcome =
  "from-cache" | "fetched" | "skipped-for-quota" | "failed";

/** Recorded outcome for one requested page step in a refresh order. */
export type RefreshStepRecord = {
  readonly index: number;
  readonly source: string;
  readonly text: string;
  readonly owner?: string;
  readonly limit?: number;
  readonly page?: number;
  readonly at: number;
  readonly outcome: RefreshPageOutcome;
  readonly duplicate: boolean;
  readonly empty?: boolean;
  readonly fromCache: boolean;
  readonly fetchedAt?: number;
  readonly retryAt?: number;
  readonly errorKind?: string;
  readonly errorMessage?: string;
};

/** Per-source request accounting from one replay run. */
export type RefreshSourceSummary = {
  readonly source: string;
  readonly dailyLimit: number | null;
  readonly keepMs: number;
  readonly requests: number;
  readonly duplicateRequests: number;
  readonly fromCache: number;
  readonly fetched: number;
  readonly emptyOk: number;
  readonly skippedForQuota: number;
  readonly otherFailures: number;
};

/** Completeness report for one multi-page query after replaying an ordering. */
export type MultiPageQueryCompleteness = {
  readonly id: string;
  readonly requiredPages: number;
  readonly availablePages: number;
  readonly missingPages: readonly RefreshPageQuery[];
  readonly complete: boolean;
};

/** Total call accounting counts for one replay run. */
export type RefreshOrderCounts = {
  readonly requests: number;
  readonly duplicateRequests: number;
  readonly fromCache: number;
  readonly fetched: number;
  readonly emptyOk: number;
  readonly skippedForQuota: number;
  readonly otherFailures: number;
};

/** Full replay result for one caller-supplied refresh ordering. */
export type RefreshOrderReplay = {
  readonly name: string;
  readonly steps: readonly RefreshStepRecord[];
  readonly counts: RefreshOrderCounts;
  readonly bySource: readonly RefreshSourceSummary[];
  readonly queries: readonly MultiPageQueryCompleteness[];
  readonly completeQueryIds: readonly string[];
};

/** Side-by-side comparison of two caller-supplied refresh orders. */
export type RefreshOrderComparison = {
  readonly first: RefreshOrderReplay;
  readonly second: RefreshOrderReplay;
  readonly completeOnlyInFirst: readonly string[];
  readonly completeOnlyInSecond: readonly string[];
  readonly completeInBoth: readonly string[];
  readonly incompleteInBoth: readonly string[];
  readonly delta: {
    readonly requests: number;
    readonly duplicateRequests: number;
    readonly fromCache: number;
    readonly fetched: number;
    readonly skippedForQuota: number;
  };
};

type StoredResult = {
  fetchedAt: number;
  keepMs: number;
  answer: { ok: true; results: readonly unknown[] };
};

type SerializedCacheState = {
  version: 1;
  counts: Record<string, number>;
  results: Record<string, StoredResult>;
  blocks: Record<string, number>;
};

type NormalizedQueryEntry = {
  readonly key: string;
  readonly page: RefreshPageQuery;
};

type NormalizedRequiredQuery = {
  readonly id: string;
  readonly distinctPages: readonly NormalizedQueryEntry[];
};

type MutableSourceStats = {
  source: string;
  dailyLimit: number | null;
  keepMs: number;
  requests: number;
  duplicateRequests: number;
  fromCache: number;
  fetched: number;
  emptyOk: number;
  skippedForQuota: number;
  otherFailures: number;
};

const { createHash } = process.getBuiltinModule("node:crypto");

const EMPTY_ANSWER: SavedAnswer = Object.freeze({
  ok: true,
  results: Object.freeze([]),
});

function createInMemoryCacheFile(initialText: string): CacheFile {
  let text: string | undefined = initialText;
  return {
    async read() {
      return text;
    },
    async replace(next: string) {
      text = next;
    },
  };
}

function searchKey(input: RefreshPageQuery): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneAnswer(answer: SavedAnswer): SavedAnswer {
  return answer.ok ? structuredClone(answer) : { ...answer };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function freezePageQuery(page: RefreshPageQuery): RefreshPageQuery {
  return Object.freeze({
    source: page.source,
    text: page.text,
    ...(page.owner === undefined ? {} : { owner: page.owner }),
    ...(page.limit === undefined ? {} : { limit: page.limit }),
    ...(page.page === undefined ? {} : { page: page.page }),
  });
}

function validatePageQuery(
  value: unknown,
  sources: Readonly<Record<string, RefreshSourceAllowance>>,
  label: string,
): RefreshPageQuery {
  if (!isPlainRecord(value)) {
    throw new RangeError(`${label} must be an object.`);
  }
  if (typeof value.source !== "string" || value.source.length === 0) {
    throw new RangeError(`${label} must have a non-empty source.`);
  }
  if (!Object.hasOwn(sources, value.source)) {
    throw new RangeError(
      `${label} references unknown source "${value.source}".`,
    );
  }
  if (typeof value.text !== "string") {
    throw new RangeError(`${label} must have string text.`);
  }
  if (value.owner !== undefined && typeof value.owner !== "string") {
    throw new RangeError(`${label} owner must be a string when provided.`);
  }
  if (
    value.limit !== undefined &&
    (typeof value.limit !== "number" ||
      !Number.isSafeInteger(value.limit) ||
      value.limit < 1)
  ) {
    throw new RangeError(
      `${label} limit must be a positive safe integer when provided.`,
    );
  }
  if (
    value.page !== undefined &&
    (typeof value.page !== "number" ||
      !Number.isSafeInteger(value.page) ||
      value.page < 1)
  ) {
    throw new RangeError(
      `${label} page must be a positive safe integer when provided.`,
    );
  }
  return value as RefreshPageQuery;
}

function validateAnswer(value: unknown, label: string): SavedAnswer {
  if (value === undefined) return EMPTY_ANSWER;
  if (!isPlainRecord(value) || typeof value.ok !== "boolean") {
    throw new RangeError(`${label} has an invalid answer.`);
  }
  if (value.ok) {
    if (!Array.isArray(value.results)) {
      throw new RangeError(`${label} ok answer must contain a results array.`);
    }
    return value as SavedAnswer;
  }
  if (typeof value.kind !== "string" || value.kind.length === 0) {
    throw new RangeError(`${label} failure answer must have a non-empty kind.`);
  }
  if (typeof value.message !== "string") {
    throw new RangeError(`${label} failure answer must have a string message.`);
  }
  if (value.retryAt !== undefined && !Number.isFinite(value.retryAt)) {
    throw new RangeError(`${label} failure answer retryAt must be finite.`);
  }
  return value as SavedAnswer;
}

function validateOrder(
  order: unknown,
  now: number,
  sources: Readonly<Record<string, RefreshSourceAllowance>>,
  label: string,
): RefreshOrder {
  if (!isPlainRecord(order)) {
    throw new TypeError(`${label} order must be an object.`);
  }
  if (typeof order.name !== "string" || order.name.length === 0) {
    throw new RangeError(`${label} order name must be a non-empty string.`);
  }
  if (!Array.isArray(order.steps)) {
    throw new TypeError(`${label} order steps must be an array.`);
  }
  let previousAt = now;
  for (let index = 0; index < order.steps.length; index++) {
    const stepLabel = `${label} order step ${index}`;
    const step = order.steps[index];
    validatePageQuery(step, sources, stepLabel);
    const stepRecord = step as Record<string, unknown>;
    if (stepRecord.at !== undefined) {
      if (
        typeof stepRecord.at !== "number" ||
        !Number.isFinite(stepRecord.at)
      ) {
        throw new RangeError(`${stepLabel} timestamp must be a finite number.`);
      }
      if (stepRecord.at < previousAt) {
        throw new RangeError(
          `${stepLabel} timestamp must not move backwards or precede now.`,
        );
      }
      previousAt = stepRecord.at;
    }
    validateAnswer(stepRecord.answer, stepLabel);
  }
  return order as RefreshOrder;
}

function validateAndNormalizeRequiredQueries(
  requiredQueries: unknown,
  sources: Readonly<Record<string, RefreshSourceAllowance>>,
): NormalizedRequiredQuery[] {
  if (!Array.isArray(requiredQueries)) {
    throw new TypeError("Required queries must be an array.");
  }
  const seenIds = new Set<string>();
  const normalized: NormalizedRequiredQuery[] = [];

  for (let index = 0; index < requiredQueries.length; index++) {
    const entry = requiredQueries[index];
    if (!isPlainRecord(entry)) {
      throw new RangeError(
        `Required query at index ${index} must be an object.`,
      );
    }
    if (typeof entry.id !== "string" || entry.id.length === 0) {
      throw new RangeError(
        `Required query at index ${index} must have a non-empty id.`,
      );
    }
    if (seenIds.has(entry.id)) {
      throw new RangeError(`Duplicate required query id "${entry.id}".`);
    }
    seenIds.add(entry.id);

    if (!Array.isArray(entry.pages) || entry.pages.length === 0) {
      throw new RangeError(
        `Required query "${entry.id}" must have at least one page.`,
      );
    }

    const byKey = new Map<string, RefreshPageQuery>();
    for (let pageIndex = 0; pageIndex < entry.pages.length; pageIndex++) {
      const page = validatePageQuery(
        entry.pages[pageIndex],
        sources,
        `Required query "${entry.id}" page ${pageIndex}`,
      );
      const key = searchKey(page);
      if (!byKey.has(key)) {
        byKey.set(key, freezePageQuery(page));
      }
    }

    normalized.push({
      id: entry.id,
      distinctPages: [...byKey.entries()].map(([key, page]) => ({ key, page })),
    });
  }

  return normalized;
}

function buildInitialCacheSnapshot(
  startingCache: readonly StartingCacheEntry[] | undefined,
  sources: Readonly<Record<string, RefreshSourceAllowance>>,
): {
  readonly serialized: string;
  readonly seedEntries: ReadonlyMap<
    string,
    { fetchedAt: number; keepMs: number; source: string }
  >;
} {
  const state: SerializedCacheState = {
    version: 1,
    counts: {},
    results: {},
    blocks: {},
  };
  const seedEntries = new Map<
    string,
    { fetchedAt: number; keepMs: number; source: string }
  >();

  if (startingCache !== undefined) {
    if (!Array.isArray(startingCache)) {
      throw new TypeError("Starting cache must be an array.");
    }
    for (let index = 0; index < startingCache.length; index++) {
      const label = `Starting cache entry ${index}`;
      const entry = validatePageQuery(startingCache[index], sources, label);
      const raw = startingCache[index] as Record<string, unknown>;
      if (
        typeof raw.fetchedAt !== "number" ||
        !Number.isFinite(raw.fetchedAt)
      ) {
        throw new RangeError(`${label} fetchedAt must be a finite number.`);
      }
      if (
        typeof raw.keepMs !== "number" ||
        !Number.isFinite(raw.keepMs) ||
        raw.keepMs < 0
      ) {
        throw new RangeError(
          `${label} keepMs must be a finite non-negative number.`,
        );
      }
      if (!Array.isArray(raw.results)) {
        throw new RangeError(`${label} results must be an array.`);
      }

      const key = searchKey(entry);
      const previous = seedEntries.get(key);
      if (!previous || raw.fetchedAt >= previous.fetchedAt) {
        state.results[key] = {
          fetchedAt: raw.fetchedAt,
          keepMs: raw.keepMs,
          answer: {
            ok: true,
            results: structuredClone(raw.results),
          },
        };
        seedEntries.set(key, {
          fetchedAt: raw.fetchedAt,
          keepMs: raw.keepMs,
          source: entry.source,
        });
      }
    }
  }

  return {
    serialized: JSON.stringify(state),
    seedEntries,
  };
}

function validateOptions(options: RefreshOrderRehearsalOptions): {
  requiredQueries: NormalizedRequiredQuery[];
  initialSnapshot: {
    readonly serialized: string;
    readonly seedEntries: ReadonlyMap<
      string,
      { fetchedAt: number; keepMs: number; source: string }
    >;
  };
} {
  if (!isPlainRecord(options)) {
    throw new TypeError("Rehearsal options must be an object.");
  }
  if (typeof options.now !== "number" || !Number.isFinite(options.now)) {
    throw new RangeError("Rehearsal clock `now` must be a finite number.");
  }
  if (!isPlainRecord(options.sources)) {
    throw new TypeError("Rehearsal sources must be an object.");
  }
  for (const [source, allowance] of Object.entries(options.sources)) {
    if (source.length === 0) {
      throw new RangeError("Source name must be non-empty.");
    }
    if (!isPlainRecord(allowance)) {
      throw new RangeError(
        `Allowance for source "${source}" must be an object.`,
      );
    }
    if (
      typeof allowance.keepMs !== "number" ||
      !Number.isFinite(allowance.keepMs) ||
      allowance.keepMs < 0
    ) {
      throw new RangeError(
        `Retention keepMs for source "${source}" must be a finite non-negative number.`,
      );
    }
    if (
      allowance.dailyLimit !== undefined &&
      (typeof allowance.dailyLimit !== "number" ||
        !Number.isSafeInteger(allowance.dailyLimit) ||
        allowance.dailyLimit < 0)
    ) {
      throw new RangeError(
        `Daily limit for source "${source}" must be a non-negative safe integer.`,
      );
    }
  }

  const initialSnapshot = buildInitialCacheSnapshot(
    options.startingCache,
    options.sources,
  );
  const requiredQueries = validateAndNormalizeRequiredQueries(
    options.requiredQueries,
    options.sources,
  );
  validateOrder(options.first, options.now, options.sources, "First");
  validateOrder(options.second, options.now, options.sources, "Second");

  return { requiredQueries, initialSnapshot };
}

async function replayOrder(
  order: RefreshOrder,
  nowStart: number,
  sources: Readonly<Record<string, RefreshSourceAllowance>>,
  requiredQueries: readonly NormalizedRequiredQuery[],
  initialSnapshot: {
    readonly serialized: string;
    readonly seedEntries: ReadonlyMap<
      string,
      { fetchedAt: number; keepMs: number; source: string }
    >;
  },
): Promise<RefreshOrderReplay> {
  let currentNow = nowStart;
  const cache = createSearchCache({
    file: createInMemoryCacheFile(initialSnapshot.serialized),
    now: () => currentNow,
  });

  const statsBySource = new Map<string, MutableSourceStats>();
  const getStats = (source: string): MutableSourceStats => {
    let stats = statsBySource.get(source);
    if (!stats) {
      const allowance = sources[source];
      stats = {
        source,
        dailyLimit: allowance.dailyLimit ?? null,
        keepMs: allowance.keepMs,
        requests: 0,
        duplicateRequests: 0,
        fromCache: 0,
        fetched: 0,
        emptyOk: 0,
        skippedForQuota: 0,
        otherFailures: 0,
      };
      statsBySource.set(source, stats);
    }
    return stats;
  };

  const seenStepKeys = new Set<string>();
  const latestAvailableByKey = new Map<string, boolean>();
  const steps: RefreshStepRecord[] = [];
  let duplicateRequests = 0;
  let fromCache = 0;
  let fetched = 0;
  let emptyOk = 0;
  let skippedForQuota = 0;
  let otherFailures = 0;

  for (let index = 0; index < order.steps.length; index++) {
    const step = order.steps[index];
    currentNow = step.at ?? currentNow;
    const key = searchKey(step);
    const duplicate = seenStepKeys.has(key);
    seenStepKeys.add(key);

    const stats = getStats(step.source);
    stats.requests++;
    if (duplicate) {
      stats.duplicateRequests++;
      duplicateRequests++;
    }

    const allowance = sources[step.source];
    const policy: SourcePolicy = {
      saveToDisk: true,
      keepMs: allowance.keepMs,
      ...(allowance.dailyLimit === undefined
        ? {}
        : { dailyLimit: allowance.dailyLimit }),
    };

    const syntheticAnswer = step.answer ?? EMPTY_ANSWER;
    let called = false;

    const answer = await cache.search(
      step.source,
      {
        text: step.text,
        ...(step.owner === undefined ? {} : { owner: step.owner }),
        ...(step.limit === undefined ? {} : { limit: step.limit }),
        ...(step.page === undefined ? {} : { page: step.page }),
      },
      policy,
      async () => {
        called = true;
        stats.fetched++;
        fetched++;
        return cloneAnswer(syntheticAnswer);
      },
    );

    if (answer.ok) {
      const empty = answer.results.length === 0;
      if (empty) {
        stats.emptyOk++;
        emptyOk++;
      }
      const isHit = answer.fromCache === true;
      if (isHit) {
        stats.fromCache++;
        fromCache++;
      }
      latestAvailableByKey.set(key, true);
      steps.push(
        Object.freeze({
          index,
          source: step.source,
          text: step.text,
          ...(step.owner === undefined ? {} : { owner: step.owner }),
          ...(step.limit === undefined ? {} : { limit: step.limit }),
          ...(step.page === undefined ? {} : { page: step.page }),
          at: currentNow,
          outcome: isHit ? "from-cache" : "fetched",
          duplicate,
          empty,
          fromCache: isHit,
          ...(answer.fetchedAt === undefined
            ? {}
            : { fetchedAt: answer.fetchedAt }),
        }),
      );
      continue;
    }

    latestAvailableByKey.set(key, false);
    if (answer.kind === "limit-reached" && !called) {
      stats.skippedForQuota++;
      skippedForQuota++;
      steps.push(
        Object.freeze({
          index,
          source: step.source,
          text: step.text,
          ...(step.owner === undefined ? {} : { owner: step.owner }),
          ...(step.limit === undefined ? {} : { limit: step.limit }),
          ...(step.page === undefined ? {} : { page: step.page }),
          at: currentNow,
          outcome: "skipped-for-quota",
          duplicate,
          fromCache: false,
          ...(answer.retryAt === undefined ? {} : { retryAt: answer.retryAt }),
          errorKind: answer.kind,
          errorMessage: answer.message,
        }),
      );
    } else {
      stats.otherFailures++;
      otherFailures++;
      steps.push(
        Object.freeze({
          index,
          source: step.source,
          text: step.text,
          ...(step.owner === undefined ? {} : { owner: step.owner }),
          ...(step.limit === undefined ? {} : { limit: step.limit }),
          ...(step.page === undefined ? {} : { page: step.page }),
          at: currentNow,
          outcome: "failed",
          duplicate,
          fromCache: false,
          ...(answer.retryAt === undefined ? {} : { retryAt: answer.retryAt }),
          errorKind: answer.kind,
          errorMessage: answer.message,
        }),
      );
    }
  }

  const isPageAvailable = (key: string): boolean => {
    const observed = latestAvailableByKey.get(key);
    if (observed !== undefined) return observed;
    const seeded = initialSnapshot.seedEntries.get(key);
    if (!seeded) return false;
    const policyKeepMs = sources[seeded.source].keepMs;
    return (
      seeded.fetchedAt <= currentNow &&
      seeded.fetchedAt + seeded.keepMs > currentNow &&
      currentNow - seeded.fetchedAt < policyKeepMs
    );
  };

  const queries: MultiPageQueryCompleteness[] = [];
  const completeQueryIds: string[] = [];

  for (const requiredQuery of requiredQueries) {
    const missingPages: RefreshPageQuery[] = [];
    let availablePages = 0;

    for (const entry of requiredQuery.distinctPages) {
      if (isPageAvailable(entry.key)) {
        availablePages++;
      } else {
        missingPages.push(entry.page);
      }
    }

    const complete = missingPages.length === 0;
    if (complete) completeQueryIds.push(requiredQuery.id);

    queries.push(
      Object.freeze({
        id: requiredQuery.id,
        requiredPages: requiredQuery.distinctPages.length,
        availablePages,
        missingPages: Object.freeze(missingPages),
        complete,
      }),
    );
  }

  const bySource = [...statsBySource.values()]
    .sort((a, b) => compareText(a.source, b.source))
    .map((stats) => Object.freeze({ ...stats }));

  return Object.freeze({
    name: order.name,
    steps: Object.freeze(steps),
    counts: Object.freeze({
      requests: order.steps.length,
      duplicateRequests,
      fromCache,
      fetched,
      emptyOk,
      skippedForQuota,
      otherFailures,
    }),
    bySource: Object.freeze(bySource),
    queries: Object.freeze(queries),
    completeQueryIds: Object.freeze(completeQueryIds),
  });
}

/**
 * Deterministically replay two caller-supplied refresh orders independently
 * against the same starting cache snapshot and per-source daily allowances
 * using a fixed/injected clock and synthetic fixture answers.
 *
 * Never mutates a real cache or selects a new scheduling policy.
 */
export async function compareRefreshOrderQuotaCost(
  options: RefreshOrderRehearsalOptions,
): Promise<RefreshOrderComparison> {
  const { requiredQueries, initialSnapshot } = validateOptions(options);

  const first = await replayOrder(
    options.first,
    options.now,
    options.sources,
    requiredQueries,
    initialSnapshot,
  );
  const second = await replayOrder(
    options.second,
    options.now,
    options.sources,
    requiredQueries,
    initialSnapshot,
  );

  const firstComplete = new Set(first.completeQueryIds);
  const secondComplete = new Set(second.completeQueryIds);
  const completeOnlyInFirst: string[] = [];
  const completeOnlyInSecond: string[] = [];
  const completeInBoth: string[] = [];
  const incompleteInBoth: string[] = [];

  for (const query of requiredQueries) {
    const inFirst = firstComplete.has(query.id);
    const inSecond = secondComplete.has(query.id);
    if (inFirst && inSecond) completeInBoth.push(query.id);
    else if (inFirst) completeOnlyInFirst.push(query.id);
    else if (inSecond) completeOnlyInSecond.push(query.id);
    else incompleteInBoth.push(query.id);
  }

  return Object.freeze({
    first,
    second,
    completeOnlyInFirst: Object.freeze(completeOnlyInFirst),
    completeOnlyInSecond: Object.freeze(completeOnlyInSecond),
    completeInBoth: Object.freeze(completeInBoth),
    incompleteInBoth: Object.freeze(incompleteInBoth),
    delta: Object.freeze({
      requests: second.counts.requests - first.counts.requests,
      duplicateRequests:
        second.counts.duplicateRequests - first.counts.duplicateRequests,
      fromCache: second.counts.fromCache - first.counts.fromCache,
      fetched: second.counts.fetched - first.counts.fetched,
      skippedForQuota:
        second.counts.skippedForQuota - first.counts.skippedForQuota,
    }),
  });
}
