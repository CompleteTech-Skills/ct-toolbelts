import type { SampleJob } from "../../../experiments/index-comparison.ts";
import { estimateItemSize } from "./item-size.ts";

export const TOP_FIVE_LIMIT = 5;

export type MissedAnswerOutcome =
  "top-five-hit" | "found-past-five" | "incomplete-trace" | "confirmed-miss";

export type SuppliedMethodTrace = {
  /** Ordered result IDs supplied by the caller (may extend beyond 5). */
  ids: readonly string[];
  /** Result text used to preserve the original top-five token estimate. */
  text: string;
  /**
   * Set to true when the supplied ordered results ended early (truncated)
   * before exhausting candidates. Defaults to false (confirmed end of list).
   */
  truncated?: boolean;
};

export type SuppliedJobTraces = {
  index: SuppliedMethodTrace;
  plain: SuppliedMethodTrace;
};

export type MethodRankExplanation = {
  /** Original top-five hit metric. */
  hit: boolean;
  /** Original estimated token count from trace.text. */
  tokens: number;
  outcome: MissedAnswerOutcome;
  /** First acceptable 1-based rank anywhere in the supplied IDs, or null if absent. */
  firstAcceptableRank: number | null;
  /** First acceptable 1-based rank strictly past 5, or null otherwise. */
  firstRankPastFive: number | null;
  /**
   * Additional results past the top five needed to reach the first acceptable
   * answer: 0 for a top-five hit, (rank - 5) for found-past-five, or null when
   * no acceptable answer appeared in the supplied results.
   */
  additionalResultsNeeded: number | null;
  /** Number of ordered result IDs supplied for this method. */
  suppliedCount: number;
  /** True when the supplied result list ended before any acceptable answer appeared. */
  endedBeforeAnswer: boolean;
  /** Whether the caller flagged this trace as truncated. */
  truncated: boolean;
};

export type JobMissedAnswerReport = {
  id: string;
  wording: SampleJob["wording"];
  index: MethodRankExplanation;
  plain: MethodRankExplanation;
  /** Preserved original comparison rule: plain hit while index missed, or tied hit with more tokens. */
  worse: boolean;
};

export type MethodMissedAnswerTotals = {
  topFiveHits: number;
  foundPastFive: number;
  incompleteTraces: number;
  confirmedMisses: number;
  totalAdditionalResultsKnown: number;
  maxAdditionalResultsKnown: number | null;
};

export type MissedAnswerRankReport = {
  jobs: JobMissedAnswerReport[];
  totals: {
    jobs: number;
    indexHits: number;
    plainHits: number;
    indexTokens: number;
    plainTokens: number;
  };
  breakdown: {
    index: MethodMissedAnswerTotals;
    plain: MethodMissedAnswerTotals;
  };
  indexWorseJobIds: string[];
};

function validateRightIds(
  rightIds: readonly string[],
  label: string,
): Set<string> {
  if (!Array.isArray(rightIds) || rightIds.length === 0) {
    throw new Error(`empty rightIds for ${label}`);
  }
  const set = new Set<string>();
  for (const id of rightIds) {
    if (typeof id !== "string" || id.length === 0) {
      throw new TypeError(`invalid acceptable id for ${label}`);
    }
    set.add(id);
  }
  return set;
}

function validateTrace(trace: unknown, label: string): SuppliedMethodTrace {
  if (trace === null || typeof trace !== "object" || Array.isArray(trace)) {
    throw new TypeError(`${label} must be an object`);
  }
  const candidate = trace as Record<string, unknown>;
  if (!Array.isArray(candidate.ids)) {
    throw new TypeError(`${label}.ids must be an array`);
  }
  for (const id of candidate.ids) {
    if (typeof id !== "string") {
      throw new TypeError(`${label}.ids must contain only strings`);
    }
  }
  if (typeof candidate.text !== "string") {
    throw new TypeError(`${label}.text must be a string`);
  }
  if (
    candidate.truncated !== undefined &&
    typeof candidate.truncated !== "boolean"
  ) {
    throw new TypeError(`${label}.truncated must be a boolean when provided`);
  }
  return {
    ids: candidate.ids,
    text: candidate.text,
    truncated: candidate.truncated,
  };
}

function measureWithSet(
  trace: SuppliedMethodTrace,
  acceptable: ReadonlySet<string>,
): MethodRankExplanation {
  const truncated = trace.truncated === true;
  const tokens = estimateItemSize(trace.text);
  const suppliedCount = trace.ids.length;

  // Duplicate IDs occupy positions just as they do in displayed result lists.
  let firstAcceptableRank: number | null = null;
  for (let i = 0; i < trace.ids.length; i++) {
    if (acceptable.has(trace.ids[i]!)) {
      firstAcceptableRank = i + 1;
      break;
    }
  }

  if (firstAcceptableRank !== null && firstAcceptableRank <= TOP_FIVE_LIMIT) {
    return {
      hit: true,
      tokens,
      outcome: "top-five-hit",
      firstAcceptableRank,
      firstRankPastFive: null,
      additionalResultsNeeded: 0,
      suppliedCount,
      endedBeforeAnswer: false,
      truncated,
    };
  }

  if (firstAcceptableRank !== null) {
    return {
      hit: false,
      tokens,
      outcome: "found-past-five",
      firstAcceptableRank,
      firstRankPastFive: firstAcceptableRank,
      additionalResultsNeeded: firstAcceptableRank - TOP_FIVE_LIMIT,
      suppliedCount,
      endedBeforeAnswer: false,
      truncated,
    };
  }

  return {
    hit: false,
    tokens,
    outcome: truncated ? "incomplete-trace" : "confirmed-miss",
    firstAcceptableRank: null,
    firstRankPastFive: null,
    additionalResultsNeeded: null,
    suppliedCount,
    endedBeforeAnswer: true,
    truncated,
  };
}

/** Measure first acceptable rank and extra results needed past five for one supplied trace. */
export function measureMethodMissedRank(
  trace: SuppliedMethodTrace,
  rightIds: readonly string[],
): MethodRankExplanation {
  const validatedTrace = validateTrace(trace, "trace");
  const acceptable = validateRightIds(rightIds, "trace");
  return measureWithSet(validatedTrace, acceptable);
}

function emptyMethodTotals(): MethodMissedAnswerTotals {
  return {
    topFiveHits: 0,
    foundPastFive: 0,
    incompleteTraces: 0,
    confirmedMisses: 0,
    totalAdditionalResultsKnown: 0,
    maxAdditionalResultsKnown: null,
  };
}

function recordMethodTotal(
  totals: MethodMissedAnswerTotals,
  result: MethodRankExplanation,
): void {
  if (result.outcome === "top-five-hit") {
    totals.topFiveHits += 1;
  } else if (result.outcome === "found-past-five") {
    totals.foundPastFive += 1;
    const extra = result.additionalResultsNeeded!;
    totals.totalAdditionalResultsKnown += extra;
    if (
      totals.maxAdditionalResultsKnown === null ||
      extra > totals.maxAdditionalResultsKnown
    ) {
      totals.maxAdditionalResultsKnown = extra;
    }
  } else if (result.outcome === "incomplete-trace") {
    totals.incompleteTraces += 1;
  } else {
    totals.confirmedMisses += 1;
  }
}

/**
 * Explain top-five misses for existing comparison jobs using supplied ordered
 * result IDs for both index and plain text searches. No live searches or model
 * calls are performed, and original top-five metrics and token estimates are preserved.
 */
export function explainMissedAnswerRanks(
  jobs: readonly SampleJob[],
  traces: Readonly<Record<string, SuppliedJobTraces>>,
): MissedAnswerRankReport {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error("jobs must not be empty");
  }
  if (traces === null || typeof traces !== "object" || Array.isArray(traces)) {
    throw new TypeError("traces must be an object");
  }

  const seenIds = new Set<string>();
  const validatedJobs: {
    id: string;
    wording: SampleJob["wording"];
    acceptable: Set<string>;
    indexTrace: SuppliedMethodTrace;
    plainTrace: SuppliedMethodTrace;
  }[] = [];

  for (const job of jobs) {
    if (typeof job.id !== "string" || job.id.trim().length === 0) {
      throw new Error("job id must not be blank");
    }
    if (seenIds.has(job.id)) {
      throw new Error(`repeated job id: ${job.id}`);
    }
    seenIds.add(job.id);

    if (typeof job.query !== "string" || job.query.trim().length === 0) {
      throw new Error(`blank query for job: ${job.id}`);
    }
    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job: ${job.id}`);
    }
    const acceptable = validateRightIds(job.rightIds, `job: ${job.id}`);

    if (!Object.hasOwn(traces, job.id)) {
      throw new Error(`missing traces for job: ${job.id}`);
    }
    const pair = traces[job.id];
    if (pair === null || typeof pair !== "object" || Array.isArray(pair)) {
      throw new TypeError(`traces for job ${job.id} must be an object`);
    }
    const indexTrace = validateTrace(pair.index, `${job.id}.index`);
    const plainTrace = validateTrace(pair.plain, `${job.id}.plain`);

    validatedJobs.push({
      id: job.id,
      wording: job.wording,
      acceptable,
      indexTrace,
      plainTrace,
    });
  }

  const results: JobMissedAnswerReport[] = [];
  const breakdown = {
    index: emptyMethodTotals(),
    plain: emptyMethodTotals(),
  };
  let indexHits = 0;
  let plainHits = 0;
  let indexTokens = 0;
  let plainTokens = 0;
  const indexWorseJobIds: string[] = [];

  for (const entry of validatedJobs) {
    const index = measureWithSet(entry.indexTrace, entry.acceptable);
    const plain = measureWithSet(entry.plainTrace, entry.acceptable);
    const worse =
      (plain.hit && !index.hit) ||
      (plain.hit === index.hit && index.tokens > plain.tokens);

    if (index.hit) indexHits += 1;
    if (plain.hit) plainHits += 1;
    indexTokens += index.tokens;
    plainTokens += plain.tokens;
    if (worse) indexWorseJobIds.push(entry.id);

    recordMethodTotal(breakdown.index, index);
    recordMethodTotal(breakdown.plain, plain);

    results.push({
      id: entry.id,
      wording: entry.wording,
      index,
      plain,
      worse,
    });
  }

  return {
    jobs: results,
    totals: {
      jobs: results.length,
      indexHits,
      plainHits,
      indexTokens,
      plainTokens,
    },
    breakdown,
    indexWorseJobIds,
  };
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
}

function numberOrDash(value: number | null): string {
  return value === null ? "—" : String(value);
}

export function missedAnswerRanksMarkdown(
  report: MissedAnswerRankReport,
): string {
  const methods = ["index", "plain"] as const;
  const lines = [
    "# Missed answer rank comparison",
    "",
    "HOLD pending #186, #83. Explains top-five misses using supplied ordered result IDs for both methods without live searches or model calls. Original top-five hits and estimated tokens are preserved.",
    "",
    "| Job | Wording | Method | Top-5 hit | Tokens | Outcome | First rank > 5 | Additional results | Ended before answer | Worse |",
    "| --- | --- | --- | --- | ---: | --- | ---: | ---: | --- | --- |",
  ];

  for (const job of report.jobs) {
    for (const method of methods) {
      const row = job[method];
      lines.push(
        `| ${escapeCell(job.id)} | ${job.wording} | ${method} | ${row.hit ? "yes" : "no"} | ${row.tokens} | ${row.outcome} | ${numberOrDash(row.firstRankPastFive)} | ${numberOrDash(row.additionalResultsNeeded)} | ${row.endedBeforeAnswer ? "yes" : "no"} | ${job.worse ? "yes" : "no"} |`,
      );
    }
  }

  lines.push(
    "",
    "## Original top-five totals",
    "",
    "| Jobs | Index hits | Plain hits | Index tokens | Plain tokens |",
    "| ---: | ---: | ---: | ---: | ---: |",
    `| ${report.totals.jobs} | ${report.totals.indexHits} | ${report.totals.plainHits} | ${report.totals.indexTokens} | ${report.totals.plainTokens} |`,
    "",
    "## Miss breakdown",
    "",
    "| Method | Top-5 hits | Found past five | Incomplete traces | Confirmed misses | Total extra results (known) | Max extra results (known) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const method of methods) {
    const totals = report.breakdown[method];
    lines.push(
      `| ${method} | ${totals.topFiveHits} | ${totals.foundPastFive} | ${totals.incompleteTraces} | ${totals.confirmedMisses} | ${totals.totalAdditionalResultsKnown} | ${numberOrDash(totals.maxAdditionalResultsKnown)} |`,
    );
  }

  const incomplete: string[] = [];
  const confirmed: string[] = [];
  for (const job of report.jobs) {
    for (const method of methods) {
      const row = job[method];
      if (row.outcome === "incomplete-trace") {
        incomplete.push(
          `- ${escapeCell(job.id)} (${method}, ${job.wording}): supplied ${row.suppliedCount} result(s) before truncation`,
        );
      } else if (row.outcome === "confirmed-miss") {
        confirmed.push(
          `- ${escapeCell(job.id)} (${method}, ${job.wording}): supplied ${row.suppliedCount} result(s), none acceptable`,
        );
      }
    }
  }

  lines.push("", "## Incomplete traces", "");
  lines.push(...(incomplete.length > 0 ? incomplete : ["None"]));

  lines.push("", "## Confirmed misses", "");
  lines.push(...(confirmed.length > 0 ? confirmed : ["None"]));

  lines.push("", "## Where the index did worse", "");
  lines.push(
    ...(report.indexWorseJobIds.length > 0
      ? report.indexWorseJobIds.map((id) => `- ${escapeCell(id)}`)
      : ["None"]),
  );

  return `${lines.join("\n")}\n`;
}
