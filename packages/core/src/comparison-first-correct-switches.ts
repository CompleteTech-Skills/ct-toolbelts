import type {
  PairedSearchReport,
  PairedSearchResult,
} from "./paired-search-report.ts";

type FirstAnswer = { id: string; rank: number };
type Outcome = "switch" | "stable" | "gain" | "loss" | "double-miss";
type Counts = Record<Outcome, number>;

export type FirstCorrectMethodResult = {
  original: FirstAnswer | null;
  paraphrase: FirstAnswer | null;
  outcome: Outcome;
  originalTokens: number;
  paraphraseTokens: number;
  tokenDelta: number;
};

export type FirstCorrectSwitchReport = {
  pairs: {
    pairId: string;
    index: FirstCorrectMethodResult;
    plain: FirstCorrectMethodResult;
  }[];
  missingPartners: PairedSearchReport["missingPartners"];
  totals: { index: Counts; plain: Counts };
  /** The index lost its hit while plain text still hit on both wordings. */
  indexOnlyLossPairIds: string[];
};

function firstAnswer(
  ids: readonly string[],
  acceptable: ReadonlySet<string>,
): FirstAnswer | null {
  // Repeated results occupy positions just as they do in the displayed list.
  for (let i = 0; i < ids.length && i < 5; i++) {
    const id = ids[i];
    if (acceptable.has(id)) return { id, rank: i + 1 };
  }
  return null;
}

function classify(
  original: FirstAnswer | null,
  paraphrase: FirstAnswer | null,
): Outcome {
  if (!original) return paraphrase ? "gain" : "double-miss";
  if (!paraphrase) return "loss";
  return original.id === paraphrase.id ? "stable" : "switch";
}

type SearchResult = NonNullable<PairedSearchResult["original"]>["index"];

function compareMethod(
  before: SearchResult,
  after: SearchResult,
  acceptable: ReadonlySet<string>,
): FirstCorrectMethodResult {
  const original = firstAnswer(before.ids, acceptable);
  const paraphrase = firstAnswer(after.ids, acceptable);
  return {
    original,
    paraphrase,
    outcome: classify(original, paraphrase),
    originalTokens: before.tokens,
    paraphraseTokens: after.tokens,
    tokenDelta: after.tokens - before.tokens,
  };
}

function emptyCounts(): Counts {
  return { switch: 0, stable: 0, gain: 0, loss: 0, "double-miss": 0 };
}

/** Compare the first acceptable result in each supplied top five, without reranking. */
export function compareFirstCorrectSwitches(
  report: PairedSearchReport,
): FirstCorrectSwitchReport {
  const pairs: FirstCorrectSwitchReport["pairs"] = [];
  const totals = { index: emptyCounts(), plain: emptyCounts() };
  const indexOnlyLossPairIds: string[] = [];
  for (const { pairId, original, paraphrase, acceptableIds } of report.pairs) {
    if (!original || !paraphrase) continue;
    const acceptable = new Set(acceptableIds);
    const index = compareMethod(original.index, paraphrase.index, acceptable);
    const plain = compareMethod(original.plain, paraphrase.plain, acceptable);
    pairs.push({ pairId, index, plain });
    totals.index[index.outcome]++;
    totals.plain[plain.outcome]++;
    if (index.outcome === "loss" && plain.original && plain.paraphrase) {
      indexOnlyLossPairIds.push(pairId);
    }
  }
  return {
    pairs,
    missingPartners: report.missingPartners.map((partner) => ({ ...partner })),
    totals,
    indexOnlyLossPairIds,
  };
}

function cell(id: string): string {
  return id.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
}

function answerLabel(answer: FirstAnswer | null): string {
  return answer ? `${cell(answer.id)} (${answer.rank})` : "—";
}

export function firstCorrectSwitchesMarkdown(
  report: FirstCorrectSwitchReport,
): string {
  const methods = ["index", "plain"] as const;
  const lines = [
    "# First acceptable answers in offline search",
    "",
    "Each answer shows its position in the top five, starting at one. A dash means a miss. The estimated token delta is paraphrase minus original.",
    "",
    "| Pair | Method | Outcome | Original | Paraphrase | Original tokens | Paraphrase tokens | Token delta |",
    "| --- | --- | --- | --- | --- | ---: | ---: | ---: |",
  ];
  for (const pair of report.pairs) {
    for (const method of methods) {
      const row = pair[method];
      lines.push(
        `| ${cell(pair.pairId)} | ${method} | ${row.outcome} | ${answerLabel(row.original)} | ${answerLabel(row.paraphrase)} | ${row.originalTokens} | ${row.paraphraseTokens} | ${row.tokenDelta} |`,
      );
    }
  }
  lines.push(
    "",
    "## Complete pairs",
    "",
    "| Method | Switches | Stable answers | Gains | Losses | Double misses |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const method of methods) {
    const counts = report.totals[method];
    lines.push(
      `| ${method} | ${counts.switch} | ${counts.stable} | ${counts.gain} | ${counts.loss} | ${counts["double-miss"]} |`,
    );
  }
  lines.push("", "## Index-only losses", "");
  if (!report.indexOnlyLossPairIds.length) lines.push("None.");
  for (const id of report.indexOnlyLossPairIds) lines.push(`- ${cell(id)}`);
  if (report.missingPartners.length) {
    lines.push("", "## Incomplete pairs excluded from totals", "");
    for (const { pairId, missing } of report.missingPartners) {
      lines.push(`- ${cell(pairId)} (missing ${missing})`);
    }
  }
  return lines.join("\n") + "\n";
}
