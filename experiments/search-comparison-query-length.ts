import type { Comparison, SampleJob } from "./index-comparison.ts";

export type PairedHits = {
  bothHit: number;
  indexOnly: number;
  plainOnly: number;
  neitherHit: number;
};

export type QueryLengthWordingSummary = {
  jobs: number;
  pairs: PairedHits;
  indexTokens: number;
  plainTokens: number;
  regressions: string[];
};

export type QueryLengthGroup = {
  distinctWords: number;
  same: QueryLengthWordingSummary;
  different: QueryLengthWordingSummary;
  all: QueryLengthWordingSummary;
};

export type QueryLengthComparison = {
  groups: QueryLengthGroup[];
  totals: QueryLengthWordingSummary;
  baseline: Comparison["totals"];
  reconciledWithBaseline: true;
};

function distinctWordCount(query: string): number {
  return new Set(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 0),
  ).size;
}

function emptySummary(): QueryLengthWordingSummary {
  return {
    jobs: 0,
    pairs: { bothHit: 0, indexOnly: 0, plainOnly: 0, neitherHit: 0 },
    indexTokens: 0,
    plainTokens: 0,
    regressions: [],
  };
}

function summarize(
  jobs: readonly Comparison["jobs"][number][],
): QueryLengthWordingSummary {
  const summary = emptySummary();
  summary.jobs = jobs.length;
  for (const job of jobs) {
    if (job.index.hit && job.plain.hit) summary.pairs.bothHit += 1;
    else if (job.index.hit) summary.pairs.indexOnly += 1;
    else if (job.plain.hit) {
      summary.pairs.plainOnly += 1;
      summary.regressions.push(job.id);
    } else summary.pairs.neitherHit += 1;
    summary.indexTokens += job.index.tokens;
    summary.plainTokens += job.plain.tokens;
  }
  return summary;
}

function sameSummary(
  a: QueryLengthWordingSummary,
  b: QueryLengthWordingSummary,
): boolean {
  return (
    a.jobs === b.jobs &&
    a.pairs.bothHit === b.pairs.bothHit &&
    a.pairs.indexOnly === b.pairs.indexOnly &&
    a.pairs.plainOnly === b.pairs.plainOnly &&
    a.pairs.neitherHit === b.pairs.neitherHit &&
    a.indexTokens === b.indexTokens &&
    a.plainTokens === b.plainTokens
  );
}

/** Group existing paired outcomes by distinct query words, using index-comparison tokenization. */
export function compareQueryLengths(
  jobs: readonly SampleJob[],
  comparison: Comparison,
): QueryLengthComparison {
  if (jobs.length !== comparison.jobs.length) {
    throw new Error("job count does not match baseline comparison");
  }
  const grouped = new Map<number, Comparison["jobs"]>();
  for (let i = 0; i < jobs.length; i += 1) {
    const sample = jobs[i];
    const result = comparison.jobs[i];
    if (sample.id !== result.id || sample.wording !== result.wording) {
      throw new Error(`job does not match baseline comparison: ${sample.id}`);
    }
    const count = distinctWordCount(sample.query);
    const bucket = grouped.get(count) ?? [];
    bucket.push(result);
    grouped.set(count, bucket);
  }

  const groups = [...grouped.entries()]
    .sort(([a], [b]) => a - b)
    .map(([distinctWords, results]) => {
      const same = summarize(results.filter((job) => job.wording === "same"));
      const different = summarize(
        results.filter((job) => job.wording === "different"),
      );
      return { distinctWords, same, different, all: summarize(results) };
    });
  const totals = summarize(comparison.jobs);
  const groupedTotals = summarize(
    groups.flatMap((group) =>
      comparison.jobs.filter((job) => {
        const sample = jobs.find((candidate) => candidate.id === job.id);
        return (
          sample !== undefined &&
          distinctWordCount(sample.query) === group.distinctWords
        );
      }),
    ),
  );

  if (
    !sameSummary(totals, groupedTotals) ||
    totals.indexTokens !== comparison.totals.indexTokens ||
    totals.plainTokens !== comparison.totals.plainTokens ||
    totals.jobs !== comparison.totals.jobs ||
    totals.pairs.bothHit + totals.pairs.indexOnly !==
      comparison.totals.indexHits ||
    totals.pairs.bothHit + totals.pairs.plainOnly !==
      comparison.totals.plainHits
  ) {
    throw new Error(
      "query-length totals do not reconcile with baseline comparison",
    );
  }

  return {
    groups,
    totals,
    baseline: comparison.totals,
    reconciledWithBaseline: true,
  };
}

function summaryRow(
  length: string,
  wording: string,
  summary: QueryLengthWordingSummary,
): string {
  const regressions = summary.regressions
    .map((id) => id.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " "))
    .join(", ");
  return `| ${length} | ${wording} | ${summary.jobs} | ${summary.pairs.bothHit} | ${summary.pairs.indexOnly} | ${summary.pairs.plainOnly} | ${summary.pairs.neitherHit} | ${summary.indexTokens} | ${summary.plainTokens} | ${regressions || "—"} |`;
}

export function queryLengthMarkdown(report: QueryLengthComparison): string {
  const lines = [
    "# Index comparison by query length",
    "",
    "Distinct words use lowercase Unicode letters and numbers split on punctuation; repeated words count once.",
    "Paired outcomes count top-five acceptable-answer hits. Regressions are jobs where plain search hit and the index missed.",
    "Estimated response tokens use the baseline comparison's shared estimator.",
    "",
    "| Distinct words | Wording | Jobs | Both hit | Index only | Plain only | Neither | Index tokens | Plain tokens | Regression IDs |",
    "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const group of report.groups) {
    lines.push(
      summaryRow(String(group.distinctWords), "same", group.same),
      summaryRow(String(group.distinctWords), "different", group.different),
      summaryRow(String(group.distinctWords), "all", group.all),
    );
  }
  lines.push(
    summaryRow("all lengths", "all", report.totals),
    "",
    `Reconciled with baseline: ${report.reconciledWithBaseline ? "yes" : "no"}. Baseline jobs ${report.baseline.jobs}; index hits ${report.baseline.indexHits}; plain hits ${report.baseline.plainHits}; index tokens ${report.baseline.indexTokens}; plain tokens ${report.baseline.plainTokens}.`,
    "",
  );
  return `${lines.join("\n")}\n`;
}
