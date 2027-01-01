import type {
  Comparison,
  JobResult,
} from "../../../experiments/index-comparison.ts";

export type OutcomeGroup = "bothHit" | "indexOnly" | "plainOnly" | "bothMissed";

export type Wording = JobResult["wording"];

export type GroupWordingSummary = {
  jobs: number;
  jobIds: string[];
  indexTokens: number;
  plainTokens: number;
  tokenDelta: number;
};

export type GroupBreakdown = {
  all: GroupWordingSummary;
  same: GroupWordingSummary;
  different: GroupWordingSummary;
};

export type PlainWin = {
  id: string;
  reason: "plainOnly" | "cheaperHit" | "cheaperMiss";
  wording: Wording;
  indexTokens: number;
  plainTokens: number;
  tokenDelta: number;
};

export type MissedTokenTotals = {
  indexMissedJobs: number;
  indexMissedTokens: number;
  plainMissedJobs: number;
  plainMissedTokens: number;
};

export type MissedJobCostReport = {
  groups: Record<OutcomeGroup, GroupBreakdown>;
  plainWins: PlainWin[];
  missedTokens: {
    all: MissedTokenTotals;
    same: MissedTokenTotals;
    different: MissedTokenTotals;
  };
  totals: Comparison["totals"];
  reconciled: true;
};

const OUTCOME_GROUPS: readonly OutcomeGroup[] = [
  "bothHit",
  "indexOnly",
  "plainOnly",
  "bothMissed",
];

const GROUP_LABELS: Readonly<Record<OutcomeGroup, string>> = {
  bothHit: "Both methods hit",
  indexOnly: "Only index hit",
  plainOnly: "Only plain text hit",
  bothMissed: "Both missed",
};

const WIN_REASONS: Readonly<Record<PlainWin["reason"], string>> = {
  plainOnly: GROUP_LABELS.plainOnly,
  cheaperHit: "Both hit, plain text used fewer tokens",
  cheaperMiss: "Both missed, plain text used fewer tokens",
};

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function formatJobId(id: string): string {
  // Keep the JSON literal on one line and prevent HTML from collapsing spaces.
  return JSON.stringify(id)
    .replace(
      /(?<= ) |[\u0085\u2028\u2029]/g,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    )
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\|`*_~\[\]()!]/g, "\\$&");
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function assertValidTokens(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
}

function validateComparison(comparison: Comparison): void {
  const seenIds = new Set<string>();
  for (const job of comparison.jobs) {
    if (job.id.trim().length === 0) {
      throw new Error("job id must not be blank");
    }
    if (seenIds.has(job.id)) {
      throw new Error(`repeated job id: ${job.id}`);
    }
    seenIds.add(job.id);

    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job: ${job.id}`);
    }
    assertValidTokens(job.index.tokens, `index.tokens for job ${job.id}`);
    assertValidTokens(job.plain.tokens, `plain.tokens for job ${job.id}`);
  }

  assertValidTokens(comparison.totals.jobs, "totals.jobs");
  assertValidTokens(comparison.totals.indexHits, "totals.indexHits");
  assertValidTokens(comparison.totals.plainHits, "totals.plainHits");
  assertValidTokens(comparison.totals.indexTokens, "totals.indexTokens");
  assertValidTokens(comparison.totals.plainTokens, "totals.plainTokens");
}

function classifyJob(job: JobResult): OutcomeGroup {
  if (job.index.hit && job.plain.hit) return "bothHit";
  if (job.index.hit) return "indexOnly";
  if (job.plain.hit) return "plainOnly";
  return "bothMissed";
}

function summarizeGroup(jobs: readonly JobResult[]): GroupWordingSummary {
  const sorted = [...jobs].sort((a, b) => compareIds(a.id, b.id));
  let indexTokens = 0;
  let plainTokens = 0;
  for (const job of sorted) {
    indexTokens += job.index.tokens;
    plainTokens += job.plain.tokens;
  }
  return {
    jobs: sorted.length,
    jobIds: sorted.map((job) => job.id),
    indexTokens,
    plainTokens,
    tokenDelta: indexTokens - plainTokens,
  };
}

function buildGroupBreakdown(jobs: readonly JobResult[]): GroupBreakdown {
  return {
    all: summarizeGroup(jobs),
    same: summarizeGroup(jobs.filter((job) => job.wording === "same")),
    different: summarizeGroup(
      jobs.filter((job) => job.wording === "different"),
    ),
  };
}

function summarizeMissedTokens(jobs: readonly JobResult[]): MissedTokenTotals {
  let indexMissedJobs = 0;
  let indexMissedTokens = 0;
  let plainMissedJobs = 0;
  let plainMissedTokens = 0;
  for (const job of jobs) {
    if (!job.index.hit) {
      indexMissedJobs += 1;
      indexMissedTokens += job.index.tokens;
    }
    if (!job.plain.hit) {
      plainMissedJobs += 1;
      plainMissedTokens += job.plain.tokens;
    }
  }
  return {
    indexMissedJobs,
    indexMissedTokens,
    plainMissedJobs,
    plainMissedTokens,
  };
}

function reconcileTotals(
  groups: Record<OutcomeGroup, GroupBreakdown>,
  expected: Comparison["totals"],
): Comparison["totals"] {
  const computed: Comparison["totals"] = {
    jobs:
      groups.bothHit.all.jobs +
      groups.indexOnly.all.jobs +
      groups.plainOnly.all.jobs +
      groups.bothMissed.all.jobs,
    indexHits: groups.bothHit.all.jobs + groups.indexOnly.all.jobs,
    plainHits: groups.bothHit.all.jobs + groups.plainOnly.all.jobs,
    indexTokens:
      groups.bothHit.all.indexTokens +
      groups.indexOnly.all.indexTokens +
      groups.plainOnly.all.indexTokens +
      groups.bothMissed.all.indexTokens,
    plainTokens:
      groups.bothHit.all.plainTokens +
      groups.indexOnly.all.plainTokens +
      groups.plainOnly.all.plainTokens +
      groups.bothMissed.all.plainTokens,
  };

  const mismatches: string[] = [];
  for (const key of [
    "jobs",
    "indexHits",
    "plainHits",
    "indexTokens",
    "plainTokens",
  ] as const) {
    if (computed[key] !== expected[key]) {
      mismatches.push(`${key}: computed ${computed[key]} != ${expected[key]}`);
    }
  }

  if (mismatches.length > 0) {
    throw new Error(
      `comparison totals do not reconcile: ${mismatches.join(", ")}`,
    );
  }

  return computed;
}

/**
 * Break down a completed `compareSearches` result by hit outcome and wording,
 * surfacing context spent on missed searches and reconciling totals against
 * the original report.
 */
export function analyzeMissedJobCosts(
  comparison: Comparison,
): MissedJobCostReport {
  validateComparison(comparison);

  const buckets: Record<OutcomeGroup, JobResult[]> = {
    bothHit: [],
    indexOnly: [],
    plainOnly: [],
    bothMissed: [],
  };

  for (const job of comparison.jobs) {
    buckets[classifyJob(job)].push(job);
  }

  const groups: Record<OutcomeGroup, GroupBreakdown> = {
    bothHit: buildGroupBreakdown(buckets.bothHit),
    indexOnly: buildGroupBreakdown(buckets.indexOnly),
    plainOnly: buildGroupBreakdown(buckets.plainOnly),
    bothMissed: buildGroupBreakdown(buckets.bothMissed),
  };

  const plainWins: PlainWin[] = comparison.jobs
    .filter((job) => job.worse)
    .sort((a, b) => compareIds(a.id, b.id))
    .map((job) => ({
      id: job.id,
      reason:
        job.plain.hit !== job.index.hit
          ? "plainOnly"
          : job.plain.hit
            ? "cheaperHit"
            : "cheaperMiss",
      wording: job.wording,
      indexTokens: job.index.tokens,
      plainTokens: job.plain.tokens,
      tokenDelta: job.index.tokens - job.plain.tokens,
    }));

  const totals = reconcileTotals(groups, comparison.totals);

  return {
    groups,
    plainWins,
    missedTokens: {
      all: summarizeMissedTokens(comparison.jobs),
      same: summarizeMissedTokens(
        comparison.jobs.filter((job) => job.wording === "same"),
      ),
      different: summarizeMissedTokens(
        comparison.jobs.filter((job) => job.wording === "different"),
      ),
    },
    totals,
    reconciled: true,
  };
}

export function missedJobCostMarkdown(report: MissedJobCostReport): string {
  const lines: string[] = [
    "# Search cost of missed jobs",
    "",
    "Token delta is index minus plain. Negative values mean the index used fewer estimated tokens.",
    "",
    "## Outcome breakdown",
    "",
    "| Group | Wording | Jobs | Index tokens | Plain tokens | Token delta | Job IDs |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- |",
  ];

  for (const group of OUTCOME_GROUPS) {
    const label = GROUP_LABELS[group];
    for (const wording of ["same", "different", "all"] as const) {
      const summary = report.groups[group][wording];
      const ids =
        summary.jobIds.length === 0
          ? "—"
          : summary.jobIds.map(formatJobId).join(", ");
      lines.push(
        `| ${label} | ${wording} | ${summary.jobs} | ${summary.indexTokens} | ${summary.plainTokens} | ${signed(summary.tokenDelta)} | ${ids} |`,
      );
    }
  }

  lines.push(
    "",
    "## Context spent on missed searches",
    "",
    "| Wording | Index misses | Index missed tokens | Plain misses | Plain missed tokens |",
    "| --- | ---: | ---: | ---: | ---: |",
  );
  for (const wording of ["same", "different", "all"] as const) {
    const missed = report.missedTokens[wording];
    lines.push(
      `| ${wording} | ${missed.indexMissedJobs} | ${missed.indexMissedTokens} | ${missed.plainMissedJobs} | ${missed.plainMissedTokens} |`,
    );
  }

  lines.push("", "## Jobs where plain text wins", "");
  if (report.plainWins.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Job | Wording | Index tokens | Plain tokens | Token delta | Reason |",
      "| --- | --- | ---: | ---: | ---: | --- |",
    );
    for (const win of report.plainWins) {
      lines.push(
        `| ${formatJobId(win.id)} | ${win.wording} | ${win.indexTokens} | ${win.plainTokens} | ${signed(win.tokenDelta)} | ${WIN_REASONS[win.reason]} |`,
      );
    }
  }

  lines.push(
    "",
    "## Reconciled totals",
    "",
    `Jobs: ${report.totals.jobs}, Index hits: ${report.totals.indexHits}, Plain hits: ${report.totals.plainHits}, Index tokens: ${report.totals.indexTokens}, Plain tokens: ${report.totals.plainTokens} (reconciled: ${report.reconciled ? "yes" : "no"})`,
  );

  return `${lines.join("\n")}\n`;
}
