import type { JobResult } from "./index-comparison.ts";

type Differences = {
  jobs: number;
  hitDelta: number;
  estimatedTokenDelta: number;
};

type DirectionChange =
  "unchanged" | "reversed" | "became tied" | "untied" | "no jobs";

type Group = {
  baseline: Differences;
  omissions: {
    omitted: JobResult;
    remaining: Differences;
    hitChange: DirectionChange;
    tokenChange: DirectionChange;
  }[];
};

export type PairedSearchOutcomes = Record<"all" | JobResult["wording"], Group>;

function directionChange(before: number, after: number): DirectionChange {
  if (Math.sign(before) === Math.sign(after)) return "unchanged";
  if (after === 0) return "became tied";
  if (before === 0) return "untied";
  return "reversed";
}

function analyzeGroup(jobs: readonly JobResult[]): Group {
  const pairs = jobs.map((job) => ({
    job,
    hits: Number(job.index.hit) - Number(job.plain.hit),
    tokens: job.index.tokens - job.plain.tokens,
  }));
  const baseline = { jobs: jobs.length, hitDelta: 0, estimatedTokenDelta: 0 };
  for (const pair of pairs) {
    baseline.hitDelta += pair.hits;
    baseline.estimatedTokenDelta += pair.tokens;
  }

  // Subtract each paired contribution once, keeping the other jobs fixed.
  const omissions = pairs.map(({ job, hits, tokens }) => {
    const remaining = {
      jobs: baseline.jobs - 1,
      hitDelta: baseline.hitDelta - hits,
      estimatedTokenDelta: baseline.estimatedTokenDelta - tokens,
    };
    return {
      omitted: job,
      remaining,
      hitChange:
        remaining.jobs === 0
          ? "no jobs"
          : directionChange(baseline.hitDelta, remaining.hitDelta),
      tokenChange:
        remaining.jobs === 0
          ? "no jobs"
          : directionChange(
              baseline.estimatedTokenDelta,
              remaining.estimatedTokenDelta,
            ),
    };
  });
  return { baseline, omissions };
}

/**
 * Use the jobs from a completed compareSearches call. Both differences sum
 * index minus plain. Each wording group has its own baseline.
 */
export function pairedSearchOutcomes(
  jobs: readonly JobResult[],
): PairedSearchOutcomes {
  return {
    all: analyzeGroup(jobs),
    same: analyzeGroup(jobs.filter((job) => job.wording === "same")),
    different: analyzeGroup(jobs.filter((job) => job.wording === "different")),
  };
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function regression(job: JobResult): string {
  if (!job.worse) return "—";
  return job.plain.hit && !job.index.hit
    ? "plain hit, index missed"
    : "more tokens";
}

export function pairedOutcomesMarkdown(report: PairedSearchOutcomes): string {
  const lines = [
    "# Leave-one-job-out search comparison",
    "",
    "Differences are index minus plain for the remaining jobs. Positive values mean more top-five hits or more estimated tokens for the index.",
    "Changes show whether removing a job reverses the lead, creates a tie or breaks one. Regressions refer to the omitted job.",
    "These results describe only the supplied jobs.",
  ];
  for (const [heading, { baseline, omissions }] of [
    ["All jobs", report.all],
    ["Same wording", report.same],
    ["Different wording", report.different],
  ] as const) {
    lines.push("", `## ${heading}`, "");
    if (baseline.jobs === 0) {
      lines.push("No jobs.");
      continue;
    }
    lines.push(
      "| Omitted job | Wording | Index regression | Jobs left | Hit difference | Hit change | Estimated token difference | Token change |",
      "| --- | --- | --- | ---: | ---: | --- | ---: | --- |",
      `| None | — | — | ${baseline.jobs} | ${signed(baseline.hitDelta)} | — | ${signed(baseline.estimatedTokenDelta)} | — |`,
    );
    for (const { omitted, remaining, hitChange, tokenChange } of omissions) {
      const id = omitted.id.replace(/\|/g, "\\|").replace(/\r\n?|\n/g, " ");
      lines.push(
        `| ${id} | ${omitted.wording} | ${regression(omitted)} | ${remaining.jobs} | ${signed(remaining.hitDelta)} | ${hitChange} | ${signed(remaining.estimatedTokenDelta)} | ${tokenChange} |`,
      );
    }
  }
  return lines.join("\n") + "\n";
}
