import { createRequire } from "node:module";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  plainTextSearch,
  type Comparison,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

type SearchSample = {
  id: string;
  expectedIntent: string;
  query: { text: string } | null;
  acceptableResultIds: string[];
  wording: string;
};

const fixture = createRequire(import.meta.url)(
  "../test/fixtures/search-choice-samples.mjs",
) as {
  SEARCH_CHOICE_SAMPLES: SearchSample[];
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};

export type CorpusCoverage = "all" | "some" | "none";
export type ComparisonOutcome =
  "both-hit" | "index-only" | "plain-only" | "both-miss";

export type MissingEntriesJob = Comparison["jobs"][number] & {
  coverage: CorpusCoverage;
  acceptableIds: string[];
  availableAcceptableIds: string[];
  outcome: ComparisonOutcome;
};

export type MissingEntriesGroup = {
  jobs: number;
  indexHits: number;
  plainHits: number;
  indexTokens: number;
  plainTokens: number;
  outcomes: Record<ComparisonOutcome, number>;
};

export type MissingEntriesReport = {
  jobs: MissingEntriesJob[];
  groups: Record<CorpusCoverage, MissingEntriesGroup>;
  totals: Comparison["totals"];
  comparison: Comparison;
  tokenEstimateMethod: string;
};

const MAX_RESULTS = 5;
const TOKEN_ESTIMATE_METHOD =
  "Estimated with estimateItemSize (Unicode code points divided by four, rounded up); these are not tokenizer measurements.";

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function fixtureJobs(): SampleJob[] {
  return fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search" && sample.query !== null,
  )
    .map((sample) => ({
      id: sample.id,
      query: sample.query!.text,
      rightIds: [...sample.acceptableResultIds],
      wording: (sample.wording === "literal"
        ? "same"
        : "different") as SampleJob["wording"],
    }))
    .sort((a, b) => compareIds(a.id, b.id));
}

function indexSearch(entries: readonly IndexEntry[]): SearchUnderTest {
  return async (query: string): Promise<SearchAnswer> => {
    const session = startLocalQuery(
      { all: () => [...entries] },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function outcomeFor(indexHit: boolean, plainHit: boolean): ComparisonOutcome {
  if (indexHit && plainHit) return "both-hit";
  if (indexHit) return "index-only";
  if (plainHit) return "plain-only";
  return "both-miss";
}

function emptyGroup(): MissingEntriesGroup {
  return {
    jobs: 0,
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
    outcomes: {
      "both-hit": 0,
      "index-only": 0,
      "plain-only": 0,
      "both-miss": 0,
    },
  };
}

export async function compareMissingEntries(
  jobs: readonly SampleJob[],
  entries: readonly IndexEntry[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<MissingEntriesReport> {
  const corpusIds = new Set(entries.map((entry) => entry.id));
  const sortedJobs = [...jobs].sort((a, b) => compareIds(a.id, b.id));
  const comparison = await compareSearches(sortedJobs, index, plain);
  const groups: Record<CorpusCoverage, MissingEntriesGroup> = {
    all: emptyGroup(),
    some: emptyGroup(),
    none: emptyGroup(),
  };

  const rows = comparison.jobs.map((job, position): MissingEntriesJob => {
    const sourceJob = sortedJobs[position]!;
    const acceptableIds = [...new Set(sourceJob.rightIds)].sort(compareIds);
    const availableAcceptableIds = acceptableIds.filter((id) =>
      corpusIds.has(id),
    );
    const coverage: CorpusCoverage =
      availableAcceptableIds.length === 0
        ? "none"
        : availableAcceptableIds.length === acceptableIds.length
          ? "all"
          : "some";
    const outcome = outcomeFor(job.index.hit, job.plain.hit);
    const group = groups[coverage];
    group.jobs += 1;
    if (job.index.hit) group.indexHits += 1;
    if (job.plain.hit) group.plainHits += 1;
    group.indexTokens += job.index.tokens;
    group.plainTokens += job.plain.tokens;
    group.outcomes[outcome] += 1;
    return { ...job, coverage, acceptableIds, availableAcceptableIds, outcome };
  });

  const totals = {
    jobs: 0,
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
  };
  for (const group of Object.values(groups)) {
    totals.jobs += group.jobs;
    totals.indexHits += group.indexHits;
    totals.plainHits += group.plainHits;
    totals.indexTokens += group.indexTokens;
    totals.plainTokens += group.plainTokens;
  }
  if (JSON.stringify(totals) !== JSON.stringify(comparison.totals)) {
    throw new Error(
      "coverage groups do not reconcile with baseline comparison",
    );
  }

  return {
    jobs: rows,
    groups,
    totals: comparison.totals,
    comparison,
    tokenEstimateMethod: TOKEN_ESTIMATE_METHOD,
  };
}

export async function buildMissingEntriesReport(): Promise<MissingEntriesReport> {
  const entries = structuredClone(fixture.SYNTHETIC_INDEX_ENTRIES).sort(
    (a, b) => compareIds(a.id, b.id),
  );
  const jobs = fixtureJobs();
  return compareMissingEntries(
    jobs,
    entries,
    indexSearch(entries),
    plainTextSearch(entries),
  );
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n|\r/g, " ");
}

export function missingEntriesMarkdown(report: MissingEntriesReport): string {
  const lines = [
    "# Search comparison: missing corpus entries",
    "",
    "HOLD pending #186, #83. Deterministic offline comparison using synthetic sample jobs and corpus entries. Ranking and sample judgements are unchanged; each job remains in the baseline denominator, including jobs with no acceptable entry in the corpus.",
    "",
    report.tokenEstimateMethod,
    "",
    "| Job | Wording | Corpus coverage | Available acceptable IDs | Index hit | Plain hit | Outcome | Index estimated tokens | Plain estimated tokens | Worse |",
    "| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- |",
  ];
  for (const job of report.jobs) {
    lines.push(
      `| ${cell(job.id)} | ${job.wording} | ${job.coverage} | ${job.availableAcceptableIds.length > 0 ? job.availableAcceptableIds.map(cell).join(", ") : "—"} | ${job.index.hit ? "yes" : "no"} | ${job.plain.hit ? "yes" : "no"} | ${job.outcome} | ${job.index.tokens} | ${job.plain.tokens} | ${job.worse ? "yes" : "no"} |`,
    );
  }
  lines.push(
    "",
    "## Coverage cross-tabulation",
    "",
    "| Coverage | Jobs | Both hit | Index only | Plain only | Both miss | Index hits | Plain hits | Index estimated tokens | Plain estimated tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const coverage of ["all", "some", "none"] as const) {
    const group = report.groups[coverage];
    lines.push(
      `| ${coverage} | ${group.jobs} | ${group.outcomes["both-hit"]} | ${group.outcomes["index-only"]} | ${group.outcomes["plain-only"]} | ${group.outcomes["both-miss"]} | ${group.indexHits} | ${group.plainHits} | ${group.indexTokens} | ${group.plainTokens} |`,
    );
  }
  lines.push(
    "",
    "## Baseline reconciliation",
    "",
    "| Jobs | Index hits | Plain hits | Index estimated tokens | Plain estimated tokens |",
    "| ---: | ---: | ---: | ---: | ---: |",
    `| ${report.totals.jobs} | ${report.totals.indexHits} | ${report.totals.plainHits} | ${report.totals.indexTokens} | ${report.totals.plainTokens} |`,
    "",
    "Grouped jobs, hits and estimated tokens sum to the original comparison totals without changing the denominator.",
    "",
  );
  return lines.join("\n");
}
