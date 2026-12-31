import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  compareSearches,
  type Comparison,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

export type BudgetSide = {
  hit: boolean;
  resultCount: number;
  estimatedTokens: number;
  unusedBudget: number;
};

export type BudgetJob = {
  id: string;
  wording: SampleJob["wording"];
  baseline: { indexHit: boolean; plainHit: boolean };
  index: BudgetSide;
  plain: BudgetSide;
  indexLostBaselineHit: boolean;
  plainLostBaselineHit: boolean;
  indexGain: boolean;
  plainGain: boolean;
};

export type BudgetRun = {
  budget: number;
  jobs: BudgetJob[];
  totals: {
    jobs: number;
    indexHits: number;
    plainHits: number;
    indexLostBaselineHits: number;
    plainLostBaselineHits: number;
    indexGains: number;
    plainGains: number;
    estimatedIndexTokens: number;
    estimatedPlainTokens: number;
    unusedIndexBudget: number;
    unusedPlainBudget: number;
  };
};

export type EqualBudgetComparison = {
  tokenEstimateMethod: string;
  baseline: Comparison;
  noSearchJobs: string[];
  runs: BudgetRun[];
};

type CapturedAnswer = { answer: SearchAnswer; lines: string[] };

function resultLines(answer: SearchAnswer): string[] {
  const count = Math.min(answer.ids.length, 5);
  if (count === 0) return [];
  const lines = answer.text.replace(/\r\n|\r/g, "\n").split("\n");
  if (lines.length < count) {
    throw new Error(
      `displayed text has ${lines.length} line(s) for ${count} result id(s)`,
    );
  }
  return lines.slice(0, count);
}

function fitAnswer(
  captured: CapturedAnswer,
  rightIds: readonly string[],
  budget: number,
): BudgetSide {
  const ids = captured.answer.ids.slice(0, captured.lines.length);
  const acceptable = new Set(rightIds);
  let count = 0;
  let text = "";
  for (let i = 0; i < captured.lines.length; i += 1) {
    const candidate =
      count === 0 ? captured.lines[i] : `${text}\n${captured.lines[i]}`;
    if (estimateItemSize(candidate) > budget) break;
    text = candidate;
    count += 1;
  }
  const estimatedTokens = estimateItemSize(text);
  return {
    hit: ids.slice(0, count).some((id) => acceptable.has(id)),
    resultCount: count,
    estimatedTokens,
    unusedBudget: budget - estimatedTokens,
  };
}

function validateBudgets(budgets: readonly number[]): void {
  if (budgets.length === 0) throw new Error("budgets must not be empty");
  const seen = new Set<number>();
  for (const budget of budgets) {
    if (!Number.isSafeInteger(budget) || budget < 0) {
      throw new Error(`invalid token budget: ${budget}`);
    }
    if (seen.has(budget)) throw new Error(`repeated token budget: ${budget}`);
    seen.add(budget);
  }
}

/** Compare both methods after retaining only leading complete lines within each estimate budget. */
export async function compareEqualTokenBudgets(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
  budgets: readonly number[],
  noSearchJobs: readonly string[] = [],
): Promise<EqualBudgetComparison> {
  validateBudgets(budgets);
  const indexAnswers: CapturedAnswer[] = [];
  const plainAnswers: CapturedAnswer[] = [];
  const baseline = await compareSearches(
    jobs,
    async (query) => {
      const answer = await index(query);
      indexAnswers.push({ answer, lines: resultLines(answer) });
      return answer;
    },
    async (query) => {
      const answer = await plain(query);
      plainAnswers.push({ answer, lines: resultLines(answer) });
      return answer;
    },
  );

  const runs = budgets.map((budget): BudgetRun => {
    const rows: BudgetJob[] = jobs.map((job, i) => {
      const baselineJob = baseline.jobs[i];
      const indexSide = fitAnswer(indexAnswers[i], job.rightIds, budget);
      const plainSide = fitAnswer(plainAnswers[i], job.rightIds, budget);
      return {
        id: job.id,
        wording: job.wording,
        baseline: {
          indexHit: baselineJob.index.hit,
          plainHit: baselineJob.plain.hit,
        },
        index: indexSide,
        plain: plainSide,
        indexLostBaselineHit: baselineJob.index.hit && !indexSide.hit,
        plainLostBaselineHit: baselineJob.plain.hit && !plainSide.hit,
        indexGain: indexSide.hit && !plainSide.hit,
        plainGain: plainSide.hit && !indexSide.hit,
      };
    });
    const totals = {
      jobs: rows.length,
      indexHits: rows.filter((row) => row.index.hit).length,
      plainHits: rows.filter((row) => row.plain.hit).length,
      indexLostBaselineHits: rows.filter((row) => row.indexLostBaselineHit)
        .length,
      plainLostBaselineHits: rows.filter((row) => row.plainLostBaselineHit)
        .length,
      indexGains: rows.filter((row) => row.indexGain).length,
      plainGains: rows.filter((row) => row.plainGain).length,
      estimatedIndexTokens: rows.reduce(
        (sum, row) => sum + row.index.estimatedTokens,
        0,
      ),
      estimatedPlainTokens: rows.reduce(
        (sum, row) => sum + row.plain.estimatedTokens,
        0,
      ),
      unusedIndexBudget: rows.reduce(
        (sum, row) => sum + row.index.unusedBudget,
        0,
      ),
      unusedPlainBudget: rows.reduce(
        (sum, row) => sum + row.plain.unusedBudget,
        0,
      ),
    };
    return { budget, jobs: rows, totals };
  });

  return {
    tokenEstimateMethod:
      "estimateItemSize: one estimated token per four Unicode code points, rounded up; not a tokenizer measurement.",
    baseline,
    noSearchJobs: [...noSearchJobs],
    runs,
  };
}

function hit(value: boolean): string {
  return value ? "yes" : "no";
}

export function equalBudgetMarkdown(comparison: EqualBudgetComparison): string {
  const lines = [
    "# Search comparison at equal estimated token budgets",
    "",
    `> ${comparison.tokenEstimateMethod}`,
    "> Results retain the longest leading sequence of complete result lines whose joined text fits the budget.",
    `> Unrestricted baseline: index ${comparison.baseline.totals.indexHits}/${comparison.baseline.totals.jobs}, plain ${comparison.baseline.totals.plainHits}/${comparison.baseline.totals.jobs} hits.`,
    "",
    "| Budget | Job | Wording | Index hit | Index lines | Index est. tokens | Index unused | Plain hit | Plain lines | Plain est. tokens | Plain unused | Index lost baseline hit | Plain lost baseline hit | Index gain | Plain gain |",
    "| ---: | --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- | --- | --- | --- |",
  ];
  for (const run of comparison.runs) {
    for (const job of run.jobs) {
      lines.push(
        `| ${run.budget} | ${job.id.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ")} | ${job.wording} | ${hit(job.index.hit)} | ${job.index.resultCount} | ${job.index.estimatedTokens} | ${job.index.unusedBudget} | ${hit(job.plain.hit)} | ${job.plain.resultCount} | ${job.plain.estimatedTokens} | ${job.plain.unusedBudget} | ${hit(job.indexLostBaselineHit)} | ${hit(job.plainLostBaselineHit)} | ${hit(job.indexGain)} | ${hit(job.plainGain)} |`,
      );
    }
    lines.push(
      `| ${run.budget} | **totals** | — | ${run.totals.indexHits}/${run.totals.jobs} | — | ${run.totals.estimatedIndexTokens} | ${run.totals.unusedIndexBudget} | ${run.totals.plainHits}/${run.totals.jobs} | — | ${run.totals.estimatedPlainTokens} | ${run.totals.unusedPlainBudget} | ${run.totals.indexLostBaselineHits} | ${run.totals.plainLostBaselineHits} | ${run.totals.indexGains} | ${run.totals.plainGains} |`,
    );
  }
  lines.push(
    "",
    "## No-search jobs",
    "",
    comparison.noSearchJobs.length === 0
      ? "None"
      : comparison.noSearchJobs.map((id) => `- ${id}`).join("\n"),
    "",
  );
  return lines.join("\n");
}
