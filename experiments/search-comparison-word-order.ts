import { createRequire } from "node:module";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  plainTextSearch,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

type SearchChoiceSample = {
  id: string;
  expectedIntent: string;
  query: { text: string } | null;
  acceptableResultIds: string[];
  wording: string;
};

const fixture = createRequire(import.meta.url)(
  "../test/fixtures/search-choice-samples.mjs",
) as {
  SEARCH_CHOICE_SAMPLES: SearchChoiceSample[];
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};

const MAX_RESULTS = 5;

export type SearchMethod = "index" | "plain";

export type HitChange = "gained" | "lost" | "unchanged-hit" | "unchanged-miss";

export type WordOrderQueryPair = {
  id: string;
  wording: "same" | "different";
  originalQuery: string;
  rearrangedQuery: string;
  rightIds: readonly string[];
  note?: string;
};

export type MethodWordOrderRun = {
  hit: boolean;
  ids: readonly string[];
  tokens: number;
};

export type MethodWordOrderOutcome = {
  original: MethodWordOrderRun;
  rearranged: MethodWordOrderRun;
  hitChange: HitChange;
  hitDelta: number;
  tokenDelta: number;
};

export type WordOrderPairResult = {
  id: string;
  wording: "same" | "different";
  originalQuery: string;
  rearrangedQuery: string;
  rightIds: readonly string[];
  unchangedQuery: boolean;
  index: MethodWordOrderOutcome;
  plain: MethodWordOrderOutcome;
  regressedMethods: SearchMethod[];
  note?: string;
};

export type MethodWordOrderSummary = {
  pairedCount: number;
  hitsGained: number;
  hitsLost: number;
  unchangedHits: number;
  unchangedMisses: number;
  netHitDelta: number;
  originalTokens: number;
  rearrangedTokens: number;
  tokenDelta: number;
  regressions: string[];
};

export type WordOrderRegression = {
  id: string;
  method: SearchMethod;
  originalQuery: string;
  rearrangedQuery: string;
};

export type SearchWordOrderReport = {
  pairs: WordOrderPairResult[];
  excludedUnchanged: WordOrderPairResult[];
  counts: {
    totalInput: number;
    paired: number;
    excludedUnchanged: number;
  };
  summary: {
    index: MethodWordOrderSummary;
    plain: MethodWordOrderSummary;
  };
  allRegressions: WordOrderRegression[];
};

/**
 * Manually reviewed word-order rearrangements for every eligible sample in
 * test/fixtures/search-choice-samples.mjs (expectedIntent !== "no-search").
 * Each rearrangement preserves the exact word set, intent, and right IDs.
 */
export const ELIGIBLE_WORD_ORDER_REARRANGEMENTS: Readonly<
  Record<string, { rearrangedQuery: string; note: string }>
> = {
  "single-pdf-literal": {
    rearrangedQuery: "csv pdf tables extract",
    note: "Target format first, action last.",
  },
  "single-pdf-paraphrase": {
    rearrangedQuery: "rows invoice pdf",
    note: "Output noun phrase reversed.",
  },
  "single-screenshot-literal": {
    rearrangedQuery: "png screenshot capture",
    note: "Format before verb.",
  },
  "single-screenshot-paraphrase": {
    rearrangedQuery: "image web page rendered",
    note: "Head noun first, modifier last.",
  },
  "single-contrast-literal": {
    rearrangedQuery: "css contrast color wcag",
    note: "Reversed standard and artifact order.",
  },
  "single-tracker-literal": {
    rearrangedQuery: "issue tracker open bugs query",
    note: "Location before action.",
  },
  "single-house-style-literal": {
    rearrangedQuery: "draft article house style",
    note: "Artifact before guide name.",
  },
  "single-house-style-paraphrase": {
    rearrangedQuery: "team writing formatting tone",
    note: "Reversed style attributes.",
  },
  "single-release-notes-literal": {
    rearrangedQuery: "changelog release notes draft",
    note: "Format before verb.",
  },
  "single-release-notes-paraphrase": {
    rearrangedQuery: "release notes version announcement",
    note: "Swapped paired noun phrases.",
  },
  "single-pr-convention-literal": {
    rearrangedQuery: "team checklist pull request",
    note: "Owner and checklist before subject.",
  },
  "single-pr-convention-paraphrase": {
    rearrangedQuery: "convention review expectations",
    note: "Rule term before review phrasing.",
  },
  "single-commit-convention-literal": {
    rearrangedQuery: "convention message commit",
    note: "Reversed noun chain.",
  },
  "several-release-literal": {
    rearrangedQuery: "release notes changelog run tests",
    note: "Reversed task order.",
  },
  "several-release-paraphrase": {
    rearrangedQuery: "notes tests release prepare",
    note: "Outputs before action.",
  },
  "several-docs-publish-literal": {
    rearrangedQuery: "broken links rebuild site house style",
    note: "Reversed multi-step order.",
  },
  "several-web-audit-literal": {
    rearrangedQuery: "accessibility report color contrast screenshots",
    note: "Report before inspection steps.",
  },
  "several-pr-review-literal": {
    rearrangedQuery: "pull request test coverage scan dependencies",
    note: "Subject before checks.",
  },
  "several-pr-review-paraphrase": {
    rearrangedQuery: "review coverage vulnerable packages",
    note: "Reversed check order.",
  },
  "several-perf-debug-literal": {
    rearrangedQuery: "incident brief query plans pull traces",
    note: "Deliverable before data gathering.",
  },
  "several-partial-release-docs": {
    rearrangedQuery: "broken links release notes changelog run tests",
    note: "Reversed four-step release and link order.",
  },
};

function normalizeSpacing(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function validatePairs(pairs: readonly WordOrderQueryPair[]): void {
  if (pairs.length === 0) {
    throw new Error("pairs must not be empty");
  }
  const seenIds = new Set<string>();
  for (const pair of pairs) {
    if (pair.id.trim().length === 0) {
      throw new Error("pair id must not be blank");
    }
    if (seenIds.has(pair.id)) {
      throw new Error(`repeated pair id: ${pair.id}`);
    }
    seenIds.add(pair.id);

    if (pair.originalQuery.trim().length === 0) {
      throw new Error(`blank originalQuery for pair: ${pair.id}`);
    }
    if (pair.rearrangedQuery.trim().length === 0) {
      throw new Error(`blank rearrangedQuery for pair: ${pair.id}`);
    }
    if (pair.rightIds.length === 0) {
      throw new Error(`empty rightIds for pair: ${pair.id}`);
    }
    if (pair.wording !== "same" && pair.wording !== "different") {
      throw new Error(`invalid wording for pair: ${pair.id}`);
    }
  }
}

function evaluateRun(
  answer: SearchAnswer,
  rightIdSet: ReadonlySet<string>,
): MethodWordOrderRun {
  const topIds = answer.ids.slice(0, MAX_RESULTS);
  return {
    hit: topIds.some((id) => rightIdSet.has(id)),
    ids: topIds,
    tokens: estimateItemSize(answer.text),
  };
}

function evaluateMethodOutcome(
  originalAnswer: SearchAnswer,
  rearrangedAnswer: SearchAnswer,
  rightIdSet: ReadonlySet<string>,
): MethodWordOrderOutcome {
  const original = evaluateRun(originalAnswer, rightIdSet);
  const rearranged = evaluateRun(rearrangedAnswer, rightIdSet);
  let hitChange: HitChange;
  let hitDelta: number;
  if (!original.hit && rearranged.hit) {
    hitChange = "gained";
    hitDelta = 1;
  } else if (original.hit && !rearranged.hit) {
    hitChange = "lost";
    hitDelta = -1;
  } else if (original.hit && rearranged.hit) {
    hitChange = "unchanged-hit";
    hitDelta = 0;
  } else {
    hitChange = "unchanged-miss";
    hitDelta = 0;
  }
  return {
    original,
    rearranged,
    hitChange,
    hitDelta,
    tokenDelta: rearranged.tokens - original.tokens,
  };
}

function summarizeMethod(
  pairs: readonly WordOrderPairResult[],
  method: SearchMethod,
): MethodWordOrderSummary {
  let hitsGained = 0;
  let hitsLost = 0;
  let unchangedHits = 0;
  let unchangedMisses = 0;
  let originalTokens = 0;
  let rearrangedTokens = 0;
  const regressions: string[] = [];

  for (const pair of pairs) {
    const outcome = pair[method];
    if (outcome.hitChange === "gained") hitsGained += 1;
    else if (outcome.hitChange === "lost") {
      hitsLost += 1;
      regressions.push(pair.id);
    } else if (outcome.hitChange === "unchanged-hit") unchangedHits += 1;
    else unchangedMisses += 1;

    originalTokens += outcome.original.tokens;
    rearrangedTokens += outcome.rearranged.tokens;
  }

  return {
    pairedCount: pairs.length,
    hitsGained,
    hitsLost,
    unchangedHits,
    unchangedMisses,
    netHitDelta: hitsGained - hitsLost,
    originalTokens,
    rearrangedTokens,
    tokenDelta: rearrangedTokens - originalTokens,
    regressions,
  };
}

/**
 * Build the 21 manually reviewed word-order pairs from the repository's
 * synthetic search-choice sample fixture.
 */
export function buildFixtureWordOrderPairs(): WordOrderQueryPair[] {
  return fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search" && sample.query !== null,
  ).map((sample) => {
    const reviewed = ELIGIBLE_WORD_ORDER_REARRANGEMENTS[sample.id];
    if (reviewed === undefined) {
      throw new Error(
        `missing manually reviewed rearrangement for sample: ${sample.id}`,
      );
    }
    return {
      id: sample.id,
      wording: sample.wording === "literal" ? "same" : "different",
      originalQuery: sample.query!.text,
      rearrangedQuery: reviewed.rearrangedQuery,
      rightIds: [...sample.acceptableResultIds],
      note: reviewed.note,
    };
  });
}

/**
 * Run original and rearranged queries through the same offline search functions,
 * excluding unchanged queries from the paired denominator and recording hit and
 * estimated-token deltas plus explicit regressions for each method.
 */
export async function compareSearchWordOrder(
  pairs: readonly WordOrderQueryPair[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<SearchWordOrderReport> {
  validatePairs(pairs);

  const pairedResults: WordOrderPairResult[] = [];
  const excludedUnchanged: WordOrderPairResult[] = [];
  const allRegressions: WordOrderRegression[] = [];

  for (const pair of pairs) {
    const rightIdSet = new Set(pair.rightIds);
    const unchangedQuery =
      normalizeSpacing(pair.originalQuery) ===
      normalizeSpacing(pair.rearrangedQuery);

    const [indexOrig, indexRear, plainOrig, plainRear] = await Promise.all([
      index(pair.originalQuery),
      index(pair.rearrangedQuery),
      plain(pair.originalQuery),
      plain(pair.rearrangedQuery),
    ]);

    const indexOutcome = evaluateMethodOutcome(
      indexOrig,
      indexRear,
      rightIdSet,
    );
    const plainOutcome = evaluateMethodOutcome(
      plainOrig,
      plainRear,
      rightIdSet,
    );

    const regressedMethods: SearchMethod[] = [];
    if (indexOutcome.hitChange === "lost") regressedMethods.push("index");
    if (plainOutcome.hitChange === "lost") regressedMethods.push("plain");

    const result: WordOrderPairResult = {
      id: pair.id,
      wording: pair.wording,
      originalQuery: pair.originalQuery,
      rearrangedQuery: pair.rearrangedQuery,
      rightIds: [...pair.rightIds],
      unchangedQuery,
      index: indexOutcome,
      plain: plainOutcome,
      regressedMethods,
      ...(pair.note !== undefined ? { note: pair.note } : {}),
    };

    if (unchangedQuery) {
      excludedUnchanged.push(result);
    } else {
      pairedResults.push(result);
      for (const method of regressedMethods) {
        allRegressions.push({
          id: pair.id,
          method,
          originalQuery: pair.originalQuery,
          rearrangedQuery: pair.rearrangedQuery,
        });
      }
    }
  }

  return {
    pairs: pairedResults,
    excludedUnchanged,
    counts: {
      totalInput: pairs.length,
      paired: pairedResults.length,
      excludedUnchanged: excludedUnchanged.length,
    },
    summary: {
      index: summarizeMethod(pairedResults, "index"),
      plain: summarizeMethod(pairedResults, "plain"),
    },
    allRegressions,
  };
}

/**
 * Reproduce the word-order comparison on the repository's synthetic corpus
 * using the existing offline index search and plain text search functions.
 */
export async function buildSearchWordOrderReport(): Promise<SearchWordOrderReport> {
  const pairs = buildFixtureWordOrderPairs();
  const corpus = structuredClone(fixture.SYNTHETIC_INDEX_ENTRIES);
  const plain = plainTextSearch(corpus);
  const index: SearchUnderTest = async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(corpus) },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  return compareSearchWordOrder(pairs, index, plain);
}

/** Render a reproducible markdown summary of the word-order comparison. */
export function searchWordOrderMarkdown(report: SearchWordOrderReport): string {
  const lines: string[] = [
    "# Search comparison word-order sensitivity",
    "",
    "HOLD pending #186, #83. Deterministic offline comparison on the repository's synthetic sample corpus; no live search, agent trials, or ranking changes.",
    "",
    `Paired denominator: ${report.counts.paired} (total input: ${report.counts.totalInput}; excluded unchanged: ${report.counts.excludedUnchanged}).`,
    "",
    "## Method summary",
    "",
    "| Method | Paired | Hits gained | Hits lost | Unchanged hits | Unchanged misses | Net hit delta | Original tokens | Rearranged tokens | Token delta |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const method of ["index", "plain"] as const) {
    const s = report.summary[method];
    lines.push(
      `| ${method} | ${s.pairedCount} | ${s.hitsGained} | ${s.hitsLost} | ${s.unchangedHits} | ${s.unchangedMisses} | ${s.netHitDelta} | ${s.originalTokens} | ${s.rearrangedTokens} | ${s.tokenDelta} |`,
    );
  }

  lines.push(
    "",
    "## Paired results",
    "",
    "| Job | Wording | Original query | Rearranged query | Index change | Index token delta | Plain change | Plain token delta |",
    "| --- | --- | --- | --- | --- | ---: | --- | ---: |",
  );

  for (const pair of report.pairs) {
    lines.push(
      `| ${escapeCell(pair.id)} | ${pair.wording} | ${escapeCell(pair.originalQuery)} | ${escapeCell(pair.rearrangedQuery)} | ${pair.index.hitChange} | ${pair.index.tokenDelta} | ${pair.plain.hitChange} | ${pair.plain.tokenDelta} |`,
    );
  }

  lines.push("", "## Regressions", "");
  if (report.allRegressions.length === 0) {
    lines.push("None");
  } else {
    for (const reg of report.allRegressions) {
      lines.push(
        `- ${escapeCell(reg.id)} (${reg.method}): "${escapeCell(reg.originalQuery)}" -> "${escapeCell(reg.rearrangedQuery)}"`,
      );
    }
  }

  lines.push("", "## Excluded unchanged queries", "");
  if (report.excludedUnchanged.length === 0) {
    lines.push("None");
  } else {
    for (const pair of report.excludedUnchanged) {
      lines.push(
        `- ${escapeCell(pair.id)}: "${escapeCell(pair.originalQuery)}"`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
