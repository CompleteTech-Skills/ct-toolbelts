import { estimateItemSize } from "./item-size.ts";

export type PairedSearchJob = {
  id: string;
  pairId: string;
  wording: "original" | "paraphrase";
  query: string;
  acceptableIds: readonly string[];
};

export type PairedSearchAnswer = { ids: readonly string[]; text: string };
export type PairedSearch = (query: string) => Promise<PairedSearchAnswer>;

type WordingResult = {
  id: string;
  hit: boolean;
  ids: string[];
  tokens: number;
};

export type PairedSearchResult = {
  pairId: string;
  acceptableIds: string[];
  original?: { index: WordingResult; plain: WordingResult };
  paraphrase?: { index: WordingResult; plain: WordingResult };
};

export type PairedSearchReport = {
  pairs: PairedSearchResult[];
  missingPartners: { pairId: string; missing: "original" | "paraphrase" }[];
  totals: {
    pairs: number;
    missingPartners: number;
    indexTokenDelta: number;
    plainTokenDelta: number;
    indexRegressions: number;
    plainRegressions: number;
  };
};

const TOP_FIVE = 5;

function validate(jobs: readonly PairedSearchJob[]): void {
  const jobIds = new Set<string>();
  const pairs = new Map<string, Map<string, PairedSearchJob>>();
  for (const job of jobs) {
    if (!job.id.trim() || !job.pairId.trim() || !job.query.trim()) {
      throw new Error("job id, pairId, and query must not be blank");
    }
    if (jobIds.has(job.id)) throw new Error(`repeated job id: ${job.id}`);
    jobIds.add(job.id);
    if (job.acceptableIds.length === 0) {
      throw new Error(`empty acceptableIds for job: ${job.id}`);
    }
    let pair = pairs.get(job.pairId);
    if (pair === undefined) {
      pair = new Map();
      pairs.set(job.pairId, pair);
    }
    if (pair.has(job.wording)) {
      throw new Error(`repeated ${job.wording} for pair: ${job.pairId}`);
    }
    pair.set(job.wording, job);
  }
  for (const [pairId, pair] of pairs) {
    const original = pair.get("original");
    const paraphrase = pair.get("paraphrase");
    if (original && paraphrase) {
      const a = [...new Set(original.acceptableIds)].sort();
      const b = [...new Set(paraphrase.acceptableIds)].sort();
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        throw new Error(`acceptableIds differ for pair: ${pairId}`);
      }
    }
  }
}

export async function comparePairedSearches(
  jobs: readonly PairedSearchJob[],
  index: PairedSearch,
  plain: PairedSearch,
): Promise<PairedSearchReport> {
  validate(jobs);
  const groups = new Map<string, PairedSearchJob[]>();
  for (const job of jobs)
    groups.set(job.pairId, [...(groups.get(job.pairId) ?? []), job]);
  const results: PairedSearchResult[] = [];
  const missingPartners: PairedSearchReport["missingPartners"] = [];

  for (const [pairId, members] of groups) {
    const result: PairedSearchResult = {
      pairId,
      acceptableIds: [...new Set(members[0]!.acceptableIds)].sort(),
    };
    for (const job of members) {
      const [indexAnswer, plainAnswer] = await Promise.all([
        index(job.query),
        plain(job.query),
      ]);
      const acceptable = new Set(job.acceptableIds);
      const toResult = (answer: PairedSearchAnswer): WordingResult => {
        const ids = answer.ids.slice(0, TOP_FIVE);
        return {
          id: job.id,
          hit: ids.some((id) => acceptable.has(id)),
          ids,
          tokens: estimateItemSize(answer.text),
        };
      };
      result[job.wording] = {
        index: toResult(indexAnswer),
        plain: toResult(plainAnswer),
      };
    }
    if (!result.original) missingPartners.push({ pairId, missing: "original" });
    if (!result.paraphrase)
      missingPartners.push({ pairId, missing: "paraphrase" });
    results.push(result);
  }

  const complete = results.filter((pair) => pair.original && pair.paraphrase);
  const regressions = (method: "index" | "plain") =>
    complete.reduce((sum, pair) => {
      const before = pair.original![method];
      const after = pair.paraphrase![method];
      return sum + (before.hit && !after.hit ? 1 : 0);
    }, 0);
  return {
    pairs: results,
    missingPartners,
    totals: {
      pairs: complete.length,
      missingPartners: missingPartners.length,
      indexTokenDelta: complete.reduce(
        (sum, pair) =>
          sum + pair.paraphrase!.index.tokens - pair.original!.index.tokens,
        0,
      ),
      plainTokenDelta: complete.reduce(
        (sum, pair) =>
          sum + pair.paraphrase!.plain.tokens - pair.original!.plain.tokens,
        0,
      ),
      indexRegressions: regressions("index"),
      plainRegressions: regressions("plain"),
    },
  };
}

function changed(
  before: readonly string[],
  after: readonly string[],
): { disappeared: string[]; appeared: string[] } {
  return {
    disappeared: before.filter((id) => !after.includes(id)),
    appeared: after.filter((id) => !before.includes(id)),
  };
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

export function pairedSearchReportMarkdown(report: PairedSearchReport): string {
  const lines = [
    "# Paired search wording report",
    "",
    "Each pair uses identical acceptable result IDs. ID changes are relative to the original wording; token deltas are paraphrase minus original.",
    "",
    "| Pair | Search | Original top five | Paraphrase top five | Disappeared | Appeared | Hit change | Token delta |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const pair of report.pairs) {
    if (!pair.original || !pair.paraphrase) {
      lines.push(
        `| ${cell(pair.pairId)} | both | ${pair.original ? "present" : "missing"} | ${pair.paraphrase ? "present" : "missing"} | — | — | — | — |`,
      );
      continue;
    }
    for (const method of ["index", "plain"] as const) {
      const before = pair.original[method];
      const after = pair.paraphrase[method];
      const diff = changed(before.ids, after.ids);
      lines.push(
        `| ${cell(pair.pairId)} | ${method} | ${before.ids.join(", ")} | ${after.ids.join(", ")} | ${diff.disappeared.join(", ") || "—"} | ${diff.appeared.join(", ") || "—"} | ${before.hit === after.hit ? "same" : after.hit ? "gained" : "lost"} | ${after.tokens - before.tokens} |`,
      );
    }
  }
  lines.push(
    "",
    "## Totals",
    "",
    `- Complete pairs: ${report.totals.pairs}`,
    `- Missing partners: ${report.totals.missingPartners}`,
    `- Index estimated token delta: ${report.totals.indexTokenDelta}`,
    `- Plain estimated token delta: ${report.totals.plainTokenDelta}`,
    `- Individual index hit regressions: ${report.totals.indexRegressions}`,
    `- Individual plain hit regressions: ${report.totals.plainRegressions}`,
    "",
    "Missing partners are listed but excluded from paired totals.",
  );
  return `${lines.join("\n")}\n`;
}
