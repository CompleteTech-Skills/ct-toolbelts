import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import type { Comparison, SampleJob } from "./index-comparison.ts";

export type ResultKind = "skill" | "belt" | "tool" | "mixed" | "unresolved";

export type KindTotals = {
  jobs: number;
  indexHits: number;
  plainHits: number;
  indexTokens: number;
  plainTokens: number;
};

export type KindGroup = {
  kind: ResultKind;
  totals: KindTotals;
  jobs: string[];
  plainOnlyJobs: string[];
  unresolvedReferences: { jobId: string; rightId: string }[];
};

export type KindBreakdown = {
  groups: KindGroup[];
  totals: KindTotals;
  plainOnlyJobs: string[];
};

const KINDS: readonly ResultKind[] = [
  "skill",
  "belt",
  "tool",
  "mixed",
  "unresolved",
];

function emptyTotals(): KindTotals {
  return {
    jobs: 0,
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
  };
}

function addResult(totals: KindTotals, result: Comparison["jobs"][number]) {
  totals.jobs += 1;
  if (result.index.hit) totals.indexHits += 1;
  if (result.plain.hit) totals.plainHits += 1;
  totals.indexTokens += result.index.tokens;
  totals.plainTokens += result.plain.tokens;
}

export function breakdownByResultKind(
  comparison: Comparison,
  jobs: readonly SampleJob[],
  entries: readonly IndexEntry[],
): KindBreakdown {
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const resultById = new Map(
    comparison.jobs.map((result) => [result.id, result]),
  );
  if (
    jobById.size !== jobs.length ||
    resultById.size !== comparison.jobs.length
  ) {
    throw new Error("job and comparison identifiers must be unique");
  }
  if (jobs.length !== comparison.jobs.length) {
    throw new Error(
      "jobs and comparison results must contain the same identifiers",
    );
  }

  const groups = new Map<ResultKind, KindGroup>(
    KINDS.map((kind) => [
      kind,
      {
        kind,
        totals: emptyTotals(),
        jobs: [],
        plainOnlyJobs: [],
        unresolvedReferences: [],
      },
    ]),
  );
  const totals = emptyTotals();
  const plainOnlyJobs: string[] = [];

  for (const job of jobs) {
    const result = resultById.get(job.id);
    if (result === undefined) {
      throw new Error(`missing comparison result for job: ${job.id}`);
    }
    const kinds = new Set<string>();
    const unresolved = job.rightIds.filter((id) => {
      const entry = entryById.get(id);
      if (entry === undefined) return true;
      kinds.add(entry.kind.value);
      return false;
    });
    const kind: ResultKind =
      unresolved.length > 0
        ? "unresolved"
        : kinds.size === 1
          ? (kinds.values().next().value as "skill" | "belt" | "tool")
          : "mixed";
    const group = groups.get(kind)!;
    group.jobs.push(job.id);
    addResult(group.totals, result);
    addResult(totals, result);
    if (result.plain.hit && !result.index.hit) {
      group.plainOnlyJobs.push(job.id);
      plainOnlyJobs.push(job.id);
    }
    for (const rightId of unresolved) {
      group.unresolvedReferences.push({ jobId: job.id, rightId });
    }
  }

  if (
    totals.jobs !== comparison.totals.jobs ||
    totals.indexHits !== comparison.totals.indexHits ||
    totals.plainHits !== comparison.totals.plainHits ||
    totals.indexTokens !== comparison.totals.indexTokens ||
    totals.plainTokens !== comparison.totals.plainTokens
  ) {
    throw new Error("kind breakdown does not reconcile with comparison totals");
  }

  return { groups: [...groups.values()], totals, plainOnlyJobs };
}

export function kindBreakdownMarkdown(breakdown: KindBreakdown): string {
  const lines = [
    "# Search comparison by expected result kind",
    "",
    "Hits use the existing first-five comparison outcomes; token counts use the existing estimates.",
    "",
    "| Kind | Jobs | Index hits | Plain hits | Index tokens | Plain tokens | Plain-only successes |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const group of breakdown.groups) {
    lines.push(
      `| ${group.kind} | ${group.totals.jobs} | ${group.totals.indexHits} | ${group.totals.plainHits} | ${group.totals.indexTokens} | ${group.totals.plainTokens} | ${group.plainOnlyJobs.length ? group.plainOnlyJobs.join(", ") : "none"} |`,
    );
  }
  lines.push(
    `| all | ${breakdown.totals.jobs} | ${breakdown.totals.indexHits} | ${breakdown.totals.plainHits} | ${breakdown.totals.indexTokens} | ${breakdown.totals.plainTokens} | ${breakdown.plainOnlyJobs.length ? breakdown.plainOnlyJobs.join(", ") : "none"} |`,
    "",
    "## Unresolved rightIds",
    "",
  );
  const unresolved = breakdown.groups.flatMap((group) =>
    group.unresolvedReferences.map(({ jobId, rightId }) => ({
      jobId,
      rightId,
    })),
  );
  if (unresolved.length === 0) {
    lines.push("None");
  } else {
    for (const { jobId, rightId } of unresolved) {
      lines.push(`- ${jobId}: ${rightId}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
