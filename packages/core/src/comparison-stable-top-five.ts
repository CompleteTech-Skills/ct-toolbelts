import type { PairedSearchReport } from "./paired-search-report.ts";

export type StableTopFiveOutcome =
  "shared-answer" | "split-answers" | "not-both";

export type StableTopFiveMethodResult = {
  outcome: StableTopFiveOutcome;
  /** Lowest possible worst-case rank among acceptable IDs present in both lists. */
  bestWorstCaseRank: number | null;
  sharedAcceptableIds: string[];
  originalTokens: number;
  paraphraseTokens: number;
};

export type StableTopFivePairResult = {
  pairId: string;
  missing: "original" | "paraphrase" | null;
  index?: StableTopFiveMethodResult;
  plain?: StableTopFiveMethodResult;
};

export type StableTopFiveReport = {
  pairs: StableTopFivePairResult[];
  totals: {
    pairs: number;
    missingPartners: number;
    indexSharedAnswers: number;
    indexSplitAnswers: number;
    indexPlainWins: number;
    plainSharedAnswers: number;
    plainSplitAnswers: number;
    plainIndexWins: number;
  };
};

function measureMethod(
  acceptableIds: readonly string[],
  original: { ids: readonly string[]; tokens: number },
  paraphrase: { ids: readonly string[]; tokens: number },
): StableTopFiveMethodResult {
  const acceptable = new Set(acceptableIds);
  const originalRanks = new Map<string, number>();
  const paraphraseRanks = new Map<string, number>();
  original.ids.forEach((id, i) => {
    if (acceptable.has(id) && !originalRanks.has(id))
      originalRanks.set(id, i + 1);
  });
  paraphrase.ids.forEach((id, i) => {
    if (acceptable.has(id) && !paraphraseRanks.has(id))
      paraphraseRanks.set(id, i + 1);
  });

  const sharedAcceptableIds = [...originalRanks.keys()].filter((id) =>
    paraphraseRanks.has(id),
  );
  const bestWorstCaseRank = sharedAcceptableIds.length
    ? Math.min(
        ...sharedAcceptableIds.map((id) =>
          Math.max(originalRanks.get(id)!, paraphraseRanks.get(id)!),
        ),
      )
    : null;
  const outcome: StableTopFiveOutcome =
    bestWorstCaseRank !== null
      ? "shared-answer"
      : originalRanks.size > 0 && paraphraseRanks.size > 0
        ? "split-answers"
        : "not-both";

  return {
    outcome,
    bestWorstCaseRank,
    sharedAcceptableIds,
    originalTokens: original.tokens,
    paraphraseTokens: paraphrase.tokens,
  };
}

export function compareStableTopFive(
  report: PairedSearchReport,
): StableTopFiveReport {
  const pairs = report.pairs.map((pair): StableTopFivePairResult => {
    if (!pair.original || !pair.paraphrase) {
      return {
        pairId: pair.pairId,
        missing: pair.original ? "paraphrase" : "original",
      };
    }
    return {
      pairId: pair.pairId,
      missing: null,
      index: measureMethod(
        pair.acceptableIds,
        pair.original.index,
        pair.paraphrase.index,
      ),
      plain: measureMethod(
        pair.acceptableIds,
        pair.original.plain,
        pair.paraphrase.plain,
      ),
    };
  });
  const complete = pairs.filter((pair) => pair.missing === null);
  const count = (method: "index" | "plain", outcome: StableTopFiveOutcome) =>
    complete.filter((pair) => pair[method]?.outcome === outcome).length;
  const wins = (winner: "index" | "plain") =>
    complete.filter((pair) => {
      const indexRank = pair.index!.bestWorstCaseRank;
      const plainRank = pair.plain!.bestWorstCaseRank;
      return winner === "index"
        ? indexRank !== null && (plainRank === null || indexRank < plainRank)
        : plainRank !== null && (indexRank === null || plainRank < indexRank);
    }).length;

  return {
    pairs,
    totals: {
      pairs: complete.length,
      missingPartners: pairs.length - complete.length,
      indexSharedAnswers: count("index", "shared-answer"),
      indexSplitAnswers: count("index", "split-answers"),
      indexPlainWins: wins("index"),
      plainSharedAnswers: count("plain", "shared-answer"),
      plainSplitAnswers: count("plain", "split-answers"),
      plainIndexWins: wins("plain"),
    },
  };
}

export function stableTopFiveReportMarkdown(
  report: StableTopFiveReport,
): string {
  const lines = [
    "# Stable top-five comparison",
    "",
    "Best worst-case rank is the lowest maximum rank of an acceptable result shared by both wordings. Token costs are estimated separately for original and paraphrase result text.",
    "",
    "| Pair | Method | Outcome | Best worst-case rank | Original tokens | Paraphrase tokens | Shared acceptable IDs |",
    "| --- | --- | --- | ---: | ---: | ---: | --- |",
  ];
  for (const pair of report.pairs) {
    if (pair.missing !== null) {
      lines.push(
        `| ${pair.pairId} | both | missing ${pair.missing} | — | — | — | — |`,
      );
      continue;
    }
    for (const method of ["index", "plain"] as const) {
      const value = pair[method]!;
      lines.push(
        `| ${pair.pairId} | ${method} | ${value.outcome} | ${value.bestWorstCaseRank ?? "—"} | ${value.originalTokens} | ${value.paraphraseTokens} | ${value.sharedAcceptableIds.join(", ") || "—"} |`,
      );
    }
  }
  lines.push(
    "",
    "## Totals",
    "",
    `- Complete pairs: ${report.totals.pairs}`,
    `- Missing partners: ${report.totals.missingPartners}`,
    `- Index shared answers: ${report.totals.indexSharedAnswers}`,
    `- Index split answers: ${report.totals.indexSplitAnswers}`,
    `- Plain shared answers: ${report.totals.plainSharedAnswers}`,
    `- Plain split answers: ${report.totals.plainSplitAnswers}`,
    `- Pairs where index has the better stable rank: ${report.totals.indexPlainWins}`,
    `- Pairs where plain search has the better stable rank: ${report.totals.plainIndexWins}`,
    "",
  );
  return `${lines.join("\n")}\n`;
}
