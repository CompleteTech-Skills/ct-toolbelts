import {
  comparePairedSearches,
  type PairedSearch,
  type PairedSearchJob,
  type PairedSearchReport,
  type PairedSearchResult,
} from "./paired-search-report.ts";

export type RewordingMethod = "index" | "plain";

export type RewordingOutcome = "first-try-hit" | "recovered" | "remaining-miss";

export type RewordingMethodResult = {
  outcome: RewordingOutcome;
  eventualHit: boolean;
  queriesUsed: 1 | 2;
  secondQueryNeeded: boolean;
  firstTryTokens: number;
  paraphraseTokensAdded: number;
  totalTokens: number;
};

export type RewordingPairResult = {
  pairId: string;
  acceptableIds: string[];
  index: RewordingMethodResult;
  plain: RewordingMethodResult;
  indexNeededExtraQuery: boolean;
  indexSpentMoreTokensSameOutcome: boolean;
  queryDelta: number;
  tokenDelta: number;
};

export type IncompleteRewordingPair = {
  pairId: string;
  missing: "original" | "paraphrase" | "both";
};

export type RewordingMethodTotals = {
  pairedCount: number;
  firstTryHits: number;
  recovered: number;
  remainingMisses: number;
  eventualHits: number;
  queriesUsed: number;
  secondQueriesUsed: number;
  firstTryTokens: number;
  paraphraseTokensAdded: number;
  totalTokens: number;
};

export type RewordingCostReport = {
  pairedCount: number;
  incompleteCount: number;
  pairs: RewordingPairResult[];
  incompletePairs: IncompleteRewordingPair[];
  indexExtraQueryPairIds: string[];
  indexMoreTokensSameOutcomePairIds: string[];
  totals: Record<RewordingMethod, RewordingMethodTotals>;
};

const TOP_FIVE = 5;

function validateTokens(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function validateReport(report: PairedSearchReport): void {
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    throw new TypeError("report must be an object");
  }
  if (!Array.isArray(report.pairs)) {
    throw new TypeError("report.pairs must be an array");
  }

  const seenIds = new Set<string>();
  for (const pair of report.pairs) {
    if (pair === null || typeof pair !== "object" || Array.isArray(pair)) {
      throw new TypeError("each pair must be an object");
    }
    if (typeof pair.pairId !== "string" || pair.pairId.trim().length === 0) {
      throw new Error("pairId must not be blank");
    }
    if (seenIds.has(pair.pairId)) {
      throw new Error(`repeated pairId: ${pair.pairId}`);
    }
    seenIds.add(pair.pairId);
    if (
      !Array.isArray(pair.acceptableIds) ||
      pair.acceptableIds.length === 0 ||
      pair.acceptableIds.some(
        (id: unknown) => typeof id !== "string" || id.trim().length === 0,
      )
    ) {
      throw new Error(`empty acceptableIds for pair: ${pair.pairId}`);
    }
    if (pair.original !== undefined) {
      for (const method of ["index", "plain"] as const) {
        const entry = pair.original[method];
        if (!entry || !Array.isArray(entry.ids)) {
          throw new TypeError(
            `invalid original.${method} result for pair: ${pair.pairId}`,
          );
        }
        validateTokens(
          entry.tokens,
          `${pair.pairId}.original.${method}.tokens`,
        );
      }
    }
    if (pair.paraphrase !== undefined) {
      for (const method of ["index", "plain"] as const) {
        const entry = pair.paraphrase[method];
        if (!entry || !Array.isArray(entry.ids)) {
          throw new TypeError(
            `invalid paraphrase.${method} result for pair: ${pair.pairId}`,
          );
        }
        validateTokens(
          entry.tokens,
          `${pair.pairId}.paraphrase.${method}.tokens`,
        );
      }
    }
  }
}

function hitsTopFive(
  ids: readonly string[],
  acceptable: ReadonlySet<string>,
): boolean {
  return ids.slice(0, TOP_FIVE).some((id) => acceptable.has(id));
}

function evaluateMethod(
  pair: PairedSearchResult,
  method: RewordingMethod,
  acceptable: ReadonlySet<string>,
): RewordingMethodResult {
  const original = pair.original![method];
  const paraphrase = pair.paraphrase![method];
  const firstHit = hitsTopFive(original.ids, acceptable);

  if (firstHit) {
    return {
      outcome: "first-try-hit",
      eventualHit: true,
      queriesUsed: 1,
      secondQueryNeeded: false,
      firstTryTokens: original.tokens,
      paraphraseTokensAdded: 0,
      totalTokens: original.tokens,
    };
  }

  const secondHit = hitsTopFive(paraphrase.ids, acceptable);
  return {
    outcome: secondHit ? "recovered" : "remaining-miss",
    eventualHit: secondHit,
    queriesUsed: 2,
    secondQueryNeeded: true,
    firstTryTokens: original.tokens,
    paraphraseTokensAdded: paraphrase.tokens,
    totalTokens: original.tokens + paraphrase.tokens,
  };
}

function emptyTotals(pairedCount: number): RewordingMethodTotals {
  return {
    pairedCount,
    firstTryHits: 0,
    recovered: 0,
    remainingMisses: 0,
    eventualHits: 0,
    queriesUsed: 0,
    secondQueriesUsed: 0,
    firstTryTokens: 0,
    paraphraseTokensAdded: 0,
    totalTokens: 0,
  };
}

function accumulate(
  totals: RewordingMethodTotals,
  result: RewordingMethodResult,
): void {
  if (result.outcome === "first-try-hit") totals.firstTryHits += 1;
  else if (result.outcome === "recovered") totals.recovered += 1;
  else totals.remainingMisses += 1;

  if (result.eventualHit) totals.eventualHits += 1;
  totals.queriesUsed += result.queriesUsed;
  if (result.secondQueryNeeded) totals.secondQueriesUsed += 1;
  totals.firstTryTokens += result.firstTryTokens;
  totals.paraphraseTokensAdded += result.paraphraseTokensAdded;
  totals.totalTokens += result.totalTokens;
}

/**
 * Analyze an existing paired search report by trying the paraphrase wording
 * only after the original wording misses the top five results.
 * Incomplete pairs stay visible and are excluded from the paired denominator.
 */
export function analyzeRewordingCost(
  report: PairedSearchReport,
): RewordingCostReport {
  validateReport(report);

  const pairs: RewordingPairResult[] = [];
  const incompletePairs: IncompleteRewordingPair[] = [];

  for (const pair of report.pairs) {
    if (!pair.original || !pair.paraphrase) {
      const missing: IncompleteRewordingPair["missing"] =
        !pair.original && !pair.paraphrase
          ? "both"
          : !pair.original
            ? "original"
            : "paraphrase";
      incompletePairs.push({ pairId: pair.pairId, missing });
      continue;
    }

    const acceptable = new Set(pair.acceptableIds);
    const index = evaluateMethod(pair, "index", acceptable);
    const plain = evaluateMethod(pair, "plain", acceptable);
    const indexNeededExtraQuery = index.queriesUsed > plain.queriesUsed;
    const indexSpentMoreTokensSameOutcome =
      index.eventualHit === plain.eventualHit &&
      index.totalTokens > plain.totalTokens;

    pairs.push({
      pairId: pair.pairId,
      acceptableIds: [...new Set(pair.acceptableIds)].sort(),
      index,
      plain,
      indexNeededExtraQuery,
      indexSpentMoreTokensSameOutcome,
      queryDelta: index.queriesUsed - plain.queriesUsed,
      tokenDelta: index.totalTokens - plain.totalTokens,
    });
  }

  const indexTotals = emptyTotals(pairs.length);
  const plainTotals = emptyTotals(pairs.length);
  for (const pair of pairs) {
    accumulate(indexTotals, pair.index);
    accumulate(plainTotals, pair.plain);
  }

  return {
    pairedCount: pairs.length,
    incompleteCount: incompletePairs.length,
    pairs,
    incompletePairs,
    indexExtraQueryPairIds: pairs
      .filter((pair) => pair.indexNeededExtraQuery)
      .map((pair) => pair.pairId),
    indexMoreTokensSameOutcomePairIds: pairs
      .filter((pair) => pair.indexSpentMoreTokensSameOutcome)
      .map((pair) => pair.pairId),
    totals: {
      index: indexTotals,
      plain: plainTotals,
    },
  };
}

/** Run paired searches and analyze conditional paraphrase rewording cost. */
export async function compareRewordingCost(
  jobs: readonly PairedSearchJob[],
  index: PairedSearch,
  plain: PairedSearch,
): Promise<RewordingCostReport> {
  const report = await comparePairedSearches(jobs, index, plain);
  return analyzeRewordingCost(report);
}

function formatPairId(pairId: string): string {
  // A quoted JSON string preserves edge spaces, line breaks and backslashes.
  // Keep the code span intact in tables and lists, even when spaces collapse.
  const literal = JSON.stringify(pairId)
    .replace(/ {2,}/g, (spaces) => "\\u0020".repeat(spaces.length))
    .replace(
      /[|`<>&\u007f-\u009f]|[^\S ]/g,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  return `\`${literal}\``;
}

export function rewordingCostMarkdown(report: RewordingCostReport): string {
  const lines = [
    "# Conditional rewording cost comparison",
    "",
    "HOLD pending #186, #83. Offline comparison using existing paired search results. For each method, the paraphrase query and its estimated answer tokens are added only after the original wording misses the top five. Incomplete pairs stay visible and are excluded from the paired denominator.",
    "",
    "| Pair | Index outcome | Index queries | Index tokens | Plain outcome | Plain queries | Plain tokens | Token delta (index - plain) | Flags |",
    "| --- | --- | ---: | ---: | --- | ---: | ---: | ---: | --- |",
  ];

  for (const pair of report.pairs) {
    const flags: string[] = [];
    if (pair.indexNeededExtraQuery) flags.push("extra query");
    if (pair.indexSpentMoreTokensSameOutcome)
      flags.push("more tokens (same outcome)");
    lines.push(
      `| ${formatPairId(pair.pairId)} | ${pair.index.outcome} | ${pair.index.queriesUsed} | ${pair.index.totalTokens} | ${pair.plain.outcome} | ${pair.plain.queriesUsed} | ${pair.plain.totalTokens} | ${pair.tokenDelta} | ${flags.join(", ") || "—"} |`,
    );
  }

  lines.push(
    "",
    "## Method totals",
    "",
    `Paired denominator: ${report.pairedCount}`,
    "",
    "| Method | First-try hits | Recovered | Remaining misses | Eventual hits | Total queries | Second queries | First-try tokens | Paraphrase tokens added | Total tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const method of ["index", "plain"] as const) {
    const t = report.totals[method];
    lines.push(
      `| ${method} | ${t.firstTryHits} | ${t.recovered} | ${t.remainingMisses} | ${t.eventualHits} | ${t.queriesUsed} | ${t.secondQueriesUsed} | ${t.firstTryTokens} | ${t.paraphraseTokensAdded} | ${t.totalTokens} |`,
    );
  }

  lines.push(
    "",
    "## Index extra query or higher token cost for the same eventual outcome",
    "",
  );
  const flagged = report.pairs.filter(
    (pair) =>
      pair.indexNeededExtraQuery || pair.indexSpentMoreTokensSameOutcome,
  );
  if (flagged.length === 0) {
    lines.push("None");
  } else {
    for (const pair of flagged) {
      const reasons: string[] = [];
      if (pair.indexNeededExtraQuery)
        reasons.push(
          `extra query (${pair.index.queriesUsed} vs ${pair.plain.queriesUsed})`,
        );
      if (pair.indexSpentMoreTokensSameOutcome)
        reasons.push(
          `more tokens (${pair.index.totalTokens} vs ${pair.plain.totalTokens}) for ${pair.index.eventualHit ? "hit" : "miss"}`,
        );
      lines.push(`- ${formatPairId(pair.pairId)}: ${reasons.join("; ")}`);
    }
  }

  lines.push("", "## Incomplete pairs (excluded from paired denominator)", "");
  if (report.incompletePairs.length === 0) {
    lines.push("None");
  } else {
    for (const item of report.incompletePairs) {
      lines.push(`- ${formatPairId(item.pairId)}: missing ${item.missing}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
