import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { plainTextSearch, type SearchAnswer } from "./index-comparison.ts";

export type ChoiceSample = {
  readonly id: string;
  readonly expectedIntent: string;
  readonly query: { readonly text: string } | null;
  readonly acceptableResultIds: readonly string[];
  readonly fittingBeltIds: readonly string[];
  readonly singleAlternativeIds: readonly string[];
};

export type ChoiceJob = {
  readonly id: string;
  readonly query: string;
  readonly acceptableResultIds: readonly string[];
  readonly fittingBeltIds: readonly string[];
  readonly singleAlternativeIds: readonly string[];
  readonly group: "belt-and-alternatives" | "partial-only" | "other";
};

export type ChoiceSearch = (query: string) => Promise<SearchAnswer>;
export type ChoiceState =
  "both" | "belt-only" | "alternatives-only" | "neither";

export type ChoiceJobResult = {
  readonly id: string;
  readonly group: ChoiceJob["group"];
  readonly index: {
    readonly hit: boolean;
    readonly tokens: number;
    readonly state: ChoiceState | null;
    readonly lostAlternatives: readonly string[];
  };
  readonly plain: {
    readonly hit: boolean;
    readonly tokens: number;
    readonly state: ChoiceState | null;
    readonly lostAlternatives: readonly string[];
  };
  readonly indexOnlyLostAlternatives: readonly string[];
  readonly plainOnlyLostAlternatives: readonly string[];
};

export type ChoiceCoverage = {
  readonly jobs: readonly ChoiceJobResult[];
  readonly totals: {
    readonly jobs: number;
    readonly indexHits: number;
    readonly plainHits: number;
    readonly indexTokens: number;
    readonly plainTokens: number;
    readonly multiNeedJobs: number;
    readonly partialOnlyJobs: number;
    readonly outcomes: Readonly<Record<ChoiceState, number>>;
  };
};

const MAX_RESULTS = 5;

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function selectChoiceJobs(samples: readonly ChoiceSample[]): {
  jobs: ChoiceJob[];
  excludedNoSearch: string[];
} {
  const seen = new Set<string>();
  const jobs: ChoiceJob[] = [];
  const excludedNoSearch: string[] = [];
  for (const sample of samples) {
    if (typeof sample.id !== "string" || sample.id.trim() === "")
      throw new Error("job id must not be blank");
    if (seen.has(sample.id)) throw new Error(`repeated job id: ${sample.id}`);
    seen.add(sample.id);
    if (sample.expectedIntent === "no-search") {
      excludedNoSearch.push(sample.id);
      continue;
    }
    if (
      !sample.query ||
      typeof sample.query.text !== "string" ||
      sample.query.text.trim() === ""
    )
      throw new Error(`blank query for job: ${sample.id}`);
    if (
      !Array.isArray(sample.acceptableResultIds) ||
      sample.acceptableResultIds.length === 0
    )
      throw new Error(`empty acceptableResultIds for job: ${sample.id}`);
    const fittingBeltIds = sortedUnique(sample.fittingBeltIds ?? []);
    const singleAlternativeIds = sortedUnique(
      sample.singleAlternativeIds ?? [],
    );
    const group =
      fittingBeltIds.length > 0 && singleAlternativeIds.length > 0
        ? "belt-and-alternatives"
        : sample.expectedIntent === "search-belt" &&
            fittingBeltIds.length === 0 &&
            singleAlternativeIds.length > 0
          ? "partial-only"
          : "other";
    jobs.push({
      id: sample.id,
      query: sample.query.text,
      acceptableResultIds: sortedUnique(sample.acceptableResultIds),
      fittingBeltIds,
      singleAlternativeIds,
      group,
    });
  }
  return { jobs, excludedNoSearch };
}

function classify(ids: readonly string[], job: ChoiceJob): ChoiceState | null {
  if (job.group !== "belt-and-alternatives") return null;
  const found = new Set(ids);
  const belt = job.fittingBeltIds.some((id) => found.has(id));
  const alternatives = job.singleAlternativeIds.some((id) => found.has(id));
  if (belt && alternatives) return "both";
  if (belt) return "belt-only";
  if (alternatives) return "alternatives-only";
  return "neither";
}

export async function compareChoiceCoverage(
  jobs: readonly ChoiceJob[],
  index: ChoiceSearch,
  plain: ChoiceSearch,
): Promise<ChoiceCoverage> {
  const seen = new Set<string>();
  const results: ChoiceJobResult[] = [];
  const outcomes: Record<ChoiceState, number> = {
    both: 0,
    "belt-only": 0,
    "alternatives-only": 0,
    neither: 0,
  };
  let indexHits = 0,
    plainHits = 0,
    indexTokens = 0,
    plainTokens = 0,
    partialOnlyJobs = 0;
  for (const job of jobs) {
    if (seen.has(job.id)) throw new Error(`repeated job id: ${job.id}`);
    seen.add(job.id);
    const [indexAnswer, plainAnswer] = await Promise.all([
      index(job.query),
      plain(job.query),
    ]);
    const indexIds = sortedUnique(indexAnswer.ids.slice(0, MAX_RESULTS));
    const plainIds = sortedUnique(plainAnswer.ids.slice(0, MAX_RESULTS));
    const acceptable = new Set(job.acceptableResultIds);
    const indexHit = indexIds.some((id) => acceptable.has(id));
    const plainHit = plainIds.some((id) => acceptable.has(id));
    const indexState = classify(indexIds, job);
    const plainState = classify(plainIds, job);
    const indexLost = job.singleAlternativeIds.filter(
      (id) => !indexIds.includes(id),
    );
    const plainLost = job.singleAlternativeIds.filter(
      (id) => !plainIds.includes(id),
    );
    const indexSize = estimateItemSize(indexAnswer.text);
    const plainSize = estimateItemSize(plainAnswer.text);
    if (indexHit) indexHits++;
    if (plainHit) plainHits++;
    indexTokens += indexSize;
    plainTokens += plainSize;
    if (job.group === "partial-only") partialOnlyJobs++;
    if (indexState !== null) outcomes[indexState]++;
    results.push({
      id: job.id,
      group: job.group,
      index: {
        hit: indexHit,
        tokens: indexSize,
        state: indexState,
        lostAlternatives: indexLost,
      },
      plain: {
        hit: plainHit,
        tokens: plainSize,
        state: plainState,
        lostAlternatives: plainLost,
      },
      indexOnlyLostAlternatives: indexLost.filter(
        (id) => !plainLost.includes(id),
      ),
      plainOnlyLostAlternatives: plainLost.filter(
        (id) => !indexLost.includes(id),
      ),
    });
  }
  return {
    jobs: results,
    totals: {
      jobs: results.length,
      indexHits,
      plainHits,
      indexTokens,
      plainTokens,
      multiNeedJobs: jobs.filter((job) => job.group === "belt-and-alternatives")
        .length,
      partialOnlyJobs,
      outcomes,
    },
  };
}

export function runChoiceCoverage(
  samples: readonly ChoiceSample[],
  entries: readonly IndexEntry[],
): Promise<ChoiceCoverage> {
  const { jobs } = selectChoiceJobs(samples);
  const indexSearch: ChoiceSearch = async (query) => {
    const session = startLocalQuery(
      { all: () => entries.map((entry) => structuredClone(entry)) },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  return compareChoiceCoverage(jobs, indexSearch, plainTextSearch(entries));
}
