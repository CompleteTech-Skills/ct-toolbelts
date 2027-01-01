import type { SkippedSource } from "./parallel-search.ts";
import {
  compareSearchDeadlineYield,
  type ScheduledSearchReply,
} from "./search-deadline-yield-comparison.ts";

export type ResultRedundancyEntry = {
  readonly id: string;
  readonly shorterSources: readonly string[];
  readonly longerSources: readonly string[];
  readonly firstDeadlineWithAnyCopyMs: number | null;
  readonly missingSources: readonly SkippedSource[];
  readonly lostAtShorter: boolean;
  readonly lostRedundancy: boolean;
};

export type DeadlineRedundancyComparison = {
  readonly shorterDeadlineMs: number;
  readonly longerDeadlineMs: number;
  readonly sameDistinctIds: boolean;
  readonly lostIds: readonly string[];
  readonly gainedIds: readonly string[];
  readonly completedSourcesAtShorter: readonly string[];
  readonly completedSourcesAtLonger: readonly string[];
  readonly emptySourcesAtShorter: readonly string[];
  readonly emptySourcesAtLonger: readonly string[];
  readonly skippedAtShorter: readonly SkippedSource[];
  readonly skippedAtLonger: readonly SkippedSource[];
  readonly lostRedundancyIds: readonly string[];
  readonly results: readonly ResultRedundancyEntry[];
};

export type SearchDeadlineRedundancyReport = {
  readonly baselineDeadlineMs: number;
  readonly comparisons: readonly DeadlineRedundancyComparison[];
};

/** Explains when a shorter deadline keeps distinct result IDs but loses independent sources. */
export async function compareDeadlineResultRedundancy<R extends { id: string }>(
  replies: readonly ScheduledSearchReply<R>[],
  deadlinesMs: readonly number[],
): Promise<SearchDeadlineRedundancyReport> {
  const yieldComparison = await compareSearchDeadlineYield(
    replies,
    deadlinesMs,
  );
  const replyBySource = new Map(replies.map((reply) => [reply.source, reply]));

  const runsWithSources = yieldComparison.runs.map((run) => ({
    run,
    ...idsFromCompletedSources(run.completedSources, replyBySource),
  }));

  const firstDeadlineById = new Map<string, number>();
  for (const { run, sourcesById } of runsWithSources) {
    for (const id of sourcesById.keys()) {
      if (!firstDeadlineById.has(id)) {
        firstDeadlineById.set(id, run.deadlineMs);
      }
    }
  }

  const baseline = runsWithSources.at(-1)!;
  const comparisons: DeadlineRedundancyComparison[] = runsWithSources
    .slice(0, -1)
    .map((shorter) => {
      const shorterSkippedBySource = new Map(
        shorter.run.skipped.map((entry) => [entry.source, entry]),
      );
      const allIds = [
        ...new Set([
          ...shorter.sourcesById.keys(),
          ...baseline.sourcesById.keys(),
        ]),
      ].sort();
      const results: ResultRedundancyEntry[] = allIds.map((id) => {
        const shorterSources = shorter.sourcesById.get(id) ?? [];
        const longerSources = baseline.sourcesById.get(id) ?? [];
        const shorterSourceSet = new Set(shorterSources);
        const missingSources = longerSources
          .filter((source) => !shorterSourceSet.has(source))
          .flatMap((source) => {
            const skipped = shorterSkippedBySource.get(source);
            return skipped ? [skipped] : [];
          });
        const lostAtShorter =
          shorterSources.length === 0 && longerSources.length > 0;
        const lostRedundancy =
          shorterSources.length > 0 && missingSources.length > 0;
        return {
          id,
          shorterSources,
          longerSources,
          firstDeadlineWithAnyCopyMs: firstDeadlineById.get(id) ?? null,
          missingSources,
          lostAtShorter,
          lostRedundancy,
        };
      });
      return {
        shorterDeadlineMs: shorter.run.deadlineMs,
        longerDeadlineMs: baseline.run.deadlineMs,
        sameDistinctIds:
          shorter.run.gainedIds.length === 0 &&
          shorter.run.lostIds.length === 0,
        lostIds: shorter.run.lostIds,
        gainedIds: shorter.run.gainedIds,
        completedSourcesAtShorter: shorter.run.completedSources,
        completedSourcesAtLonger: baseline.run.completedSources,
        emptySourcesAtShorter: shorter.emptySources,
        emptySourcesAtLonger: baseline.emptySources,
        skippedAtShorter: shorter.run.skipped,
        skippedAtLonger: baseline.run.skipped,
        lostRedundancyIds: results
          .filter(({ lostRedundancy }) => lostRedundancy)
          .map(({ id }) => id),
        results,
      };
    });

  return {
    baselineDeadlineMs: yieldComparison.baselineDeadlineMs,
    comparisons,
  };
}

function idsFromCompletedSources<R extends { id: string }>(
  completedSources: readonly string[],
  replyBySource: ReadonlyMap<string, ScheduledSearchReply<R>>,
): {
  readonly sourcesById: Map<string, string[]>;
  readonly emptySources: string[];
} {
  const sourcesById = new Map<string, string[]>();
  const emptySources: string[] = [];
  for (const source of completedSources) {
    const answer = replyBySource.get(source)?.answer;
    if (!answer?.ok) continue;
    const uniqueIds = new Set(answer.results.map(({ id }) => id));
    if (uniqueIds.size === 0) {
      emptySources.push(source);
      continue;
    }
    for (const id of uniqueIds) {
      const list = sourcesById.get(id);
      if (list) list.push(source);
      else sourcesById.set(id, [source]);
    }
  }
  return { sourcesById, emptySources };
}
