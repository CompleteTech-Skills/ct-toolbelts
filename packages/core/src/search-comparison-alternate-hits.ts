import {
  compareFirstCorrectSwitches,
  type FirstCorrectMethodResult,
  type FirstCorrectSwitchReport,
} from "./comparison-first-correct-switches.ts";
import type { PairedSearchReport } from "./paired-search-report.ts";

const methods = ["index", "plain"] as const;
const labels = {
  stable: "retained answer",
  switch: "switched answer",
  loss: "lost hit",
  gain: "recovered hit",
  "double-miss": "neither",
};

export type AlternateHitRow = FirstCorrectMethodResult & {
  pairId: string;
  method: (typeof methods)[number];
  originalJobId: string;
  paraphraseJobId: string;
};

export type AlternateHitReport = Omit<FirstCorrectSwitchReport, "pairs"> & {
  rows: AlternateHitRow[];
};

/** Attach the actual wording job IDs to each method's top-five comparison. */
export function compareAlternateHits(
  report: PairedSearchReport,
): AlternateHitReport {
  // The first-answer comparison omits incomplete pairs, so positions can differ.
  const byId = new Map(report.pairs.map((pair) => [pair.pairId, pair]));
  if (byId.size !== report.pairs.length) {
    throw new Error("repeated pairId in paired search report");
  }
  const { pairs, ...summary } = compareFirstCorrectSwitches(report);
  const rows: AlternateHitRow[] = [];
  for (const pair of pairs) {
    const source = byId.get(pair.pairId)!;
    for (const method of methods) {
      rows.push({
        pairId: pair.pairId,
        method,
        originalJobId: source.original![method].id,
        paraphraseJobId: source.paraphrase![method].id,
        ...pair[method],
      });
    }
  }
  return { rows, ...summary };
}

function identifier(id: string): string {
  // Preserve literal IDs without letting a line break, pipe or backtick split a row.
  const quoted = JSON.stringify(id).replace(
    /[|`\u0085\u2028\u2029]/g,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  return `\`${quoted}\``;
}

function answer(hit: FirstCorrectMethodResult["original"]): string {
  return hit ? `${identifier(hit.id)} (${hit.rank})` : "—";
}

export function alternateHitsMarkdown(report: AlternateHitReport): string {
  const lines = [
    "# First acceptable answers after rewording",
    "",
    "HOLD pending #186 and #83. This offline comparison shows the first acceptable answer and its rank in the top five. A dash means a miss.",
    "Estimated tokens cover the full result text for each job. The change is paraphrase minus original.",
    "",
    "| Pair | Method | Outcome | Original job | Original answer | Paraphrase job | Paraphrase answer | Estimated tokens | Change |",
    "| --- | --- | --- | --- | --- | --- | --- | ---: | ---: |",
  ];
  for (const row of report.rows) {
    const delta = row.tokenDelta > 0 ? `+${row.tokenDelta}` : row.tokenDelta;
    lines.push(
      `| ${identifier(row.pairId)} | ${row.method} | ${labels[row.outcome]} | ${identifier(row.originalJobId)} | ${answer(row.original)} | ${identifier(row.paraphraseJobId)} | ${answer(row.paraphrase)} | ${row.originalTokens} → ${row.paraphraseTokens} | ${delta} |`,
    );
  }

  lines.push(
    "",
    "## Complete pairs",
    "",
    "| Method | Retained | Switched | Lost | Recovered | Neither |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const method of methods) {
    const counts = report.totals[method];
    lines.push(
      `| ${method} | ${counts.stable} | ${counts.switch} | ${counts.loss} | ${counts.gain} | ${counts["double-miss"]} |`,
    );
  }

  lines.push("", "## Missing partners excluded from totals", "");
  if (!report.missingPartners.length) lines.push("None.");
  for (const { pairId, missing } of report.missingPartners) {
    lines.push(`- ${identifier(pairId)} (missing ${missing})`);
  }
  return lines.join("\n") + "\n";
}
