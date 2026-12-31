import {
  comparePairedSearches,
  type PairedSearch,
  type PairedSearchJob,
  type PairedSearchReport,
} from "../packages/core/src/paired-search-report.ts";
import { createRequire } from "node:module";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";

export type AbbreviatedRequestPair = {
  pairId: string;
  longQuery: string;
  abbreviatedQuery: string;
  acceptableIds: readonly string[];
  /** Labels the intended meaning when the abbreviated wording is ambiguous. */
  intendedMeaning: string;
  possibleMeanings?: readonly string[];
};

export type AbbreviationOutcome =
  "unchanged-hit" | "unchanged-miss" | "loss" | "recovery";

export type AbbreviationMethodTotals = Record<AbbreviationOutcome, number> & {
  estimatedLongTokens: number;
  estimatedAbbreviatedTokens: number;
  tokenDelta: number;
  affectedPairIds: Record<AbbreviationOutcome, string[]>;
};

export type AbbreviatedRequestsReport = {
  pairs: readonly AbbreviatedRequestPair[];
  comparison: PairedSearchReport;
  totals: { index: AbbreviationMethodTotals; plain: AbbreviationMethodTotals };
};

function validatePairs(pairs: readonly AbbreviatedRequestPair[]): void {
  const ids = new Set<string>();
  for (const pair of pairs) {
    if (
      !pair.pairId.trim() ||
      !pair.longQuery.trim() ||
      !pair.abbreviatedQuery.trim()
    ) {
      throw new Error("pair ID and both queries must not be blank");
    }
    if (ids.has(pair.pairId))
      throw new Error(`repeated pair ID: ${pair.pairId}`);
    ids.add(pair.pairId);
    if (pair.acceptableIds.length === 0)
      throw new Error(`empty acceptableIds for pair: ${pair.pairId}`);
    if (!pair.intendedMeaning.trim())
      throw new Error(`empty intendedMeaning for pair: ${pair.pairId}`);
    if (pair.possibleMeanings && pair.possibleMeanings.length < 2) {
      throw new Error(
        `ambiguous pair needs at least two possible meanings: ${pair.pairId}`,
      );
    }
  }
}

function emptyTotals(): AbbreviationMethodTotals {
  return {
    "unchanged-hit": 0,
    "unchanged-miss": 0,
    loss: 0,
    recovery: 0,
    estimatedLongTokens: 0,
    estimatedAbbreviatedTokens: 0,
    tokenDelta: 0,
    affectedPairIds: {
      "unchanged-hit": [],
      "unchanged-miss": [],
      loss: [],
      recovery: [],
    },
  };
}

export async function compareAbbreviatedRequests(
  pairs: readonly AbbreviatedRequestPair[],
  index: PairedSearch,
  plain: PairedSearch,
): Promise<AbbreviatedRequestsReport> {
  validatePairs(pairs);
  if (pairs.length === 0) throw new Error("pairs must not be empty");
  const jobs: PairedSearchJob[] = pairs.flatMap((pair) => [
    {
      id: `${pair.pairId}-long`,
      pairId: pair.pairId,
      wording: "original",
      query: pair.longQuery,
      acceptableIds: pair.acceptableIds,
    },
    {
      id: `${pair.pairId}-abbreviated`,
      pairId: pair.pairId,
      wording: "paraphrase",
      query: pair.abbreviatedQuery,
      acceptableIds: pair.acceptableIds,
    },
  ]);
  const comparison = await comparePairedSearches(jobs, index, plain);
  const totals = { index: emptyTotals(), plain: emptyTotals() };
  for (const pair of comparison.pairs) {
    if (!pair.original || !pair.paraphrase) continue;
    for (const method of ["index", "plain"] as const) {
      const before: {
        id: string;
        hit: boolean;
        ids: string[];
        tokens: number;
      } = pair.original[method];
      const after: { id: string; hit: boolean; ids: string[]; tokens: number } =
        pair.paraphrase[method];
      const outcome: AbbreviationOutcome = before.hit
        ? after.hit
          ? "unchanged-hit"
          : "loss"
        : after.hit
          ? "recovery"
          : "unchanged-miss";
      const methodTotals = totals[method];
      methodTotals[outcome] += 1;
      methodTotals.affectedPairIds[outcome].push(pair.pairId);
      methodTotals.estimatedLongTokens += before.tokens;
      methodTotals.estimatedAbbreviatedTokens += after.tokens;
      methodTotals.tokenDelta += after.tokens - before.tokens;
    }
  }
  return { pairs, comparison, totals };
}

const fixture = createRequire(import.meta.url)(
  "../test/fixtures/search-choice-samples.mjs",
) as {
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};

export const ABBREVIATED_REQUEST_PAIRS: readonly AbbreviatedRequestPair[] = [
  {
    pairId: "pdf-tables",
    longQuery: "extract pdf tables to csv",
    abbreviatedQuery: "pdf csv",
    acceptableIds: ["skill:pdf-table-extract", "tool:pdf-extract"],
    intendedMeaning: "extract tables from a PDF",
  },
  {
    pairId: "browser-screenshot",
    longQuery: "capture a full page browser screenshot",
    abbreviatedQuery: "browser shot",
    acceptableIds: ["skill:browser-shot", "tool:screenshot-capture"],
    intendedMeaning: "capture a webpage screenshot",
  },
  {
    pairId: "pull-request-review",
    longQuery: "review a team pull request checklist",
    abbreviatedQuery: "PR checklist",
    acceptableIds: ["skill:team-pr-checklist"],
    intendedMeaning: "pull request",
    possibleMeanings: ["pull request", "public relations"],
  },
  {
    pairId: "dependency-audit",
    longQuery: "audit software dependencies for security issues",
    abbreviatedQuery: "dep audit",
    acceptableIds: ["skill:dep-audit"],
    intendedMeaning: "software dependency security audit",
  },
];

export async function buildAbbreviatedRequestsReport(): Promise<AbbreviatedRequestsReport> {
  const corpus = structuredClone(fixture.SYNTHETIC_INDEX_ENTRIES);
  const plain: PairedSearch = async (query) => {
    const { plainTextSearch } = await import("./index-comparison.ts");
    return plainTextSearch(corpus)(query);
  };
  const index: PairedSearch = async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(corpus) },
      { text: query, limit: 5 },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  return compareAbbreviatedRequests(ABBREVIATED_REQUEST_PAIRS, index, plain);
}

export function abbreviatedRequestsMarkdown(
  report: AbbreviatedRequestsReport,
): string {
  const lines = [
    "# Abbreviated request comparison",
    "",
    "HOLD pending #186, #83. Offline comparison on synthetic sample jobs; acceptable IDs stay fixed within each pair. Token counts use the existing estimate and are not tokenizer measurements. No production query expansion or real-user results are involved.",
    "",
    "| Pair | Long query | Abbreviated query | Intended meaning | Other possible meanings | Method | Long hit | Abbreviated hit | Long tokens | Abbreviated tokens | Outcome |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- |",
  ];
  const pairsById = new Map(report.pairs.map((pair) => [pair.pairId, pair]));
  for (const [pairId, definition] of pairsById) {
    const pair = report.comparison.pairs.find(
      (item) => item.pairId === pairId,
    )!;
    const beforeAfter = pair.original && pair.paraphrase;
    for (const method of ["index", "plain"] as const) {
      const before = beforeAfter ? pair.original![method] : undefined;
      const after = beforeAfter ? pair.paraphrase![method] : undefined;
      const outcome =
        !before || !after
          ? "missing pair"
          : before.hit
            ? after.hit
              ? "unchanged-hit"
              : "loss"
            : after.hit
              ? "recovery"
              : "unchanged-miss";
      const meanings = definition.possibleMeanings?.join(", ") ?? "—";
      lines.push(
        `| ${pairId} | ${definition.longQuery} | ${definition.abbreviatedQuery} | ${definition.intendedMeaning} | ${meanings} | ${method} | ${before?.hit ? "yes" : "no"} | ${after?.hit ? "yes" : "no"} | ${before?.tokens ?? "—"} | ${after?.tokens ?? "—"} | ${outcome} |`,
      );
    }
  }
  lines.push(
    "",
    "## Outcome totals",
    "",
    "| Method | Unchanged hits | Unchanged misses | Losses | Recoveries | Long estimated tokens | Abbreviated estimated tokens | Token delta | Loss/recovery pair IDs |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  for (const method of ["index", "plain"] as const) {
    const value = report.totals[method];
    lines.push(
      `| ${method} | ${value["unchanged-hit"]} | ${value["unchanged-miss"]} | ${value.loss} | ${value.recovery} | ${value.estimatedLongTokens} | ${value.estimatedAbbreviatedTokens} | ${value.tokenDelta} | ${[...value.affectedPairIds.loss, ...value.affectedPairIds.recovery].join(", ") || "—"} |`,
    );
  }
  lines.push(
    "",
    `Missing partners: ${report.comparison.missingPartners.length}.`,
    "",
  );
  return lines.join("\n");
}
