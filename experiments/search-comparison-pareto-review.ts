import type { Comparison, JobResult } from "./index-comparison.ts";
import { buildSearchAnswerOverlapReport } from "./search-comparison-answer-overlap.ts";

const labels = {
  indexOnlyNoExtraCost: "Index only, equal or lower cost",
  indexOnlyExtraCost: "Index only, extra cost",
  plainOnlyNoExtraCost: "Plain only, equal or lower cost",
  plainOnlyExtraCost: "Plain only, extra cost",
  bothHitIndexCheaper: "Both hit, index cheaper",
  bothHitPlainCheaper: "Both hit, plain cheaper",
  tie: "Both hit, equal cost",
  bothMiss: "Both miss",
};
type Outcome = keyof typeof labels;

type ReviewedJob = JobResult & {
  estimatedTokenDelta: number;
  outcome: Outcome;
};

function classify({ index, plain }: JobResult, delta: number): Outcome {
  if (!index.hit && !plain.hit) return "bothMiss";
  if (!plain.hit)
    return delta <= 0 ? "indexOnlyNoExtraCost" : "indexOnlyExtraCost";
  if (!index.hit)
    return delta >= 0 ? "plainOnlyNoExtraCost" : "plainOnlyExtraCost";
  if (delta === 0) return "tie";
  return delta < 0 ? "bothHitIndexCheaper" : "bothHitPlainCheaper";
}

function summarize(rows: readonly ReviewedJob[]) {
  const counts: Record<Outcome, number> = {
    indexOnlyNoExtraCost: 0,
    indexOnlyExtraCost: 0,
    plainOnlyNoExtraCost: 0,
    plainOnlyExtraCost: 0,
    bothHitIndexCheaper: 0,
    bothHitPlainCheaper: 0,
    tie: 0,
    bothMiss: 0,
  };
  let indexTokens = 0;
  let plainTokens = 0;
  let regressions = 0;
  for (const row of rows) {
    counts[row.outcome]++;
    indexTokens += row.index.tokens;
    plainTokens += row.plain.tokens;
    if (row.worse) regressions++;
  }
  const bothHit =
    counts.bothHitIndexCheaper + counts.bothHitPlainCheaper + counts.tie;
  return {
    jobs: rows.length,
    indexHits:
      bothHit + counts.indexOnlyNoExtraCost + counts.indexOnlyExtraCost,
    plainHits:
      bothHit + counts.plainOnlyNoExtraCost + counts.plainOnlyExtraCost,
    indexTokens,
    plainTokens,
    estimatedTokenDelta: indexTokens - plainTokens,
    regressions,
    counts,
  };
}

/** Preserve the harness's regression flag independently of the cost of a unique hit. */
export function reviewSearchComparison(comparison: Comparison) {
  const jobs = comparison.jobs.map((job): ReviewedJob => {
    const estimatedTokenDelta = job.index.tokens - job.plain.tokens;
    return {
      ...job,
      estimatedTokenDelta,
      outcome: classify(job, estimatedTokenDelta),
    };
  });
  const totals = summarize(jobs);
  const baseline = comparison.totals;
  if (
    totals.jobs !== baseline.jobs ||
    totals.indexHits !== baseline.indexHits ||
    totals.plainHits !== baseline.plainHits ||
    totals.indexTokens !== baseline.indexTokens ||
    totals.plainTokens !== baseline.plainTokens
  ) {
    throw new Error("Pareto totals disagree with the search comparison");
  }
  return {
    jobs,
    totals,
    byWording: {
      same: summarize(jobs.filter((job) => job.wording === "same")),
      different: summarize(jobs.filter((job) => job.wording === "different")),
    },
  };
}

export async function buildSearchParetoReview() {
  // Reuse the fixture's compareSearches run, including its accepted IDs and wording map.
  const { comparison } = await buildSearchAnswerOverlapReport();
  return reviewSearchComparison(comparison);
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

export function paretoReviewMarkdown(
  report: ReturnType<typeof reviewSearchComparison>,
): string {
  const lines = [
    "# Top-five search hits and context cost",
    "",
    "HOLD pending #186 and #83. This offline review uses synthetic search jobs.",
    "A hit means at least one accepted ID appears in the first five results. Jobs that require no search are excluded.",
    "Costs cover the full response text at one estimated token per four Unicode code points, rounded up. Deltas are index minus plain.",
    "An index regression means losing a plain text hit or spending more estimated tokens for the same hit or miss result.",
    "",
    "| Wording | Jobs | Index hits | Plain hits | Index est. tokens | Plain est. tokens | Delta | Index regressions |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const { same, different } = report.byWording;
  for (const [wording, t] of Object.entries({
    same,
    different,
    all: report.totals,
  })) {
    lines.push(
      `| ${wording} | ${t.jobs} | ${t.indexHits} | ${t.plainHits} | ${t.indexTokens} | ${t.plainTokens} | ${signed(t.estimatedTokenDelta)} | ${t.regressions} |`,
    );
  }
  lines.push(
    "",
    "| Outcome | Same wording | Different wording | All jobs |",
    "| --- | ---: | ---: | ---: |",
  );
  for (const key of Object.keys(labels) as Outcome[]) {
    lines.push(
      `| ${labels[key]} | ${same.counts[key]} | ${different.counts[key]} | ${report.totals.counts[key]} |`,
    );
  }
  lines.push(
    "",
    "| Job | Wording | Index hit | Plain hit | Index est. tokens | Plain est. tokens | Delta | Outcome | Index regression |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |",
  );
  for (const job of report.jobs) {
    const id = job.id.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
    lines.push(
      `| ${id} | ${job.wording} | ${job.index.hit ? "yes" : "no"} | ${job.plain.hit ? "yes" : "no"} | ${job.index.tokens} | ${job.plain.tokens} | ${signed(job.estimatedTokenDelta)} | ${labels[job.outcome]} | ${job.worse ? "yes" : "no"} |`,
    );
  }
  return lines.join("\n") + "\n";
}

if (import.meta.main) {
  process.stdout.write(paretoReviewMarkdown(await buildSearchParetoReview()));
}
