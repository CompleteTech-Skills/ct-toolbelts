import type { SearchAllResult } from "./parallel-search.ts";
import {
  planParallelRetryAt,
  type ParallelRetryAtPlan,
} from "./parallel-retry-at-plan.ts";

type SourceState =
  | { status: "found" }
  | {
      status: "skipped";
      reason: string;
      retryAt?: number;
      planStatus: "waiting" | "elapsed" | "no-retry-time";
    };

export type ParallelRetryDeadlineShift = {
  readonly source: string;
  readonly previousRetryAt: number;
  readonly retryAt: number;
};

export type ParallelRetryUnchangedDeadline = {
  readonly source: string;
  readonly retryAt: number;
  readonly previousStatus: "waiting" | "elapsed";
  readonly status: "waiting" | "elapsed";
  readonly waitMs?: number;
  readonly overdueMs?: number;
};

export type ParallelRetryFutureDeadlineGroup = {
  readonly retryAt: number;
  readonly sources: readonly string[];
  /** Cumulative known waits whose deadlines have elapsed at this time. */
  readonly elapsedWaitCount: number;
};

export type ParallelBackoffCoverage = {
  readonly nowMs: number;
  readonly previous: ParallelRetryAtPlan;
  readonly current: ParallelRetryAtPlan;
  readonly movedEarlier: readonly ParallelRetryDeadlineShift[];
  readonly movedLater: readonly ParallelRetryDeadlineShift[];
  readonly unchanged: readonly ParallelRetryUnchangedDeadline[];
  readonly succeeded: readonly string[];
  readonly newlySkipped: readonly {
    source: string;
    reason: string;
    retryAt?: number;
  }[];
  readonly lostRetryTime: readonly {
    source: string;
    previousRetryAt: number;
    reason: string;
  }[];
  readonly omitted: readonly {
    source: string;
    previousStatus: "found" | "skipped";
    previousRetryAt?: number;
  }[];
  readonly futureDeadlines: readonly ParallelRetryFutureDeadlineGroup[];
};

function collectStates(
  result: SearchAllResult<unknown>,
  plan: ParallelRetryAtPlan,
): Map<string, SourceState> {
  const states = new Map<string, SourceState>();
  const add = (source: string, state: SourceState) => {
    if (states.has(source)) {
      throw new RangeError(`source names must be unique: ${source}`);
    }
    states.set(source, state);
  };

  for (const item of result.found) add(item.source, { status: "found" });
  const planStatus = new Map<string, "waiting" | "elapsed" | "no-retry-time">();
  for (const item of plan.waiting) planStatus.set(item.source, "waiting");
  for (const item of plan.elapsed) planStatus.set(item.source, "elapsed");
  for (const item of plan.noRetryTime)
    planStatus.set(item.source, "no-retry-time");
  for (const item of result.skipped) {
    add(item.source, {
      status: "skipped",
      reason: item.reason,
      ...(item.retryAt === undefined ? {} : { retryAt: item.retryAt }),
      planStatus: planStatus.get(item.source)!,
    });
  }
  return states;
}

function bySource<T extends { source: string }>(left: T, right: T): number {
  return left.source < right.source ? -1 : left.source > right.source ? 1 : 0;
}

/** Compare two completed search results at one supplied time without scheduling retries. */
export function compareParallelRetryAt<R>(
  previousResult: SearchAllResult<R>,
  currentResult: SearchAllResult<R>,
  nowMs: number,
): ParallelBackoffCoverage {
  const previous = planParallelRetryAt(previousResult, nowMs);
  const current = planParallelRetryAt(currentResult, nowMs);
  const before = collectStates(previousResult, previous);
  const after = collectStates(currentResult, current);
  const movedEarlier: ParallelRetryDeadlineShift[] = [];
  const movedLater: ParallelRetryDeadlineShift[] = [];
  const unchanged: ParallelRetryUnchangedDeadline[] = [];
  const succeeded: string[] = [];
  const newlySkipped: { source: string; reason: string; retryAt?: number }[] =
    [];
  const lostRetryTime: {
    source: string;
    previousRetryAt: number;
    reason: string;
  }[] = [];
  const omitted: {
    source: string;
    previousStatus: "found" | "skipped";
    previousRetryAt?: number;
  }[] = [];

  for (const [source, prior] of before) {
    const next = after.get(source);
    if (!next) {
      omitted.push({
        source,
        previousStatus: prior.status,
        ...(prior.status === "skipped" && prior.retryAt !== undefined
          ? { previousRetryAt: prior.retryAt }
          : {}),
      });
      continue;
    }
    if (prior.status === "skipped" && next.status === "found") {
      succeeded.push(source);
      continue;
    }
    if (next.status !== "skipped") continue;
    if (prior.status === "found") {
      newlySkipped.push({
        source,
        reason: next.reason,
        ...(next.retryAt === undefined ? {} : { retryAt: next.retryAt }),
      });
      continue;
    }
    if (prior.retryAt !== undefined && next.retryAt === undefined) {
      lostRetryTime.push({
        source,
        previousRetryAt: prior.retryAt,
        reason: next.reason,
      });
    } else if (prior.retryAt !== undefined && next.retryAt !== undefined) {
      if (next.retryAt < prior.retryAt) {
        movedEarlier.push({
          source,
          previousRetryAt: prior.retryAt,
          retryAt: next.retryAt,
        });
      } else if (next.retryAt > prior.retryAt) {
        movedLater.push({
          source,
          previousRetryAt: prior.retryAt,
          retryAt: next.retryAt,
        });
      } else {
        const status = next.planStatus;
        unchanged.push({
          source,
          retryAt: next.retryAt,
          previousStatus: prior.planStatus as "waiting" | "elapsed",
          status: status as "waiting" | "elapsed",
          ...(status === "waiting"
            ? { waitMs: next.retryAt - nowMs }
            : { overdueMs: nowMs - next.retryAt }),
        });
      }
    }
  }

  for (const [source, next] of after) {
    if (!before.has(source) && next.status === "skipped") {
      newlySkipped.push({
        source,
        reason: next.reason,
        ...(next.retryAt === undefined ? {} : { retryAt: next.retryAt }),
      });
    }
  }

  const grouped = new Map<number, string[]>();
  for (const item of current.waiting) {
    const sources = grouped.get(item.retryAt) ?? [];
    sources.push(item.source);
    grouped.set(item.retryAt, sources);
  }
  let elapsedWaitCount = current.elapsed.length;
  const futureDeadlines = [...grouped]
    .sort(([a], [b]) => a - b)
    .map(([retryAt, sources]) => {
      sources.sort();
      elapsedWaitCount += sources.length;
      return { retryAt, sources, elapsedWaitCount };
    });

  movedEarlier.sort(bySource);
  movedLater.sort(bySource);
  unchanged.sort(bySource);
  succeeded.sort();
  newlySkipped.sort(bySource);
  lostRetryTime.sort(bySource);
  omitted.sort(bySource);
  return Object.freeze({
    nowMs,
    previous,
    current,
    movedEarlier: Object.freeze(movedEarlier),
    movedLater: Object.freeze(movedLater),
    unchanged: Object.freeze(unchanged),
    succeeded: Object.freeze(succeeded),
    newlySkipped: Object.freeze(newlySkipped),
    lostRetryTime: Object.freeze(lostRetryTime),
    omitted: Object.freeze(omitted),
    futureDeadlines: Object.freeze(
      futureDeadlines.map((group) =>
        Object.freeze({ ...group, sources: Object.freeze(group.sources) }),
      ),
    ),
  });
}
