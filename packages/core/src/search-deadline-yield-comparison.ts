import {
  searchAllSources,
  type SearchAllResult,
  type SearchSource,
  type SkippedSource,
  type SourceAnswer,
} from "./parallel-search.ts";

export type ScheduledSearchReply<R extends { id: string }> = {
  readonly source: string;
  readonly afterMs: number | "pending";
  readonly answer?: SourceAnswer<R>;
  readonly error?: unknown;
};

export type DeadlineYieldRun = {
  readonly deadlineMs: number;
  readonly completedSources: readonly string[];
  readonly skipped: readonly SkippedSource[];
  readonly gainedIds: readonly string[];
  readonly lostIds: readonly string[];
  readonly lateCopies: readonly {
    readonly id: string;
    readonly sources: readonly string[];
  }[];
};

export type SearchDeadlineYieldComparison = {
  readonly baselineDeadlineMs: number;
  readonly runs: readonly DeadlineYieldRun[];
};

type VirtualTimer = {
  readonly at: number;
  readonly order: number;
  readonly callback: () => void;
  cleared: boolean;
};

/** Replays one scheduled query at several deadlines without wall-clock waits. */
export async function compareSearchDeadlineYield<R extends { id: string }>(
  replies: readonly ScheduledSearchReply<R>[],
  deadlinesMs: readonly number[],
): Promise<SearchDeadlineYieldComparison> {
  if (deadlinesMs.length === 0) {
    throw new RangeError("At least one deadline is required.");
  }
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
  const names = new Set<string>();
  for (const reply of replies) {
    if (!reply.source || names.has(reply.source)) {
      throw new RangeError("Source names must be unique and non-empty.");
    }
    names.add(reply.source);
    if (
      reply.afterMs !== "pending" &&
      (!Number.isFinite(reply.afterMs) || reply.afterMs < 0)
    ) {
      throw new RangeError("Reply times must be finite and non-negative.");
    }
    if (
      reply.afterMs !== "pending" &&
      reply.answer === undefined &&
      reply.error === undefined
    ) {
      throw new TypeError("A scheduled reply needs an answer or an error.");
    }
  }

  const orderedDeadlines = [...new Set(deadlinesMs)].sort((a, b) => a - b);
  const rawRuns: { deadlineMs: number; result: SearchAllResult<R> }[] = [];
  for (const deadlineMs of orderedDeadlines) {
    const queue: VirtualTimer[] = [];
    let now = 0;
    let nextOrder = 0;
    const schedule = (callback: () => void, ms: number) => {
      const timer: VirtualTimer = {
        at: now + ms,
        order: nextOrder++,
        callback,
        cleared: false,
      };
      queue.push(timer);
      return () => {
        timer.cleared = true;
      };
    };
    const sources: SearchSource<undefined, R>[] = replies.map((reply) => ({
      source: reply.source,
      search: () =>
        new Promise<SourceAnswer<R>>((resolve, reject) => {
          if (reply.afterMs === "pending") return;
          schedule(() => {
            if (reply.error !== undefined) reject(reply.error);
            else resolve(reply.answer!);
          }, reply.afterMs);
        }),
    }));

    let settled = false;
    let result: SearchAllResult<R> | undefined;
    const resultPromise = searchAllSources(sources, undefined, {
      timeLimitMs: deadlineMs,
      startTimer: schedule,
    }).then((value) => {
      settled = true;
      result = value;
    });
    while (!settled) {
      const timer = queue
        .filter((entry) => !entry.cleared)
        .sort((a, b) => a.at - b.at || a.order - b.order)[0];
      if (!timer)
        throw new Error("Replay ended before searchAllSources settled.");
      timer.cleared = true;
      now = timer.at;
      timer.callback();
      await Promise.resolve();
      await Promise.resolve();
    }
    await resultPromise;
    rawRuns.push({ deadlineMs, result: result! });
  }

  const baseline = rawRuns.at(-1)!;
  const baselineIds = distinctIds(baseline.result);
  const runs = rawRuns.map(({ deadlineMs, result }) => {
    const currentIds = distinctIds(result);
    const baselineSourceIds = idsBySource(baseline.result);
    const currentSourceIds = idsBySource(result);
    const lateCopies: { id: string; sources: string[] }[] = [];
    for (const id of baselineIds) {
      const lateSources = [...baselineSourceIds]
        .filter(([source, ids]) => ids.has(id) && !currentSourceIds.has(source))
        .map(([source]) => source);
      if (lateSources.length > 0 && currentIds.has(id))
        lateCopies.push({ id, sources: lateSources });
    }
    return {
      deadlineMs,
      completedSources: result.found.map(({ source }) => source),
      skipped: result.skipped,
      gainedIds: [...currentIds].filter((id) => !baselineIds.has(id)).sort(),
      lostIds: [...baselineIds].filter((id) => !currentIds.has(id)).sort(),
      lateCopies,
    };
  });
  return { baselineDeadlineMs: baseline.deadlineMs, runs };
}

function distinctIds<R extends { id: string }>(
  result: SearchAllResult<R>,
): Set<string> {
  return new Set(
    result.found.flatMap(({ results }) => results.map(({ id }) => id)),
  );
}

function idsBySource<R extends { id: string }>(
  result: SearchAllResult<R>,
): Map<string, Set<string>> {
  return new Map(
    result.found.map(({ source, results }) => [
      source,
      new Set(results.map(({ id }) => id)),
    ]),
  );
}
