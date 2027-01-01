import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  compareSearches,
  type Comparison,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

export const MAX_RESULTS = 5;

export type FirstAcceptableRank = 1 | 2 | 3 | 4 | 5;

export type SideRankCost = {
  hit: boolean;
  firstAcceptableRank: FirstAcceptableRank | null;
  displayedCount: number;
  prefixCount: number;
  estimatedPrefixTokens: number;
  estimatedFullListTokens: number;
};

export type RankCostJobResult = {
  id: string;
  wording: "same" | "different";
  index: SideRankCost;
  plain: SideRankCost;
  prefixTokenDelta: number;
  fullListTokenDelta: number;
  bothHitIndexCostlier: boolean;
  baselineWorse: boolean;
};

export type RankCostTotals = {
  jobs: number;
  indexHits: number;
  plainHits: number;
  indexMisses: number;
  plainMisses: number;
  bothHit: number;
  bothHitIndexCostlier: number;
  estimatedIndexPrefixTokens: number;
  estimatedPlainPrefixTokens: number;
  estimatedIndexFullListTokens: number;
  estimatedPlainFullListTokens: number;
};

export type RankCostComparison = {
  scope: string;
  tokenEstimateMethod: string;
  reconciledWithBaseline: true;
  baseline: Comparison;
  jobs: RankCostJobResult[];
  totals: RankCostTotals;
};

const SCOPE_NOTE =
  "Offline comparison only. Token counts are estimates, not tokenizer measurements. Makes no claims about live agents.";

const TOKEN_ESTIMATE_METHOD =
  "estimateItemSize: 1 estimated token per 4 Unicode code points, rounded up (shared estimate, not a tokenizer measurement).";

function splitDisplayLines(answer: SearchAnswer): string[] {
  const topIds = answer.ids.slice(0, MAX_RESULTS);
  if (topIds.length === 0) {
    return [];
  }
  if (answer.text.length === 0) {
    throw new Error(
      `displayed text is empty for ${topIds.length} result id(s)`,
    );
  }
  const normalized = answer.text.replace(/\r\n|\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length < topIds.length) {
    throw new Error(
      `displayed text has ${lines.length} line(s) for ${topIds.length} result id(s)`,
    );
  }
  return lines.slice(0, topIds.length);
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

/**
 * Measure how far a reader must scan in the top five displayed results to reach
 * the first acceptable ID. On a hit, estimatedPrefixTokens covers lines 1..rank.
 * On a miss, estimatedPrefixTokens covers the full displayed short list (0 if empty).
 */
export function measureSideRankCost(
  answer: SearchAnswer,
  rightIds: readonly string[],
): SideRankCost {
  const topIds = answer.ids.slice(0, MAX_RESULTS);
  if (topIds.length === 0) {
    return {
      hit: false,
      firstAcceptableRank: null,
      displayedCount: 0,
      prefixCount: 0,
      estimatedPrefixTokens: 0,
      estimatedFullListTokens: 0,
    };
  }

  const lines = splitDisplayLines(answer);
  const acceptable = new Set(rightIds);

  let firstAcceptableRank: FirstAcceptableRank | null = null;
  for (let i = 0; i < topIds.length; i += 1) {
    if (acceptable.has(topIds[i])) {
      firstAcceptableRank = (i + 1) as FirstAcceptableRank;
      break;
    }
  }

  const displayedCount = lines.length;
  const fullListText = lines.join("\n");
  const estimatedFullListTokens = estimateItemSize(fullListText);

  if (firstAcceptableRank === null) {
    return {
      hit: false,
      firstAcceptableRank: null,
      displayedCount,
      prefixCount: displayedCount,
      estimatedPrefixTokens: estimatedFullListTokens,
      estimatedFullListTokens,
    };
  }

  const prefixText = lines.slice(0, firstAcceptableRank).join("\n");
  return {
    hit: true,
    firstAcceptableRank,
    displayedCount,
    prefixCount: firstAcceptableRank,
    estimatedPrefixTokens: estimateItemSize(prefixText),
    estimatedFullListTokens,
  };
}

/**
 * Run the offline top-five rank-and-prefix-cost comparison and reconcile every
 * hit result with compareSearches from experiments/index-comparison.ts.
 */
export async function compareRankCosts(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<RankCostComparison> {
  const indexAnswers: SearchAnswer[] = [];
  const plainAnswers: SearchAnswer[] = [];

  const recordingIndex: SearchUnderTest = async (query) => {
    const answer = await index(query);
    indexAnswers.push(answer);
    return answer;
  };

  const recordingPlain: SearchUnderTest = async (query) => {
    const answer = await plain(query);
    plainAnswers.push(answer);
    return answer;
  };

  const baseline = await compareSearches(jobs, recordingIndex, recordingPlain);

  const results: RankCostJobResult[] = [];
  let indexHits = 0;
  let plainHits = 0;
  let indexMisses = 0;
  let plainMisses = 0;
  let bothHit = 0;
  let bothHitIndexCostlier = 0;
  let estimatedIndexPrefixTokens = 0;
  let estimatedPlainPrefixTokens = 0;
  let estimatedIndexFullListTokens = 0;
  let estimatedPlainFullListTokens = 0;

  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    const baselineJob = baseline.jobs[i];
    const indexCost = measureSideRankCost(indexAnswers[i], job.rightIds);
    const plainCost = measureSideRankCost(plainAnswers[i], job.rightIds);

    if (indexCost.hit !== baselineJob.index.hit) {
      throw new Error(
        `index hit mismatch against baseline comparison for job: ${job.id}`,
      );
    }
    if (plainCost.hit !== baselineJob.plain.hit) {
      throw new Error(
        `plain hit mismatch against baseline comparison for job: ${job.id}`,
      );
    }

    if (indexCost.hit) {
      indexHits += 1;
    } else {
      indexMisses += 1;
    }
    if (plainCost.hit) {
      plainHits += 1;
    } else {
      plainMisses += 1;
    }

    const bothSucceeded = indexCost.hit && plainCost.hit;
    if (bothSucceeded) {
      bothHit += 1;
    }

    const costlier =
      bothSucceeded &&
      indexCost.estimatedPrefixTokens > plainCost.estimatedPrefixTokens;
    if (costlier) {
      bothHitIndexCostlier += 1;
    }

    estimatedIndexPrefixTokens += indexCost.estimatedPrefixTokens;
    estimatedPlainPrefixTokens += plainCost.estimatedPrefixTokens;
    estimatedIndexFullListTokens += indexCost.estimatedFullListTokens;
    estimatedPlainFullListTokens += plainCost.estimatedFullListTokens;

    results.push({
      id: job.id,
      wording: job.wording,
      index: indexCost,
      plain: plainCost,
      prefixTokenDelta:
        indexCost.estimatedPrefixTokens - plainCost.estimatedPrefixTokens,
      fullListTokenDelta:
        indexCost.estimatedFullListTokens - plainCost.estimatedFullListTokens,
      bothHitIndexCostlier: costlier,
      baselineWorse: baselineJob.worse,
    });
  }

  if (
    indexHits !== baseline.totals.indexHits ||
    plainHits !== baseline.totals.plainHits
  ) {
    throw new Error("hit totals do not reconcile with baseline comparison");
  }

  return {
    scope: SCOPE_NOTE,
    tokenEstimateMethod: TOKEN_ESTIMATE_METHOD,
    reconciledWithBaseline: true,
    baseline,
    jobs: results,
    totals: {
      jobs: results.length,
      indexHits,
      plainHits,
      indexMisses,
      plainMisses,
      bothHit,
      bothHitIndexCostlier,
      estimatedIndexPrefixTokens,
      estimatedPlainPrefixTokens,
      estimatedIndexFullListTokens,
      estimatedPlainFullListTokens,
    },
  };
}

function formatRank(side: SideRankCost): string {
  return side.firstAcceptableRank === null
    ? "miss"
    : String(side.firstAcceptableRank);
}

function formatSignedDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

function summarizeWording(jobs: readonly RankCostJobResult[]): RankCostTotals {
  let indexHits = 0;
  let plainHits = 0;
  let indexMisses = 0;
  let plainMisses = 0;
  let bothHit = 0;
  let bothHitIndexCostlier = 0;
  let estimatedIndexPrefixTokens = 0;
  let estimatedPlainPrefixTokens = 0;
  let estimatedIndexFullListTokens = 0;
  let estimatedPlainFullListTokens = 0;

  for (const job of jobs) {
    if (job.index.hit) indexHits += 1;
    else indexMisses += 1;
    if (job.plain.hit) plainHits += 1;
    else plainMisses += 1;
    if (job.index.hit && job.plain.hit) bothHit += 1;
    if (job.bothHitIndexCostlier) bothHitIndexCostlier += 1;
    estimatedIndexPrefixTokens += job.index.estimatedPrefixTokens;
    estimatedPlainPrefixTokens += job.plain.estimatedPrefixTokens;
    estimatedIndexFullListTokens += job.index.estimatedFullListTokens;
    estimatedPlainFullListTokens += job.plain.estimatedFullListTokens;
  }

  return {
    jobs: jobs.length,
    indexHits,
    plainHits,
    indexMisses,
    plainMisses,
    bothHit,
    bothHitIndexCostlier,
    estimatedIndexPrefixTokens,
    estimatedPlainPrefixTokens,
    estimatedIndexFullListTokens,
    estimatedPlainFullListTokens,
  };
}

export function rankCostMarkdown(comparison: RankCostComparison): string {
  const lines: string[] = [
    "# Search comparison rank and prefix cost",
    "",
    `> ${comparison.scope}`,
    `> Token estimate method: ${comparison.tokenEstimateMethod}`,
    `> Reconciled with baseline compareSearches hits: ${comparison.reconciledWithBaseline ? "yes" : "no"}`,
    "",
    "| Job | Wording | Index rank | Index est. prefix tokens | Index est. full tokens | Plain rank | Plain est. prefix tokens | Plain est. full tokens | Prefix delta (idx - plain) | Both hit, index costlier |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const job of comparison.jobs) {
    lines.push(
      `| ${escapeCell(job.id)} | ${job.wording} | ${formatRank(job.index)} | ${job.index.estimatedPrefixTokens} | ${job.index.estimatedFullListTokens} | ${formatRank(job.plain)} | ${job.plain.estimatedPrefixTokens} | ${job.plain.estimatedFullListTokens} | ${formatSignedDelta(job.prefixTokenDelta)} | ${job.bothHitIndexCostlier ? "yes" : "no"} |`,
    );
  }

  const sameTotals = summarizeWording(
    comparison.jobs.filter((job) => job.wording === "same"),
  );
  const differentTotals = summarizeWording(
    comparison.jobs.filter((job) => job.wording === "different"),
  );

  lines.push(
    "",
    "## Totals by wording (estimated tokens)",
    "",
    "| Wording | Jobs | Index hits | Plain hits | Both hit | Both hit, index costlier | Index est. prefix tokens | Plain est. prefix tokens | Index est. full tokens | Plain est. full tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    `| same | ${sameTotals.jobs} | ${sameTotals.indexHits} | ${sameTotals.plainHits} | ${sameTotals.bothHit} | ${sameTotals.bothHitIndexCostlier} | ${sameTotals.estimatedIndexPrefixTokens} | ${sameTotals.estimatedPlainPrefixTokens} | ${sameTotals.estimatedIndexFullListTokens} | ${sameTotals.estimatedPlainFullListTokens} |`,
    `| different | ${differentTotals.jobs} | ${differentTotals.indexHits} | ${differentTotals.plainHits} | ${differentTotals.bothHit} | ${differentTotals.bothHitIndexCostlier} | ${differentTotals.estimatedIndexPrefixTokens} | ${differentTotals.estimatedPlainPrefixTokens} | ${differentTotals.estimatedIndexFullListTokens} | ${differentTotals.estimatedPlainFullListTokens} |`,
    `| all | ${comparison.totals.jobs} | ${comparison.totals.indexHits} | ${comparison.totals.plainHits} | ${comparison.totals.bothHit} | ${comparison.totals.bothHitIndexCostlier} | ${comparison.totals.estimatedIndexPrefixTokens} | ${comparison.totals.estimatedPlainPrefixTokens} | ${comparison.totals.estimatedIndexFullListTokens} | ${comparison.totals.estimatedPlainFullListTokens} |`,
    "",
    "## Both hit, index cost more to reach first acceptable result",
    "",
  );

  const costlierJobs = comparison.jobs.filter(
    (job) => job.bothHitIndexCostlier,
  );
  if (costlierJobs.length === 0) {
    lines.push("None");
  } else {
    for (const job of costlierJobs) {
      lines.push(
        `- ${escapeCell(job.id)} (${job.wording}): index rank ${formatRank(job.index)} (${job.index.estimatedPrefixTokens} est. tokens) vs plain rank ${formatRank(job.plain)} (${job.plain.estimatedPrefixTokens} est. tokens), delta ${formatSignedDelta(job.prefixTokenDelta)}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
