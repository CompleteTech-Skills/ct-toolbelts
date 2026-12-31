import { estimateItemSize } from "./item-size.ts";
import type { IndexFilters } from "./index-search.ts";

export type FilterPenaltyJob = {
  id: string;
  query: string;
  rightIds: readonly string[];
  filter?: IndexFilters;
};

export type FilterPenaltyAnswer = {
  /** Ranked result ids. Filtered searches may include results beyond fifth. */
  ids: readonly string[];
  /** Text actually returned to the caller as its short list. */
  text: string;
};

export type FilterPenaltySearch = (
  job: FilterPenaltyJob,
) => Promise<FilterPenaltyAnswer>;

export type FilterPenaltyOutcome =
  | "no-filter"
  | "complete-loss"
  | "below-fifth"
  | "recovery"
  | "replacement"
  | "unchanged";

export type FilterPenaltyJobResult = {
  id: string;
  outcome: FilterPenaltyOutcome;
  filter?: IndexFilters;
  baseline: { hit: boolean; acceptableIds: string[]; tokens: number };
  unfiltered: { hit: boolean; acceptableIds: string[]; tokens: number };
  filtered: {
    hit: boolean;
    acceptableIds: string[];
    correctRank?: number;
    tokens: number;
  };
};

export type FilterPenaltyComparison = {
  jobs: FilterPenaltyJobResult[];
  affectedJobIds: string[];
  totals: Record<FilterPenaltyOutcome, number> & {
    jobs: number;
    baselineTokens: number;
    unfilteredTokens: number;
    filteredTokens: number;
  };
};

const TOP_FIVE = 5;

function validateJobs(jobs: readonly FilterPenaltyJob[]): void {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new TypeError("jobs must be a non-empty array");
  }
  const ids = new Set<string>();
  for (const job of jobs) {
    if (job === null || typeof job !== "object") {
      throw new TypeError("each job must be an object");
    }
    if (typeof job.id !== "string" || job.id.trim().length === 0) {
      throw new TypeError("job id must not be blank");
    }
    if (ids.has(job.id)) throw new Error(`repeated job id: ${job.id}`);
    ids.add(job.id);
    if (typeof job.query !== "string" || job.query.trim().length === 0) {
      throw new Error(`blank query for job: ${job.id}`);
    }
    if (
      !Array.isArray(job.rightIds) ||
      job.rightIds.length === 0 ||
      job.rightIds.some(
        (id: unknown) => typeof id !== "string" || id.length === 0,
      )
    ) {
      throw new Error(`empty or invalid rightIds for job: ${job.id}`);
    }
    if (
      job.filter !== undefined &&
      (job.filter === null ||
        typeof job.filter !== "object" ||
        Array.isArray(job.filter))
    ) {
      throw new Error(`invalid filter for job: ${job.id}`);
    }
  }
}

function acceptableIds(
  ids: readonly string[],
  rightIds: ReadonlySet<string>,
): string[] {
  return ids.slice(0, TOP_FIVE).filter((id) => rightIds.has(id));
}

function firstAcceptableId(
  ids: readonly string[],
  rightIds: ReadonlySet<string>,
): string | undefined {
  return ids.slice(0, TOP_FIVE).find((id) => rightIds.has(id));
}

function classify(
  job: FilterPenaltyJob,
  baselineIds: readonly string[],
  unfilteredIds: readonly string[],
  filteredIds: readonly string[],
  rightIds: ReadonlySet<string>,
): { outcome: FilterPenaltyOutcome; correctRank?: number } {
  if (job.filter === undefined) return { outcome: "no-filter" };
  const baselineHit = firstAcceptableId(baselineIds, rightIds) !== undefined;
  const unfilteredHit =
    firstAcceptableId(unfilteredIds, rightIds) !== undefined;
  const filteredRank = filteredIds.findIndex((id) => rightIds.has(id));
  const filteredHit = filteredRank >= 0 && filteredRank < TOP_FIVE;

  if (unfilteredHit && !filteredHit) {
    return filteredRank >= TOP_FIVE
      ? { outcome: "below-fifth", correctRank: filteredRank + 1 }
      : { outcome: "complete-loss" };
  }
  if (!unfilteredHit && filteredHit) return { outcome: "recovery" };
  if (
    filteredHit &&
    firstAcceptableId(unfilteredIds, rightIds) !==
      firstAcceptableId(filteredIds, rightIds)
  ) {
    return { outcome: "replacement" };
  }
  if (!baselineHit && filteredHit) return { outcome: "recovery" };
  return { outcome: "unchanged" };
}

/** Compare the plain-text baseline with unfiltered and supplied-filter searches. */
export async function compareFilterPenalty(
  jobs: readonly FilterPenaltyJob[],
  baselineSearch: FilterPenaltySearch,
  unfilteredSearch: FilterPenaltySearch,
  filteredSearch: FilterPenaltySearch,
): Promise<FilterPenaltyComparison> {
  validateJobs(jobs);
  for (const [name, search] of [
    ["baselineSearch", baselineSearch],
    ["unfilteredSearch", unfilteredSearch],
    ["filteredSearch", filteredSearch],
  ] as const) {
    if (typeof search !== "function")
      throw new TypeError(`${name} must be a function`);
  }

  const totals: FilterPenaltyComparison["totals"] = {
    jobs: 0,
    baselineTokens: 0,
    unfilteredTokens: 0,
    filteredTokens: 0,
    "no-filter": 0,
    "complete-loss": 0,
    "below-fifth": 0,
    recovery: 0,
    replacement: 0,
    unchanged: 0,
  };
  const results: FilterPenaltyJobResult[] = [];

  for (const job of jobs) {
    const baseline = await baselineSearch(job);
    const unfiltered = await unfilteredSearch(job);
    const filtered =
      job.filter === undefined ? undefined : await filteredSearch(job);
    const rightIds = new Set(job.rightIds);
    const baselineAcceptable = acceptableIds(baseline.ids, rightIds);
    const unfilteredAcceptable = acceptableIds(unfiltered.ids, rightIds);
    const filteredAcceptable =
      filtered === undefined ? [] : acceptableIds(filtered.ids, rightIds);
    const { outcome, correctRank } = classify(
      job,
      baseline.ids,
      unfiltered.ids,
      filtered?.ids ?? [],
      rightIds,
    );
    const baselineTokens = estimateItemSize(baseline.text);
    const unfilteredTokens = estimateItemSize(unfiltered.text);
    const filteredTokens =
      filtered === undefined ? 0 : estimateItemSize(filtered.text);

    totals.jobs += 1;
    totals.baselineTokens += baselineTokens;
    totals.unfilteredTokens += unfilteredTokens;
    totals.filteredTokens += filteredTokens;
    totals[outcome] += 1;
    results.push({
      id: job.id,
      outcome,
      ...(job.filter === undefined ? {} : { filter: { ...job.filter } }),
      baseline: {
        hit: baselineAcceptable.length > 0,
        acceptableIds: baselineAcceptable,
        tokens: baselineTokens,
      },
      unfiltered: {
        hit: unfilteredAcceptable.length > 0,
        acceptableIds: unfilteredAcceptable,
        tokens: unfilteredTokens,
      },
      filtered: {
        hit: filteredAcceptable.length > 0,
        acceptableIds: filteredAcceptable,
        ...(correctRank === undefined ? {} : { correctRank }),
        tokens: filteredTokens,
      },
    });
  }

  return {
    jobs: results,
    affectedJobIds: results
      .filter(
        (job) =>
          job.outcome === "complete-loss" || job.outcome === "below-fifth",
      )
      .map((job) => job.id),
    totals,
  };
}
