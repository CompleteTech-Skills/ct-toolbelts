import type { Comparison, JobResult } from "./index-comparison.ts";

type Means = {
  indexHitRate: number;
  plainHitRate: number;
  indexMeanTokens: number;
  plainMeanTokens: number;
};

type Family = Means & {
  family: string;
  sampleIds: string[];
  indexOnly: string[];
  plainOnly: string[];
  worse: "fewer hits" | "more tokens" | null;
};

export type QueryFamilyReport = {
  totals: Comparison["totals"];
  perQuery: Means;
  families: Family[];
  equalFamily: Means;
};

function totalsFor(jobs: readonly JobResult[]): Comparison["totals"] {
  const totals = {
    jobs: jobs.length,
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
  };
  for (const { index, plain } of jobs) {
    totals.indexHits += Number(index.hit);
    totals.plainHits += Number(plain.hit);
    totals.indexTokens += index.tokens;
    totals.plainTokens += plain.tokens;
  }
  return totals;
}

function means(totals: Comparison["totals"]): Means {
  return {
    indexHitRate: totals.indexHits / totals.jobs,
    plainHitRate: totals.plainHits / totals.jobs,
    indexMeanTokens: totals.indexTokens / totals.jobs,
    plainMeanTokens: totals.plainTokens / totals.jobs,
  };
}

function summarizeFamily(family: string, jobs: readonly JobResult[]): Family {
  const totals = totalsFor(jobs);
  // Apply compareSearches' hit-first rule to the family as a whole.
  // Both methods have the same denominator, so compare exact counts.
  let worse: Family["worse"] = null;
  if (totals.indexHits < totals.plainHits) worse = "fewer hits";
  else if (
    totals.indexHits === totals.plainHits &&
    totals.indexTokens > totals.plainTokens
  ) {
    worse = "more tokens";
  }
  return {
    family,
    sampleIds: jobs.map((job) => job.id).sort(),
    indexOnly: jobs
      .filter((job) => job.index.hit && !job.plain.hit)
      .map((job) => job.id)
      .sort(),
    plainOnly: jobs
      .filter((job) => job.plain.hit && !job.index.hit)
      .map((job) => job.id)
      .sort(),
    ...means(totals),
    worse,
  };
}

/** Give each underlying job one vote, regardless of its number of phrasings. */
export function compareQueryFamilies(
  comparison: Comparison,
  familyBySample: ReadonlyMap<string, string>,
): QueryFamilyReport {
  if (!comparison.jobs.length) throw new Error("empty comparison");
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

  const totals = totalsFor(comparison.jobs);
  for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
    if (totals[key] !== comparison.totals[key]) {
      throw new Error(`comparison totals disagree with samples: ${key}`);
    }
  }

  // A fixed order also keeps fractional sums stable when queries are shuffled.
  const families = [...grouped.keys()]
    .sort()
    .map((family) => summarizeFamily(family, grouped.get(family)!));
  function average(key: keyof Means) {
    return families.reduce((sum, row) => sum + row[key], 0) / families.length;
  }
  return {
    totals,
    perQuery: means(totals),
    families,
    equalFamily: {
      indexHitRate: average("indexHitRate"),
      plainHitRate: average("plainHitRate"),
      indexMeanTokens: average("indexMeanTokens"),
      plainMeanTokens: average("plainMeanTokens"),
    },
  };
}

function cell(value: string): string {
  return value.replace(/\r\n?|\n/g, " ").replace(/\|/g, "\\|");
}

function metrics(row: Means): string {
  return [
    `${(row.indexHitRate * 100).toFixed(2)}%`,
    `${(row.plainHitRate * 100).toFixed(2)}%`,
    row.indexMeanTokens.toFixed(2),
    row.plainMeanTokens.toFixed(2),
  ].join(" | ");
}

export function queryFamilyMarkdown(report: QueryFamilyReport): string {
  const { totals, perQuery, families, equalFamily } = report;
  const tokenGap = (row: Means) =>
    (row.indexMeanTokens - row.plainMeanTokens).toFixed(2);
  const columns =
    "Index hit rate | Plain hit rate | Index mean tokens | Plain mean tokens";
  return [
    "# Search comparison by underlying job",
    "",
    "Offline synthetic queries, held pending #186 and #83. A hit means an acceptable answer in the first five results. Estimated response tokens include misses.",
    "",
    "| Queries | Index hits | Plain hits | Index tokens | Plain tokens |",
    "| ---: | ---: | ---: | ---: | ---: |",
    `| ${totals.jobs} | ${totals.indexHits} | ${totals.plainHits} | ${totals.indexTokens} | ${totals.plainTokens} |`,
    "",
    `We average the queries in each family, then give each of the ${families.length} families equal weight.`,
    "",
    `| Weighting | ${columns} |`,
    "| --- | ---: | ---: | ---: | ---: |",
    `| Per query | ${metrics(perQuery)} |`,
    `| Equal family | ${metrics(equalFamily)} |`,
    "",
    `The mean token gap (index minus plain text) is ${tokenGap(perQuery)} per query and ${tokenGap(equalFamily)} with equal family weights.`,
    "",
    "The index does worse when it has fewer hits or, on a tie, uses more tokens.",
    "",
    `| Family | Sample IDs | ${columns} | Index-only hits | Plain-only hits | Why index did worse |`,
    "| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |",
    ...families.map(
      (row) =>
        `| ${cell(row.family)} | ${row.sampleIds.map(cell).join(", ")} | ${metrics(row)} | ${row.indexOnly.map(cell).join(", ") || "—"} | ${row.plainOnly.map(cell).join(", ") || "—"} | ${row.worse ?? "—"} |`,
    ),
    "",
  ].join("\n");
}
