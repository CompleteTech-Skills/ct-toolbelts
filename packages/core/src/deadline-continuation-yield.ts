import { compareLostSourcePages } from "./parallel-deadline-lost-pages.ts";
import {
  type SearchSource,
  type SourceAnswer,
  type SkippedSource,
} from "./parallel-search.ts";
import {
  continueSourcePages,
  type SourcePageContinuationResult,
  type SourcePageProgress,
  type SourcePageState,
} from "./source-page-continuation.ts";

export type ScheduledContinuationPage<R extends { id: string }> = {
  readonly source: string;
  readonly page: number;
  readonly afterMs: number | "pending";
  readonly answer?: SourceAnswer<R>;
  readonly error?: unknown;
};

export type ContinuationYieldRun = {
  readonly deadlineMs: number;
  readonly completedSources: readonly string[];
  readonly skipped: readonly SkippedSource[];
  readonly gainedIds: readonly string[];
  readonly lostIds: readonly string[];
  readonly lateCopies: readonly {
    readonly id: string;
    readonly sources: readonly string[];
  }[];
  readonly lostPages: ReturnType<typeof compareLostSourcePages>;
};

export type DeadlineContinuationYieldComparison = {
  readonly baselineDeadlineMs: number;
  readonly runs: readonly ContinuationYieldRun[];
};

type VirtualTimer = {
  at: number;
  order: number;
  callback: () => void;
  cleared: boolean;
};

/** Compare how much additional continuation-page work settles at each deadline. */
export async function compareSearchDeadlineContinuationYield<
  R extends { id: string },
>(
  previous: SourcePageState<R>,
  pages: readonly ScheduledContinuationPage<R>[],
  deadlinesMs: readonly number[],
): Promise<DeadlineContinuationYieldComparison> {
  if (deadlinesMs.length === 0)
    throw new RangeError("At least one deadline is required.");
  for (const deadline of deadlinesMs) {
    if (
      !Number.isFinite(deadline) ||
      deadline < 1 ||
      deadline > 2_147_483_647
    ) {
      throw new RangeError(
        "Deadlines must be between 1 and 2147483647 milliseconds.",
      );
    }
  }

  const priorBySource = new Map<string, SourcePageProgress<R>>();
  for (const progress of previous.progress) {
    if (priorBySource.has(progress.source))
      throw new RangeError("Source names must be unique.");
    priorBySource.set(progress.source, progress);
  }
  const scheduledBySource = new Map<string, ScheduledContinuationPage<R>>();
  for (const page of pages) {
    const prior = priorBySource.get(page.source);
    if (
      !prior ||
      scheduledBySource.has(page.source) ||
      !prior.more ||
      page.page !== prior.page + 1
    ) {
      throw new RangeError(
        "Scheduled pages must match a unique continuing source and its next page.",
      );
    }
    if (
      page.afterMs !== "pending" &&
      (!Number.isFinite(page.afterMs) || page.afterMs < 0)
    ) {
      throw new RangeError("Reply times must be finite and non-negative.");
    }
    if (
      page.afterMs !== "pending" &&
      page.answer === undefined &&
      page.error === undefined
    ) {
      throw new TypeError("A scheduled page needs an answer or an error.");
    }
    scheduledBySource.set(page.source, page);
  }
  for (const progress of previous.progress) {
    if (
      progress.more &&
      !previous.skipped.some(({ source }) => source === progress.source) &&
      !scheduledBySource.has(progress.source)
    ) {
      throw new RangeError(
        "Every continuing source needs a scheduled next page.",
      );
    }
  }

  const deadlines = [...new Set(deadlinesMs)].sort((a, b) => a - b);
  const rawRuns: {
    deadlineMs: number;
    result: SourcePageContinuationResult<R>;
  }[] = [];
  for (const deadlineMs of deadlines) {
    rawRuns.push({
      deadlineMs,
      result: await runContinuation(previous, pages, deadlineMs),
    });
  }

  const baseline = rawRuns.at(-1)!;
  const baselineIds = distinctIds(baseline.result.progress);
  const priorIds = distinctIds(previous.progress);
  const runs = rawRuns.map(({ deadlineMs, result }) => {
    const currentIds = distinctIds(result.progress);
    const lateCopySources = new Map<string, string[]>();
    for (const progress of result.progress) {
      const prior = priorBySource.get(progress.source);
      if (!prior || progress.page === prior.page) continue;
      for (const { id } of progress.results.slice(prior.results.length)) {
        if (!priorIds.has(id)) continue;
        const sources = lateCopySources.get(id) ?? [];
        sources.push(progress.source);
        lateCopySources.set(id, sources);
      }
    }
    const lateCopies = [...lateCopySources]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, sources]) => ({ id, sources }));
    const lostPages = compareLostSourcePages(previous, result);
    return {
      deadlineMs,
      completedSources: lostPages.completedSources.map(({ source }) => source),
      skipped: result.skipped,
      gainedIds: [...currentIds].filter((id) => !priorIds.has(id)).sort(),
      lostIds: [...baselineIds].filter((id) => !currentIds.has(id)).sort(),
      lateCopies,
      lostPages,
    };
  });
  return { baselineDeadlineMs: baseline.deadlineMs, runs };
}

async function runContinuation<R extends { id: string }>(
  previous: SourcePageState<R>,
  pages: readonly ScheduledContinuationPage<R>[],
  deadlineMs: number,
): Promise<SourcePageContinuationResult<R>> {
  const queue: VirtualTimer[] = [];
  let now = 0;
  let order = 0;
  const schedule = (callback: () => void, ms: number) => {
    const timer = { at: now + ms, order: order++, callback, cleared: false };
    queue.push(timer);
    return () => {
      timer.cleared = true;
    };
  };
  const sources: SearchSource<{ page?: number }, R>[] = previous.progress.map(
    ({ source }) => ({
      source,
      search: () =>
        new Promise<SourceAnswer<R>>((resolve, reject) => {
          const page = pages.find((entry) => entry.source === source);
          if (!page || page.afterMs === "pending") return;
          schedule(
            () =>
              page.error !== undefined
                ? reject(page.error)
                : resolve(page.answer!),
            page.afterMs,
          );
        }),
    }),
  );
  let settled = false;
  let result: SourcePageContinuationResult<R> | undefined;
  const promise = continueSourcePages(sources, {}, previous, {
    timeLimitMs: deadlineMs,
    startTimer: schedule,
  }).then((value) => {
    result = value;
    settled = true;
  });
  while (!settled) {
    const timer = queue
      .filter((entry) => !entry.cleared)
      .sort((a, b) => a.at - b.at || a.order - b.order)[0];
    if (!timer) throw new Error("Replay ended before continuation settled.");
    timer.cleared = true;
    now = timer.at;
    timer.callback();
    await Promise.resolve();
    await Promise.resolve();
  }
  await promise;
  return result!;
}

function distinctIds<R extends { id: string }>(
  progress: readonly SourcePageProgress<R>[],
): Set<string> {
  return new Set(
    progress.flatMap(({ results }) => results.map(({ id }) => id)),
  );
}

function idsBySource<R extends { id: string }>(
  progress: readonly SourcePageProgress<R>[],
): Map<string, Set<string>> {
  return new Map(
    progress.map(({ source, results }) => [
      source,
      new Set(results.map(({ id }) => id)),
    ]),
  );
}
