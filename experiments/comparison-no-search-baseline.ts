import { createRequire } from "node:module";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  plainTextSearch,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

export type NoSearchSample = {
  id: string;
  request: string;
  wording: "literal" | "paraphrase";
  expectedIntent: string;
  query: { text: string } | null;
  acceptableResultIds: readonly string[];
};

export type NoSearchMethodResult = {
  ids: readonly string[];
  distracting: boolean;
  tokens: number;
};

export type NoSearchRow = {
  id: string;
  wording: "literal" | "paraphrase";
  request: string;
  index: NoSearchMethodResult;
  plain: NoSearchMethodResult;
  disagreement: boolean;
};

export type NoSearchTotals = {
  samples: number;
  indexDistracted: number;
  plainDistracted: number;
  bothDistracted: number;
  neitherDistracted: number;
  disagreements: number;
  indexTokens: number;
  plainTokens: number;
};

export type NoSearchBaseline = {
  rows: NoSearchRow[];
  totals: NoSearchTotals;
};

const MAX_RESULTS = 5;

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function formatIds(ids: readonly string[]): string {
  return ids.length === 0 ? "none" : ids.map(escapeCell).join(", ");
}

function cloneSample(sample: NoSearchSample): NoSearchSample {
  return {
    id: sample.id,
    request: sample.request,
    wording: sample.wording,
    expectedIntent: sample.expectedIntent,
    query: sample.query === null ? null : { text: sample.query.text },
    acceptableResultIds: [...sample.acceptableResultIds],
  };
}

/**
 * Select and validate only the samples whose expectedIntent is "no-search".
 * Each selected sample must have a null query and no acceptable result IDs.
 */
export function selectNoSearchSamples(
  samples: readonly NoSearchSample[],
): NoSearchSample[] {
  const seenIds = new Set<string>();
  const selected: NoSearchSample[] = [];

  for (const sample of samples) {
    if (sample.expectedIntent !== "no-search") {
      continue;
    }
    if (sample.id.trim().length === 0) {
      throw new Error("no-search sample id must not be blank");
    }
    if (seenIds.has(sample.id)) {
      throw new Error(`repeated no-search sample id: ${sample.id}`);
    }
    seenIds.add(sample.id);

    if (sample.request.trim().length === 0) {
      throw new Error(`blank request for no-search sample: ${sample.id}`);
    }
    if (sample.query !== null) {
      throw new Error(`expected null query for no-search sample: ${sample.id}`);
    }
    if (sample.acceptableResultIds.length > 0) {
      throw new Error(
        `expected empty acceptableResultIds for no-search sample: ${sample.id}`,
      );
    }
    if (sample.wording !== "literal" && sample.wording !== "paraphrase") {
      throw new Error(`invalid wording for no-search sample: ${sample.id}`);
    }

    selected.push(cloneSample(sample));
  }

  if (selected.length === 0) {
    throw new Error("no-search samples must not be empty");
  }

  return selected;
}

function captureNoSearchAnswer(answer: SearchAnswer): NoSearchMethodResult {
  const ids = answer.ids.slice(0, MAX_RESULTS);
  return {
    ids,
    distracting: ids.length > 0,
    tokens: estimateItemSize(answer.text),
  };
}

/**
 * Force retrieval on each no-search sample's request text to measure possible
 * distraction and estimated response size. This stays separate from
 * known-answer hit rates and says nothing about an agent's decision to search.
 */
export async function measureNoSearchBaseline(
  samples: readonly NoSearchSample[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<NoSearchBaseline> {
  const selected = selectNoSearchSamples(samples);
  const rows: NoSearchRow[] = [];

  let indexDistracted = 0;
  let plainDistracted = 0;
  let bothDistracted = 0;
  let neitherDistracted = 0;
  let disagreements = 0;
  let indexTokens = 0;
  let plainTokens = 0;

  for (const sample of selected) {
    const indexResult = captureNoSearchAnswer(await index(sample.request));
    const plainResult = captureNoSearchAnswer(await plain(sample.request));
    const disagreement = indexResult.distracting !== plainResult.distracting;

    if (indexResult.distracting) indexDistracted += 1;
    if (plainResult.distracting) plainDistracted += 1;
    if (indexResult.distracting && plainResult.distracting) {
      bothDistracted += 1;
    } else if (!indexResult.distracting && !plainResult.distracting) {
      neitherDistracted += 1;
    }
    if (disagreement) disagreements += 1;

    indexTokens += indexResult.tokens;
    plainTokens += plainResult.tokens;

    rows.push({
      id: sample.id,
      wording: sample.wording,
      request: sample.request,
      index: indexResult,
      plain: plainResult,
      disagreement,
    });
  }

  return {
    rows,
    totals: {
      samples: rows.length,
      indexDistracted,
      plainDistracted,
      bothDistracted,
      neitherDistracted,
      disagreements,
      indexTokens,
      plainTokens,
    },
  };
}

export function noSearchBaselineMarkdown(baseline: NoSearchBaseline): string {
  const lines: string[] = [
    "# No-search distraction baseline",
    "",
    "| Sample | Wording | Index distracting | Index first 5 IDs | Index tokens | Plain distracting | Plain first 5 IDs | Plain tokens | Disagreement |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const row of baseline.rows) {
    lines.push(
      `| ${escapeCell(row.id)} | ${row.wording} | ${row.index.distracting ? "yes" : "no"} | ${formatIds(row.index.ids)} | ${row.index.tokens} | ${row.plain.distracting ? "yes" : "no"} | ${formatIds(row.plain.ids)} | ${row.plain.tokens} | ${row.disagreement ? "yes" : "no"} |`,
    );
  }

  const t = baseline.totals;
  lines.push(
    "",
    "## Totals",
    "",
    "| Samples | Index distracted | Plain distracted | Both distracted | Neither distracted | Disagreements | Index tokens | Plain tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    `| ${t.samples} | ${t.indexDistracted} | ${t.plainDistracted} | ${t.bothDistracted} | ${t.neitherDistracted} | ${t.disagreements} | ${t.indexTokens} | ${t.plainTokens} |`,
    "",
    "## Disagreements",
    "",
  );

  const disagreementRows = baseline.rows.filter((row) => row.disagreement);
  if (disagreementRows.length === 0) {
    lines.push("None");
  } else {
    for (const row of disagreementRows) {
      const detail = row.index.distracting
        ? `index returned distracting results (${row.index.ids.length}), plain returned none`
        : `plain returned distracting results (${row.plain.ids.length}), index returned none`;
      lines.push(`- ${escapeCell(row.id)} (${row.wording}): ${detail}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

export async function buildNoSearchBaselineReport(): Promise<NoSearchBaseline> {
  const { SEARCH_CHOICE_SAMPLES, SYNTHETIC_INDEX_ENTRIES } = createRequire(
    import.meta.url,
  )("../test/fixtures/search-choice-samples.mjs") as {
    SEARCH_CHOICE_SAMPLES: NoSearchSample[];
    SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
  };

  const entries = SYNTHETIC_INDEX_ENTRIES.map((entry) =>
    structuredClone(entry),
  );
  const store = {
    all: () => entries.map((entry) => structuredClone(entry)),
  };
  const index: SearchUnderTest = async (text) => {
    const { hits } = startLocalQuery(store, {
      text,
      limit: MAX_RESULTS,
    }).result;
    return {
      ids: hits.map((hit) => hit.id),
      text: hits.map((hit) => hit.line).join("\n"),
    };
  };
  const plain = plainTextSearch(entries.map((entry) => structuredClone(entry)));

  return measureNoSearchBaseline(SEARCH_CHOICE_SAMPLES, index, plain);
}
