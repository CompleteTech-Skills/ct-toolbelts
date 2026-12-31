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

export const TOP_K = 5;

const TOKEN_ESTIMATE_METHOD =
  "estimateItemSize: one estimated token per four Unicode code points, rounded up; not a tokenizer measurement.";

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

export type MissingAnswerStatus = "below-cutoff" | "absent";

export type MissingAcceptableAnswer = {
  id: string;
  plainRank: number | null;
  indexRank: number | null;
  status: MissingAnswerStatus;
  positionsBelowCutoff: number | null;
};

export type DisplacingEntry = {
  id: string;
  indexRank: number;
};

export type DisplacementJob = {
  id: string;
  wording: SampleJob["wording"];
  indexTokens: number;
  plainTokens: number;
  tokenDelta: number;
  indexTopFiveIds: string[];
  plainTopFiveIds: string[];
  indexShortList: boolean;
  plainShortList: boolean;
  missingAcceptable: MissingAcceptableAnswer[];
  newlyEnteredNonAnswers: DisplacingEntry[];
};

export type RecurringDisplacement = {
  id: string;
  jobCount: number;
  jobIds: string[];
  ranks: number[];
  totalIndexTokens: number;
  totalPlainTokens: number;
};

export type ShortlistDisplacementReport = {
  tokenEstimateMethod: string;
  comparison: Comparison;
  noSearchJobs: string[];
  lossJobs: DisplacementJob[];
  displacements: RecurringDisplacement[];
  recurringDisplacements: RecurringDisplacement[];
  lossTotals: {
    lossJobs: number;
    indexTokens: number;
    plainTokens: number;
    belowCutoffAnswers: number;
    absentAnswers: number;
  };
};

export type AnalyzeDisplacementOptions = {
  indexAll?: (query: string) => Promise<readonly string[]>;
  noSearchJobs?: readonly string[];
};

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function firstRank(ids: readonly string[], targetId: string): number | null {
  const index = ids.indexOf(targetId);
  return index < 0 ? null : index + 1;
}

function uniqueInOrder(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Explain which non-answer entries displace acceptable answers when index
 * search loses a top-five hit that plain text search found.
 */
export async function analyzeShortlistDisplacements(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
  options: AnalyzeDisplacementOptions = {},
): Promise<ShortlistDisplacementReport> {
  const indexAnswers: SearchAnswer[] = [];
  const plainAnswers: SearchAnswer[] = [];

  const comparison = await compareSearches(
    jobs,
    async (query) => {
      const answer = await index(query);
      indexAnswers.push(answer);
      return answer;
    },
    async (query) => {
      const answer = await plain(query);
      plainAnswers.push(answer);
      return answer;
    },
  );

  const lossJobs: DisplacementJob[] = [];
  const byDistractor = new Map<
    string,
    {
      jobIds: string[];
      ranks: number[];
      totalIndexTokens: number;
      totalPlainTokens: number;
    }
  >();

  let lossIndexTokens = 0;
  let lossPlainTokens = 0;
  let belowCutoffAnswers = 0;
  let absentAnswers = 0;

  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i]!;
    const result = comparison.jobs[i]!;
    if (!result.plain.hit || result.index.hit) {
      continue;
    }

    const indexAnswer = indexAnswers[i]!;
    const plainAnswer = plainAnswers[i]!;
    const indexTopFiveIds = indexAnswer.ids.slice(0, TOP_K);
    const plainTopFiveIds = plainAnswer.ids.slice(0, TOP_K);
    const plainTopFiveSet = new Set(plainTopFiveIds);
    const acceptableIds = uniqueInOrder(job.rightIds);
    const acceptableSet = new Set(acceptableIds);

    const availableIndexIds = options.indexAll
      ? await options.indexAll(job.query)
      : indexAnswer.ids;

    const missingAcceptable: MissingAcceptableAnswer[] = acceptableIds.map(
      (id) => {
        const indexRank = firstRank(availableIndexIds, id);
        const plainRank = firstRank(plainTopFiveIds, id);
        if (indexRank !== null && indexRank > TOP_K) {
          belowCutoffAnswers += 1;
          return {
            id,
            plainRank,
            indexRank,
            status: "below-cutoff",
            positionsBelowCutoff: indexRank - TOP_K,
          };
        }
        absentAnswers += 1;
        return {
          id,
          plainRank,
          indexRank: null,
          status: "absent",
          positionsBelowCutoff: null,
        };
      },
    );

    const seenDisplacers = new Set<string>();
    const newlyEnteredNonAnswers: DisplacingEntry[] = [];
    for (let pos = 0; pos < indexTopFiveIds.length; pos += 1) {
      const id = indexTopFiveIds[pos]!;
      if (acceptableSet.has(id) || plainTopFiveSet.has(id)) {
        continue;
      }
      if (seenDisplacers.has(id)) {
        continue;
      }
      seenDisplacers.add(id);
      const indexRank = pos + 1;
      newlyEnteredNonAnswers.push({ id, indexRank });

      let aggregate = byDistractor.get(id);
      if (!aggregate) {
        aggregate = {
          jobIds: [],
          ranks: [],
          totalIndexTokens: 0,
          totalPlainTokens: 0,
        };
        byDistractor.set(id, aggregate);
      }
      aggregate.jobIds.push(job.id);
      aggregate.ranks.push(indexRank);
      aggregate.totalIndexTokens += result.index.tokens;
      aggregate.totalPlainTokens += result.plain.tokens;
    }

    lossIndexTokens += result.index.tokens;
    lossPlainTokens += result.plain.tokens;

    lossJobs.push({
      id: job.id,
      wording: job.wording,
      indexTokens: result.index.tokens,
      plainTokens: result.plain.tokens,
      tokenDelta: result.index.tokens - result.plain.tokens,
      indexTopFiveIds,
      plainTopFiveIds,
      indexShortList: indexTopFiveIds.length < TOP_K,
      plainShortList: plainTopFiveIds.length < TOP_K,
      missingAcceptable,
      newlyEnteredNonAnswers,
    });
  }

  const displacements: RecurringDisplacement[] = [...byDistractor.entries()]
    .map(([id, data]) => ({
      id,
      jobCount: data.jobIds.length,
      jobIds: data.jobIds,
      ranks: data.ranks,
      totalIndexTokens: data.totalIndexTokens,
      totalPlainTokens: data.totalPlainTokens,
    }))
    .sort((a, b) => {
      if (b.jobCount !== a.jobCount) return b.jobCount - a.jobCount;
      return compareIds(a.id, b.id);
    });

  const recurringDisplacements = displacements.filter(
    (item) => item.jobCount >= 2,
  );

  return {
    tokenEstimateMethod: TOKEN_ESTIMATE_METHOD,
    comparison,
    noSearchJobs: [...(options.noSearchJobs ?? [])],
    lossJobs,
    displacements,
    recurringDisplacements,
    lossTotals: {
      lossJobs: lossJobs.length,
      indexTokens: lossIndexTokens,
      plainTokens: lossPlainTokens,
      belowCutoffAnswers,
      absentAnswers,
    },
  };
}

function collectAllIndexIds(
  corpus: readonly IndexEntry[],
  query: string,
): string[] {
  const pageSize = Math.max(corpus.length, TOP_K);
  const session = startLocalQuery(
    { all: () => corpus.map((entry) => structuredClone(entry)) },
    { text: query, limit: pageSize },
  );
  const ids: string[] = [];
  let current = session.result;
  for (;;) {
    for (const hit of current.hits) {
      ids.push(hit.id);
    }
    const next = session.nextPage(current);
    if (!next) break;
    current = next;
  }
  return ids;
}

export async function buildSearchShortlistDisplacementReport(): Promise<ShortlistDisplacementReport> {
  const jobs: SampleJob[] = fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
  const noSearchJobs = fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent === "no-search",
  ).map((sample) => sample.id);

  const corpus = structuredClone(fixture.SYNTHETIC_INDEX_ENTRIES);
  const plain = plainTextSearch(corpus);
  const index: SearchUnderTest = async (query) => {
    const session = startLocalQuery(
      { all: () => corpus.map((entry) => structuredClone(entry)) },
      { text: query, limit: TOP_K },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };

  return analyzeShortlistDisplacements(jobs, index, plain, {
    indexAll: async (query) => collectAllIndexIds(corpus, query),
    noSearchJobs,
  });
}

function formatStatus(answer: MissingAcceptableAnswer): string {
  if (answer.status === "absent") {
    return "absent";
  }
  const offset = answer.positionsBelowCutoff ?? 0;
  return `below-cutoff (+${offset})`;
}

export function shortlistDisplacementMarkdown(
  report: ShortlistDisplacementReport,
): string {
  const totals = report.comparison.totals;
  const lines: string[] = [
    "# Search shortlist displacement report",
    "",
    "> Held pending #186 and #83. Deterministic offline analysis on synthetic evidence only; ranking was not tuned and no model was called.",
    `> ${report.tokenEstimateMethod}`,
    "",
    "## Summary",
    "",
    "| Jobs | Index hits | Plain hits | Top-five loss jobs | Index est. tokens | Plain est. tokens | Loss-job index est. tokens | Loss-job plain est. tokens |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${totals.jobs} | ${totals.indexHits} | ${totals.plainHits} | ${report.lossTotals.lossJobs} | ${totals.indexTokens} | ${totals.plainTokens} | ${report.lossTotals.indexTokens} | ${report.lossTotals.plainTokens} |`,
    "",
    "## Jobs where index lost a plain top-five hit",
    "",
  ];

  if (report.lossJobs.length === 0) {
    lines.push("None (0 top-five hit losses on this corpus).");
  } else {
    for (const job of report.lossJobs) {
      const listNote = job.indexShortList
        ? `short list (${job.indexTopFiveIds.length}/${TOP_K})`
        : `${job.indexTopFiveIds.length}/${TOP_K}`;
      lines.push(
        `### ${escapeCell(job.id)} (${job.wording})`,
        "",
        `- Index top-five list: ${listNote}; estimated tokens: ${job.indexTokens} (plain: ${job.plainTokens}, delta: ${job.tokenDelta >= 0 ? "+" : ""}${job.tokenDelta}).`,
        "- Missing acceptable IDs:",
      );
      for (const item of job.missingAcceptable) {
        const plainRank = item.plainRank ?? "—";
        const indexRank = item.indexRank ?? "absent";
        lines.push(
          `  - \`${escapeCell(item.id)}\`: status=${formatStatus(item)}, index rank=${indexRank}, plain rank=${plainRank}`,
        );
      }
      if (job.newlyEnteredNonAnswers.length === 0) {
        lines.push("- Newly entered non-answer IDs: none");
      } else {
        lines.push("- Newly entered non-answer IDs:");
        for (const entry of job.newlyEnteredNonAnswers) {
          lines.push(
            `  - \`${escapeCell(entry.id)}\` (index rank ${entry.indexRank})`,
          );
        }
      }
      lines.push("");
    }
  }

  lines.push("", "## Recurring displacements across loss jobs", "");

  if (report.recurringDisplacements.length === 0) {
    lines.push("None (no non-answer ID displaced hits in two or more jobs).");
  } else {
    lines.push(
      "| Non-answer ID | Loss jobs | Job IDs | Index ranks | Index est. tokens | Plain est. tokens |",
      "| --- | ---: | --- | --- | ---: | ---: |",
    );
    for (const item of report.recurringDisplacements) {
      lines.push(
        `| ${escapeCell(item.id)} | ${item.jobCount} | ${item.jobIds.map(escapeCell).join(", ")} | ${item.ranks.join(", ")} | ${item.totalIndexTokens} | ${item.totalPlainTokens} |`,
      );
    }
  }

  lines.push(
    "",
    "## Excluded no-search jobs",
    "",
    report.noSearchJobs.length === 0
      ? "None"
      : report.noSearchJobs.map((id) => `- ${escapeCell(id)}`).join("\n"),
    "",
  );

  return lines.join("\n");
}
