import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { createRequire } from "node:module";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  plainTextSearch,
  type Comparison,
  type JobResult,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

type SearchSample = {
  id: string;
  expectedIntent: string;
  query: { text: string };
  acceptableResultIds: string[];
  wording: string;
};

const fixture = createRequire(import.meta.url)(
  "../test/fixtures/search-choice-samples.mjs",
) as {
  SEARCH_CHOICE_SAMPLES: SearchSample[];
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};

export type AnswerRelation =
  | "shared-right-id"
  | "different-right-ids"
  | "index-only"
  | "plain-only"
  | "both-miss";

export type AnswerOverlapJob = JobResult & {
  relation: AnswerRelation;
  indexRightIds: string[];
  plainRightIds: string[];
  sharedRightIds: string[];
};

export type SearchAnswerOverlapReport = {
  jobs: AnswerOverlapJob[];
  totals: Comparison["totals"];
  comparison: Comparison;
  relationCounts: Record<AnswerRelation, number>;
};

function uniqueRightIds(
  ids: readonly string[],
  acceptable: ReadonlySet<string>,
) {
  const found = new Set<string>();
  for (const id of ids.slice(0, 5)) {
    if (acceptable.has(id)) found.add(id);
  }
  return [...found];
}

function relationFor(
  indexRightIds: readonly string[],
  plainRightIds: readonly string[],
): AnswerRelation {
  if (indexRightIds.length > 0 && plainRightIds.length > 0) {
    return indexRightIds.some((id) => plainRightIds.includes(id))
      ? "shared-right-id"
      : "different-right-ids";
  }
  if (indexRightIds.length > 0) return "index-only";
  if (plainRightIds.length > 0) return "plain-only";
  return "both-miss";
}

export async function compareSearchAnswerOverlap(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<SearchAnswerOverlapReport> {
  const indexAnswers: SearchAnswer[] = [];
  const plainAnswers: SearchAnswer[] = [];
  const comparison = await compareSearches(
    jobs,
    async (query) => {
      const result = await index(query);
      indexAnswers.push(result);
      return result;
    },
    async (query) => {
      const result = await plain(query);
      plainAnswers.push(result);
      return result;
    },
  );

  const relationCounts: Record<AnswerRelation, number> = {
    "shared-right-id": 0,
    "different-right-ids": 0,
    "index-only": 0,
    "plain-only": 0,
    "both-miss": 0,
  };
  const rows = comparison.jobs.map((job, position): AnswerOverlapJob => {
    const acceptable = new Set(jobs[position]!.rightIds);
    const indexRightIds = uniqueRightIds(
      indexAnswers[position]!.ids,
      acceptable,
    );
    const plainRightIds = uniqueRightIds(
      plainAnswers[position]!.ids,
      acceptable,
    );
    const plainSet = new Set(plainRightIds);
    const sharedRightIds = indexRightIds.filter((id) => plainSet.has(id));
    const relation = relationFor(indexRightIds, plainRightIds);
    relationCounts[relation] += 1;
    return {
      ...job,
      relation,
      indexRightIds,
      plainRightIds,
      sharedRightIds,
    };
  });

  return {
    jobs: rows,
    totals: comparison.totals,
    comparison,
    relationCounts,
  };
}

function fixtureJobs(): SampleJob[] {
  return fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
}

export async function buildSearchAnswerOverlapReport(): Promise<SearchAnswerOverlapReport> {
  const jobs = fixtureJobs();
  const corpus = structuredClone(fixture.SYNTHETIC_INDEX_ENTRIES);
  const plain = plainTextSearch(corpus);
  const index: SearchUnderTest = async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(corpus) },
      { text: query, limit: 5 },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  return compareSearchAnswerOverlap(jobs, index, plain);
}

function list(ids: readonly string[]): string {
  return ids.length > 0 ? ids.join(", ") : "—";
}

export function searchAnswerOverlapMarkdown(
  report: SearchAnswerOverlapReport,
): string {
  const lines = [
    "# Search answer overlap",
    "",
    "Held pending #186 and #83. Deterministic offline comparison on synthetic search-choice samples; this records acceptable-answer overlap and does not change ranking or claim live results.",
    "",
    "| Job | Wording | Relationship | Index right IDs (top five) | Plain right IDs (top five) | Shared right IDs | Index hit | Index tokens | Plain hit | Plain tokens | Worse |",
    "| --- | --- | --- | --- | --- | --- | --- | ---: | --- | ---: | --- |",
  ];

  for (const job of report.jobs) {
    lines.push(
      `| ${job.id.replaceAll("|", "\\|")} | ${job.wording} | ${job.relation} | ${list(job.indexRightIds)} | ${list(job.plainRightIds)} | ${list(job.sharedRightIds)} | ${job.index.hit ? "yes" : "no"} | ${job.index.tokens} | ${job.plain.hit ? "yes" : "no"} | ${job.plain.tokens} | ${job.worse ? "yes" : "no"} |`,
    );
  }

  lines.push(
    "",
    "## Reconciled totals",
    "",
    "| Jobs | Index hits | Plain hits | Index tokens | Plain tokens |",
    "| ---: | ---: | ---: | ---: | ---: |",
    `| ${report.totals.jobs} | ${report.totals.indexHits} | ${report.totals.plainHits} | ${report.totals.indexTokens} | ${report.totals.plainTokens} |`,
    "",
    "## Answer relationships",
    "",
  );
  for (const relation of Object.keys(
    report.relationCounts,
  ) as AnswerRelation[]) {
    lines.push(`- ${relation}: ${report.relationCounts[relation]}`);
  }
  return `${lines.join("\n")}\n`;
}
