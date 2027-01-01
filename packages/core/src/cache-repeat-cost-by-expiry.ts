import {
  explainCacheHitRefreshDue,
  type CachePageRefreshStatus,
  type LimitingRetentionPolicy,
} from "./cache-hit-refresh-due.ts";
import { createCacheRepeatSavings } from "./cache-repeat-savings.ts";
import type {
  CachedAnswer,
  SavedAnswer,
  SearchCache,
  SourcePolicy,
} from "./search-cache.ts";

/** One paged search step in a supplied replay. */
export type CacheRepeatCostStep = {
  /** Non-empty source identifier. */
  readonly source: string;
  /** Paged search input passed to SearchCache. */
  readonly input: {
    readonly text: string;
    readonly owner?: string;
    readonly limit?: number;
    readonly page?: number;
  };
  /** Source retention and limit policy for this step. */
  readonly policy: SourcePolicy;
  /** Inert callback invoked only when SearchCache issues a request. */
  readonly ask: () => Promise<SavedAnswer>;
  /** Optional timestamp (ms) applied via setNow before this step starts. */
  readonly at?: number;
  /** Optional batch id; consecutive steps sharing a batch start concurrently. */
  readonly batch?: string;
};

/** Options for joining repeat-savings observations with freshness projections. */
export type CacheRepeatCostByExpiryOptions = {
  /** SearchCache instance to observe using isolated storage and a fake clock. */
  readonly cache: SearchCache;
  /** Injected clock function returning the current replay timestamp in ms. */
  readonly now: () => number;
  /** Ordered replay steps (optionally grouped into concurrent batches). */
  readonly steps: readonly CacheRepeatCostStep[];
  /** Optional clock setter called before steps that declare `at`. */
  readonly setNow?: (ms: number) => void;
};

/** Distinct classification of what happened for a single replay step. */
export type CacheRepeatStepOutcome =
  "request" | "cache-hit" | "shared" | "blocked" | "ambiguous";

/** Reason attributed when SearchCache actually invoked the step callback. */
export type CacheRepeatRequestReason =
  "absent-page" | "expired-copy" | "other-invoked";

/** Joined observation and freshness attribution for one replay step. */
export type CacheRepeatCostStepReport = {
  readonly index: number;
  readonly source: string;
  readonly page: number;
  readonly at: number;
  readonly outcome: CacheRepeatStepOutcome;
  readonly invoked: boolean;
  readonly requestReason: CacheRepeatRequestReason | null;
  readonly ok: boolean;
  readonly empty: boolean;
  readonly kind?: string;
  readonly retryAt?: number;
  readonly fetchedAt: number | null;
  readonly expiresAt: number | null;
  readonly remainingMs: number | null;
  readonly wouldReuse: boolean | null;
  readonly limitingPolicy: LimitingRetentionPolicy | null;
  readonly projectionStatus: CachePageRefreshStatus | null;
};

/** Reconciled per-source totals comparing attribution with savings observations. */
export type CacheRepeatCostSourceReport = {
  readonly source: string;
  readonly totalSteps: number;
  readonly askInvocations: number;
  readonly absentPageRequests: number;
  readonly expiredCopyRequests: number;
  readonly otherInvokedRequests: number;
  readonly expiredByPolicyShortening: number;
  readonly succeededInvocations: number;
  readonly failedInvocations: number;
  readonly cacheHits: number;
  readonly sharedAnswers: number;
  readonly blockedAnswers: number;
  readonly ambiguousOutcomes: number;
  readonly reconciled: boolean;
};

/** Full report joining cache-repeat-savings observations with expiry projections. */
export type CacheRepeatCostByExpiryReport = {
  readonly steps: readonly CacheRepeatCostStepReport[];
  readonly sources: readonly CacheRepeatCostSourceReport[];
  readonly allReconciled: boolean;
};

type PriorObservation = {
  readonly answer: CachedAnswer<SavedAnswer>;
  readonly policy: SourcePolicy;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function searchKey(
  source: string,
  input: CacheRepeatCostStep["input"],
): string {
  return JSON.stringify([
    source,
    input.text.trim(),
    input.owner,
    input.limit,
    input.page,
  ]);
}

function validateStep(step: unknown, index: number): CacheRepeatCostStep {
  if (!isPlainObject(step)) {
    throw new RangeError(`Step at index ${index} must be an object.`);
  }
  if (typeof step.source !== "string" || step.source.length === 0) {
    throw new RangeError(
      `Step at index ${index} must have a non-empty source.`,
    );
  }
  if (!isPlainObject(step.input) || typeof step.input.text !== "string") {
    throw new RangeError(
      `Step at index ${index} must have an input object with string text.`,
    );
  }
  if (step.input.owner !== undefined && typeof step.input.owner !== "string") {
    throw new RangeError(
      `Step at index ${index} input.owner must be a string when provided.`,
    );
  }
  if (
    step.input.limit !== undefined &&
    (typeof step.input.limit !== "number" ||
      !Number.isSafeInteger(step.input.limit) ||
      step.input.limit < 1)
  ) {
    throw new RangeError(
      `Step at index ${index} input.limit must be a positive safe integer when provided.`,
    );
  }
  if (
    step.input.page !== undefined &&
    (typeof step.input.page !== "number" ||
      !Number.isSafeInteger(step.input.page) ||
      step.input.page < 1)
  ) {
    throw new RangeError(
      `Step at index ${index} input.page must be a positive safe integer when provided.`,
    );
  }
  if (!isPlainObject(step.policy)) {
    throw new RangeError(`Step at index ${index} must have a policy object.`);
  }
  if (typeof step.policy.saveToDisk !== "boolean") {
    throw new RangeError(
      `Step at index ${index} policy.saveToDisk must be a boolean.`,
    );
  }
  if (
    typeof step.policy.keepMs !== "number" ||
    !Number.isFinite(step.policy.keepMs) ||
    step.policy.keepMs < 0
  ) {
    throw new RangeError(
      `Step at index ${index} policy.keepMs must be a finite non-negative number.`,
    );
  }
  if (
    step.policy.dailyLimit !== undefined &&
    (typeof step.policy.dailyLimit !== "number" ||
      !Number.isSafeInteger(step.policy.dailyLimit) ||
      step.policy.dailyLimit < 0)
  ) {
    throw new RangeError(
      `Step at index ${index} policy.dailyLimit must be a non-negative safe integer when provided.`,
    );
  }
  if (typeof step.ask !== "function") {
    throw new TypeError(`Step at index ${index} must provide an ask function.`);
  }
  if (
    step.at !== undefined &&
    (typeof step.at !== "number" || !Number.isFinite(step.at))
  ) {
    throw new RangeError(
      `Step at index ${index} at timestamp must be a finite number when provided.`,
    );
  }
  if (
    step.batch !== undefined &&
    (typeof step.batch !== "string" || step.batch.length === 0)
  ) {
    throw new RangeError(
      `Step at index ${index} batch must be a non-empty string when provided.`,
    );
  }
  return step as CacheRepeatCostStep;
}

/**
 * Execute one supplied replay through cache-repeat-savings and join each step
 * with the per-page freshness projection from explainCacheHitRefreshDue.
 * Never includes query text, owners, or result payloads in its report.
 */
export async function explainCacheRepeatCostByExpiry(
  options: CacheRepeatCostByExpiryOptions,
): Promise<CacheRepeatCostByExpiryReport> {
  if (!isPlainObject(options)) {
    throw new TypeError("Replay options must be an object.");
  }
  if (
    typeof options.cache !== "object" ||
    options.cache === null ||
    typeof options.cache.search !== "function"
  ) {
    throw new TypeError("A SearchCache instance must be provided.");
  }
  if (typeof options.now !== "function") {
    throw new TypeError("Clock function 'now' must be provided.");
  }
  if (options.setNow !== undefined && typeof options.setNow !== "function") {
    throw new TypeError("Clock setter 'setNow' must be a function.");
  }
  if (!Array.isArray(options.steps)) {
    throw new TypeError("Replay steps must be an array.");
  }

  const validatedSteps = options.steps.map((step, index) =>
    validateStep(step, index),
  );
  const observed = createCacheRepeatSavings(options.cache);
  const lastSuccessfulByKey = new Map<string, PriorObservation>();
  const activeByKey = new Map<string, number>();
  const stepReports: CacheRepeatCostStepReport[] = new Array(
    validatedSteps.length,
  );

  async function runStep(
    step: CacheRepeatCostStep,
    index: number,
  ): Promise<void> {
    if (step.at !== undefined && options.setNow !== undefined) {
      options.setNow(step.at);
    }
    const startedAt = options.now();
    if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) {
      throw new RangeError("Current time must be finite.");
    }

    const page = step.input.page ?? 1;
    const key = searchKey(step.source, step.input);
    const prior = lastSuccessfulByKey.get(key);
    const sharedAtStart = activeByKey.has(key);
    activeByKey.set(key, (activeByKey.get(key) ?? 0) + 1);

    let projectionPage = null;
    if (prior !== undefined) {
      const projection = explainCacheHitRefreshDue({
        entries: [{ source: step.source, page, answer: prior.answer }],
        originalPolicy: prior.policy,
        currentPolicy: step.policy,
        now: () => startedAt,
      });
      projectionPage = projection.pages[0] ?? null;
    }

    let invoked = false;
    try {
      const answer = await observed.search(
        step.source,
        step.input,
        step.policy,
        () => {
          invoked = true;
          return step.ask();
        },
      );

      let outcome: CacheRepeatStepOutcome;
      if (!answer.ok && answer.kind === "limit-reached") {
        outcome = "blocked";
      } else if (answer.fromCache === true) {
        outcome = "cache-hit";
      } else if (!invoked && sharedAtStart) {
        outcome = "shared";
      } else if (!invoked) {
        outcome = "ambiguous";
      } else {
        outcome = "request";
      }

      let requestReason: CacheRepeatRequestReason | null = null;
      if (invoked) {
        if (prior === undefined) {
          requestReason = "absent-page";
        } else if (
          projectionPage !== null &&
          projectionPage.wouldReuse === false
        ) {
          requestReason = "expired-copy";
        } else {
          requestReason = "other-invoked";
        }
      }

      // Only overwrite the prior observation with a newly fetched success so
      // a failed refresh keeps the previously expired copy as the baseline.
      if (answer.ok && answer.fromCache !== true && invoked) {
        lastSuccessfulByKey.set(key, {
          answer,
          policy: {
            saveToDisk: step.policy.saveToDisk,
            keepMs: step.policy.keepMs,
            ...(step.policy.dailyLimit === undefined
              ? {}
              : { dailyLimit: step.policy.dailyLimit }),
          },
        });
      }

      stepReports[index] = Object.freeze({
        index,
        source: step.source,
        page,
        at: startedAt,
        outcome,
        invoked,
        requestReason,
        ok: answer.ok,
        empty: answer.ok ? answer.results.length === 0 : false,
        ...(answer.ok ? {} : { kind: answer.kind }),
        ...(!answer.ok && answer.retryAt !== undefined
          ? { retryAt: answer.retryAt }
          : {}),
        fetchedAt: projectionPage?.fetchedAt ?? null,
        expiresAt: projectionPage?.expiresAt ?? null,
        remainingMs: projectionPage?.remainingMs ?? null,
        wouldReuse: projectionPage?.wouldReuse ?? null,
        limitingPolicy: projectionPage?.limitingPolicy ?? null,
        projectionStatus: projectionPage?.status ?? null,
      });
    } finally {
      const remaining = (activeByKey.get(key) ?? 1) - 1;
      if (remaining === 0) activeByKey.delete(key);
      else activeByKey.set(key, remaining);
    }
  }

  let cursor = 0;
  while (cursor < validatedSteps.length) {
    const batch = validatedSteps[cursor].batch;
    if (batch === undefined) {
      await runStep(validatedSteps[cursor], cursor);
      cursor++;
      continue;
    }
    const group: Array<{ step: CacheRepeatCostStep; index: number }> = [];
    while (
      cursor < validatedSteps.length &&
      validatedSteps[cursor].batch === batch
    ) {
      group.push({ step: validatedSteps[cursor], index: cursor });
      cursor++;
    }
    await Promise.all(group.map(({ step, index }) => runStep(step, index)));
  }

  const savings = observed.snapshot();
  const bySource = new Map<string, CacheRepeatCostStepReport[]>();
  for (const report of stepReports) {
    let list = bySource.get(report.source);
    if (!list) {
      list = [];
      bySource.set(report.source, list);
    }
    list.push(report);
  }

  const sources = [...bySource.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([source, rows]): CacheRepeatCostSourceReport => {
      const observedCounts = savings.bySource[source] ?? {
        askInvocations: 0,
        cacheHits: 0,
        limitResponses: 0,
        sharedAnswers: 0,
        ambiguousOutcomes: 0,
      };
      let absentPageRequests = 0;
      let expiredCopyRequests = 0;
      let otherInvokedRequests = 0;
      let expiredByPolicyShortening = 0;
      let succeededInvocations = 0;
      let failedInvocations = 0;
      let cacheHits = 0;
      let sharedAnswers = 0;
      let blockedAnswers = 0;
      let ambiguousOutcomes = 0;

      for (const row of rows) {
        if (row.invoked) {
          if (row.requestReason === "absent-page") absentPageRequests++;
          else if (row.requestReason === "expired-copy") {
            expiredCopyRequests++;
            if (row.limitingPolicy === "current") expiredByPolicyShortening++;
          } else {
            otherInvokedRequests++;
          }
          if (row.ok) succeededInvocations++;
          else failedInvocations++;
        }
        if (row.outcome === "cache-hit") cacheHits++;
        else if (row.outcome === "shared") sharedAnswers++;
        else if (row.outcome === "blocked") blockedAnswers++;
        else if (row.outcome === "ambiguous") ambiguousOutcomes++;
      }

      const reconciled =
        absentPageRequests + expiredCopyRequests + otherInvokedRequests ===
          observedCounts.askInvocations &&
        cacheHits === observedCounts.cacheHits &&
        sharedAnswers === observedCounts.sharedAnswers &&
        blockedAnswers === observedCounts.limitResponses &&
        ambiguousOutcomes === observedCounts.ambiguousOutcomes;

      return Object.freeze({
        source,
        totalSteps: rows.length,
        askInvocations: observedCounts.askInvocations,
        absentPageRequests,
        expiredCopyRequests,
        otherInvokedRequests,
        expiredByPolicyShortening,
        succeededInvocations,
        failedInvocations,
        cacheHits,
        sharedAnswers,
        blockedAnswers,
        ambiguousOutcomes,
        reconciled,
      });
    });

  return Object.freeze({
    steps: Object.freeze(stepReports),
    sources: Object.freeze(sources),
    allReconciled: sources.every((s) => s.reconciled),
  });
}
