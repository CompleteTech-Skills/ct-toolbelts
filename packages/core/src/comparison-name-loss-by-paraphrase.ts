import {
  compareStableTopFive,
  type StableTopFiveMethodResult,
  type StableTopFiveReport,
} from "./comparison-stable-top-five.ts";
import type { PairedSearchReport } from "./paired-search-report.ts";

export type NameLossChange = "lost" | "gained" | "unchanged";

export type NameLossMethodComparison = {
  change: NameLossChange;
  original: StableTopFiveMethodResult;
  neutral: StableTopFiveMethodResult;
  lostSharedIds: string[];
  gainedSharedIds: string[];
  rankDelta: number | null;
  tokenDeltas: { original: number; paraphrase: number; total: number };
};

export type NameLossPairComparison = {
  pairId: string;
  index: NameLossMethodComparison;
  plain: NameLossMethodComparison;
};

export type IncompleteNameLossPair = {
  pairId: string;
  originalMissing: "original" | "paraphrase" | "pair" | null;
  neutralMissing: "original" | "paraphrase" | "pair" | null;
};

export type NameLossByParaphraseReport = {
  original: StableTopFiveReport;
  neutral: StableTopFiveReport;
  pairs: NameLossPairComparison[];
  incompletePairs: IncompleteNameLossPair[];
  totals: {
    completePairs: number;
    incompletePairs: number;
    indexLost: number;
    indexGained: number;
    indexSplitAnswers: number;
    plainLost: number;
    plainGained: number;
    plainSplitAnswers: number;
  };
};

function methodChange(
  before: StableTopFiveMethodResult,
  after: StableTopFiveMethodResult,
): NameLossMethodComparison {
  const change: NameLossChange =
    before.outcome === "shared-answer" && after.outcome !== "shared-answer"
      ? "lost"
      : before.outcome !== "shared-answer" && after.outcome === "shared-answer"
        ? "gained"
        : "unchanged";
  const originalTokenDelta = after.originalTokens - before.originalTokens;
  const paraphraseTokenDelta = after.paraphraseTokens - before.paraphraseTokens;
  const beforeShared = new Set(before.sharedAcceptableIds);
  const afterShared = new Set(after.sharedAcceptableIds);
  return {
    change,
    original: before,
    neutral: after,
    lostSharedIds: before.sharedAcceptableIds.filter(
      (id) => !afterShared.has(id),
    ),
    gainedSharedIds: after.sharedAcceptableIds.filter(
      (id) => !beforeShared.has(id),
    ),
    rankDelta:
      before.bestWorstCaseRank === null || after.bestWorstCaseRank === null
        ? null
        : after.bestWorstCaseRank - before.bestWorstCaseRank,
    tokenDeltas: {
      original: originalTokenDelta,
      paraphrase: paraphraseTokenDelta,
      total: originalTokenDelta + paraphraseTokenDelta,
    },
  };
}

function missingPartner(
  report: StableTopFiveReport,
  pairId: string,
): "original" | "paraphrase" | null {
  return report.pairs.find((pair) => pair.pairId === pairId)?.missing ?? null;
}

/** Compare stable acceptable answers before and after neutral listing names. */
export function compareNameLossByParaphrase(
  originalReport: PairedSearchReport,
  neutralReport: PairedSearchReport,
): NameLossByParaphraseReport {
  const original = compareStableTopFive(originalReport);
  const neutral = compareStableTopFive(neutralReport);
  const originalById = new Map(
    original.pairs.map((pair) => [pair.pairId, pair]),
  );
  const neutralById = new Map(neutral.pairs.map((pair) => [pair.pairId, pair]));
  const ids = [...new Set([...originalById.keys(), ...neutralById.keys()])];
  const pairs: NameLossPairComparison[] = [];
  const incompletePairs: IncompleteNameLossPair[] = [];

  for (const pairId of ids) {
    const before = originalById.get(pairId);
    const after = neutralById.get(pairId);
    if (!before || !after || before.missing || after.missing) {
      incompletePairs.push({
        pairId,
        originalMissing: before ? before.missing : "pair",
        neutralMissing: after ? after.missing : "pair",
      });
      continue;
    }
    pairs.push({
      pairId,
      index: methodChange(before.index!, after.index!),
      plain: methodChange(before.plain!, after.plain!),
    });
  }

  const count = (method: "index" | "plain", change: NameLossChange) =>
    pairs.filter((pair) => pair[method].change === change).length;
  return {
    original,
    neutral,
    pairs,
    incompletePairs,
    totals: {
      completePairs: pairs.length,
      incompletePairs: incompletePairs.length,
      indexLost: count("index", "lost"),
      indexGained: count("index", "gained"),
      indexSplitAnswers: pairs.filter(
        (pair) => pair.index.neutral.outcome === "split-answers",
      ).length,
      plainLost: count("plain", "lost"),
      plainGained: count("plain", "gained"),
      plainSplitAnswers: pairs.filter(
        (pair) => pair.plain.neutral.outcome === "split-answers",
      ).length,
    },
  };
}
