import {
  comparePairedSearches,
  type PairedSearch,
  type PairedSearchJob,
  type PairedSearchReport,
} from "../packages/core/src/paired-search-report.ts";

export type RankPairOutcome = "rank-movement" | "loss" | "gain" | "double-miss";

export type ParaphraseRankPair = {
  pairId: string;
  method: "index" | "plain";
  outcome: RankPairOutcome;
  originalRank: number | null;
  paraphraseRank: number | null;
  rankDelta: number | null;
  originalTokens: number;
  paraphraseTokens: number;
  tokenDelta: number;
};

export type ParaphraseRankLossReport = {
  comparison: PairedSearchReport;
  rows: ParaphraseRankPair[];
  totals: {
    index: Record<RankPairOutcome, number>;
    plain: Record<RankPairOutcome, number>;
  };
};

function firstAcceptableRank(
  ids: readonly string[],
  acceptableIds: readonly string[],
): number | null {
  const acceptable = new Set(acceptableIds);
  const index = ids.findIndex((id) => acceptable.has(id));
  return index < 0 ? null : index + 1;
}

function outcome(
  originalRank: number | null,
  paraphraseRank: number | null,
): RankPairOutcome {
  if (originalRank !== null && paraphraseRank !== null) return "rank-movement";
  if (originalRank !== null) return "loss";
  if (paraphraseRank !== null) return "gain";
  return "double-miss";
}

function emptyCounts(): Record<RankPairOutcome, number> {
  return { "rank-movement": 0, loss: 0, gain: 0, "double-miss": 0 };
}

export async function compareParaphraseRankLosses(
  jobs: readonly PairedSearchJob[],
  index: PairedSearch,
  plain: PairedSearch,
): Promise<ParaphraseRankLossReport> {
  const comparison = await comparePairedSearches(jobs, index, plain);
  const rows: ParaphraseRankPair[] = [];
  const totals = { index: emptyCounts(), plain: emptyCounts() };

  for (const pair of comparison.pairs) {
    if (!pair.original || !pair.paraphrase) continue;
    for (const method of ["index", "plain"] as const) {
      const before = pair.original[method];
      const after = pair.paraphrase[method];
      const originalRank = firstAcceptableRank(before.ids, pair.acceptableIds);
      const paraphraseRank = firstAcceptableRank(after.ids, pair.acceptableIds);
      const pairOutcome = outcome(originalRank, paraphraseRank);
      totals[method][pairOutcome] += 1;
      rows.push({
        pairId: pair.pairId,
        method,
        outcome: pairOutcome,
        originalRank,
        paraphraseRank,
        rankDelta:
          pairOutcome === "rank-movement"
            ? paraphraseRank! - originalRank!
            : null,
        originalTokens: before.tokens,
        paraphraseTokens: after.tokens,
        tokenDelta: after.tokens - before.tokens,
      });
    }
  }
  return { comparison, rows, totals };
}

export function paraphraseRankLossMarkdown(
  report: ParaphraseRankLossReport,
): string {
  const lines = [
    "# Paraphrase first acceptable rank comparison",
    "",
    "Ranks are one-based positions within the first five results. Rank movement counts only pairs where both wordings find an acceptable result; gains, losses, and double misses are separate. Estimated response-size delta is paraphrase minus original.",
    "",
    "| Pair | Method | Outcome | Original rank | Paraphrase rank | Rank delta | Original estimated size | Paraphrase estimated size | Size delta |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of report.rows) {
    lines.push(
      `| ${row.pairId} | ${row.method} | ${row.outcome} | ${row.originalRank ?? "—"} | ${row.paraphraseRank ?? "—"} | ${row.rankDelta ?? "—"} | ${row.originalTokens} | ${row.paraphraseTokens} | ${row.tokenDelta} |`,
    );
  }
  lines.push("", "## Outcome counts", "");
  for (const method of ["index", "plain"] as const) {
    const counts = report.totals[method];
    lines.push(
      `- ${method}: rank movements ${counts["rank-movement"]}; losses ${counts.loss}; gains ${counts.gain}; double misses ${counts["double-miss"]}.`,
    );
  }
  lines.push(
    `- Missing partners: ${report.comparison.missingPartners.length} (${report.comparison.missingPartners.map(({ pairId, missing }) => `${pairId}: missing ${missing}`).join(", ") || "none"}).`,
    "",
    "Incomplete pairs are excluded from rank and response-size comparisons.",
    "",
  );
  return lines.join("\n");
}
