import type { Comparison, JobResult } from "./index-comparison.ts";

type Metrics = {
  indexHitRate: number;
  plainHitRate: number;
  indexMeanTokens: number;
  plainMeanTokens: number;
};

type Winner = "index" | "plain" | "tied" | "no data";
type Change = "unchanged" | "reversed" | "became tied" | "untied" | "no data";
type WeightedResult = {
  metrics: Metrics | null;
  winner: Winner;
  change: Change;
  worseIds: string[];
};

type Omission = {
  omittedFamily: string;
  sampleIds: string[];
  query: WeightedResult;
  equalFamily: WeightedResult;
};

export type FamilyOmissionSensitivity = {
  baseline: {
    query: WeightedResult;
    equalFamily: WeightedResult;
  };
  omissions: Omission[];
};

function metricsForJobs(jobs: readonly JobResult[]): Metrics | null {
  if (jobs.length === 0) return null;
  let indexHits = 0;
  let plainHits = 0;
  let indexTokens = 0;
  let plainTokens = 0;
  for (const job of jobs) {
    indexHits += Number(job.index.hit);
    plainHits += Number(job.plain.hit);
    indexTokens += job.index.tokens;
    plainTokens += job.plain.tokens;
  }
  return {
    indexHitRate: indexHits / jobs.length,
    plainHitRate: plainHits / jobs.length,
    indexMeanTokens: indexTokens / jobs.length,
    plainMeanTokens: plainTokens / jobs.length,
  };
}

function meansOfFamilies(
  families: readonly (readonly JobResult[])[],
): Metrics | null {
  if (families.length === 0) return null;
  const rows = families.map((jobs) => metricsForJobs(jobs)!);
  return {
    indexHitRate:
      rows.reduce((sum, row) => sum + row.indexHitRate, 0) / rows.length,
    plainHitRate:
      rows.reduce((sum, row) => sum + row.plainHitRate, 0) / rows.length,
    indexMeanTokens:
      rows.reduce((sum, row) => sum + row.indexMeanTokens, 0) / rows.length,
    plainMeanTokens:
      rows.reduce((sum, row) => sum + row.plainMeanTokens, 0) / rows.length,
  };
}

function winner(metrics: Metrics | null): Winner {
  if (metrics === null) return "no data";
  if (metrics.indexHitRate > metrics.plainHitRate) return "index";
  if (metrics.indexHitRate < metrics.plainHitRate) return "plain";
  if (metrics.indexMeanTokens < metrics.plainMeanTokens) return "index";
  if (metrics.indexMeanTokens > metrics.plainMeanTokens) return "plain";
  return "tied";
}

function change(before: Winner, after: Winner): Change {
  if (before === "no data" || after === "no data") return "no data";
  if (before === after) return "unchanged";
  if (after === "tied") return "became tied";
  if (before === "tied") return "untied";
  return "reversed";
}

function result(
  metrics: Metrics | null,
  baselineWinner: Winner,
  jobs: readonly JobResult[],
): WeightedResult {
  const currentWinner = winner(metrics);
  return {
    metrics,
    winner: currentWinner,
    change: change(baselineWinner, currentWinner),
    worseIds: jobs
      .filter((job) => job.worse)
      .map((job) => job.id)
      .sort(),
  };
}

/** Recompute the baseline and each family omission with both weighting schemes. */
export function compareFamilyOmissionSensitivity(
  comparison: Comparison,
  familyBySample: ReadonlyMap<string, string>,
): FamilyOmissionSensitivity {
  const grouped = new Map<string, JobResult[]>();
  const seen = new Set<string>();
  for (const job of comparison.jobs) {
    if (seen.has(job.id)) throw new Error(`duplicate sample: ${job.id}`);
    seen.add(job.id);
    const family = familyBySample.get(job.id);
    if (family === undefined) throw new Error(`missing family for ${job.id}`);
    if (!family.trim()) throw new Error(`blank family for ${job.id}`);
    const members = grouped.get(family) ?? [];
    members.push(job);
    grouped.set(family, members);
  }
  for (const id of familyBySample.keys()) {
    if (!seen.has(id)) throw new Error(`unknown sample: ${id}`);
  }

  const totals = comparison.jobs.reduce(
    (sum, job) => ({
      jobs: sum.jobs + 1,
      indexHits: sum.indexHits + Number(job.index.hit),
      plainHits: sum.plainHits + Number(job.plain.hit),
      indexTokens: sum.indexTokens + job.index.tokens,
      plainTokens: sum.plainTokens + job.plain.tokens,
    }),
    { jobs: 0, indexHits: 0, plainHits: 0, indexTokens: 0, plainTokens: 0 },
  );
  for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
    if (totals[key] !== comparison.totals[key]) {
      throw new Error(`comparison totals disagree with samples: ${key}`);
    }
  }

  const families = [...grouped.keys()].sort();
  const baselineQuery = metricsForJobs(comparison.jobs);
  const baselineEqualFamily = meansOfFamilies(
    families.map((family) => grouped.get(family)!),
  );
  const baselineQueryWinner = winner(baselineQuery);
  const baselineEqualFamilyWinner = winner(baselineEqualFamily);
  return {
    baseline: {
      query: result(baselineQuery, baselineQueryWinner, comparison.jobs),
      equalFamily: result(
        baselineEqualFamily,
        baselineEqualFamilyWinner,
        comparison.jobs,
      ),
    },
    omissions: families.map((omittedFamily) => {
      const remainingFamilies = families.filter(
        (family) => family !== omittedFamily,
      );
      const remainingJobs = comparison.jobs.filter(
        (job) => familyBySample.get(job.id) !== omittedFamily,
      );
      return {
        omittedFamily,
        sampleIds: grouped
          .get(omittedFamily)!
          .map((job) => job.id)
          .sort(),
        query: result(
          metricsForJobs(remainingJobs),
          baselineQueryWinner,
          remainingJobs,
        ),
        equalFamily: result(
          meansOfFamilies(
            remainingFamilies.map((family) => grouped.get(family)!),
          ),
          baselineEqualFamilyWinner,
          remainingJobs,
        ),
      };
    }),
  };
}

function cell(value: string): string {
  return value.replace(/\r\n?|\n/g, " ").replace(/\|/g, "\\|");
}

function metricCells(metrics: Metrics | null): string {
  return metrics === null
    ? "— | — | — | —"
    : `${(metrics.indexHitRate * 100).toFixed(2)}% | ${(metrics.plainHitRate * 100).toFixed(2)}% | ${metrics.indexMeanTokens.toFixed(2)} | ${metrics.plainMeanTokens.toFixed(2)}`;
}

export function familyOmissionSensitivityMarkdown(
  report: FamilyOmissionSensitivity,
): string {
  const lines = [
    "# Search comparison: family omission sensitivity",
    "",
    "HOLD pending #186 and #83. Offline comparison using the existing top-five hit outcomes and estimated result token costs. Each family is removed in turn and the remaining data is recomputed.",
    "",
    "A winner is determined by hit rate first, then lower mean estimated tokens when hit rates tie. A full tie is reported as tied. Job IDs where the index does worse remain listed for each omission.",
    "",
    "| Weighting | Index hit rate | Plain hit rate | Index mean tokens | Plain mean tokens | Winner |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
    `| Query baseline | ${metricCells(report.baseline.query.metrics)} | ${report.baseline.query.winner} |`,
    `| Equal-family baseline | ${metricCells(report.baseline.equalFamily.metrics)} | ${report.baseline.equalFamily.winner} |`,
    "",
    "| Omitted family | Omitted sample IDs | Query metrics (index hits, plain hits, index tokens, plain tokens) | Query winner / change | Query worse IDs | Equal-family metrics (index hits, plain hits, index tokens, plain tokens) | Equal-family winner / change | Equal-family worse IDs |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of report.omissions) {
    lines.push(
      `| ${cell(row.omittedFamily)} | ${row.sampleIds.map(cell).join(", ")} | ${metricCells(row.query.metrics)} | ${row.query.winner} / ${row.query.change} | ${row.query.worseIds.map(cell).join(", ") || "—"} | ${metricCells(row.equalFamily.metrics)} | ${row.equalFamily.winner} / ${row.equalFamily.change} | ${row.equalFamily.worseIds.map(cell).join(", ") || "—"} |`,
    );
  }
  if (report.omissions.length === 0)
    lines.push("| No families | — | — | no data | — | — | no data | — |");
  lines.push(
    "",
    "No data is shown when an omission leaves no samples or families.",
    "",
  );
  return lines.join("\n");
}
