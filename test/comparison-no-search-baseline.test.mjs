import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  buildNoSearchBaselineReport,
  measureNoSearchBaseline,
  noSearchBaselineMarkdown,
  selectNoSearchSamples,
} from "../experiments/comparison-no-search-baseline.ts";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const REPORT_PATH = path.resolve(
  import.meta.dirname,
  "..",
  "docs",
  "research",
  "no-search-baseline.md",
);

const MAX_RESULTS = 5;

function makeCorpus(entries) {
  return entries.map((entry) => structuredClone(entry));
}

function sample(overrides = {}) {
  return {
    id: "none-example",
    request: "Explain a simple concept with no extra tools.",
    wording: "literal",
    expectedIntent: "no-search",
    query: null,
    acceptableResultIds: [],
    ...overrides,
  };
}

test("selectNoSearchSamples selects only the six no-search samples and rejects invalid inputs", () => {
  const selected = selectNoSearchSamples(SEARCH_CHOICE_SAMPLES);

  assert.equal(SEARCH_CHOICE_SAMPLES.length, 27);
  assert.equal(selected.length, 6);
  for (const item of selected) {
    assert.equal(item.expectedIntent, "no-search");
    assert.equal(item.query, null);
    assert.deepEqual(item.acceptableResultIds, []);
    assert.ok(item.request.trim().length > 0);
  }

  assert.throws(
    () => selectNoSearchSamples([]),
    /no-search samples must not be empty/,
  );
  assert.throws(
    () =>
      selectNoSearchSamples([
        sample({ expectedIntent: "search-single", query: { text: "pdf" } }),
      ]),
    /no-search samples must not be empty/,
  );
  assert.throws(
    () => selectNoSearchSamples([sample({ id: "   " })]),
    /id must not be blank/,
  );
  assert.throws(
    () => selectNoSearchSamples([sample(), sample()]),
    /repeated no-search sample id/,
  );
  assert.throws(
    () => selectNoSearchSamples([sample({ request: "   " })]),
    /blank request/,
  );
  assert.throws(
    () => selectNoSearchSamples([sample({ query: { text: "not null" } })]),
    /expected null query/,
  );
  assert.throws(
    () =>
      selectNoSearchSamples([
        sample({ acceptableResultIds: ["skill:pdf-table-extract"] }),
      ]),
    /expected empty acceptableResultIds/,
  );
  assert.throws(
    () => selectNoSearchSamples([sample({ wording: "other" })]),
    /invalid wording/,
  );
});

test("measureNoSearchBaseline handles zero-result cases and method disagreement", async () => {
  const samples = [
    sample({ id: "none-zero-both", request: "zero both" }),
    sample({ id: "none-index-only", request: "index only" }),
    sample({ id: "none-plain-only", request: "plain only" }),
    sample({ id: "none-capped", request: "capped" }),
  ];

  const indexSearch = async (text) => {
    if (text === "index only") {
      return { ids: ["skill:a"], text: "Skill A" };
    }
    if (text === "capped") {
      return {
        ids: ["s1", "s2", "s3", "s4", "s5", "s6"],
        text: "12345678",
      };
    }
    return { ids: [], text: "" };
  };

  const plainSearch = async (text) => {
    if (text === "plain only") {
      return { ids: ["tool:b"], text: "Tool B" };
    }
    if (text === "capped") {
      return { ids: ["p1"], text: "abcd" };
    }
    return { ids: [], text: "" };
  };

  const baseline = await measureNoSearchBaseline(
    samples,
    indexSearch,
    plainSearch,
  );

  assert.deepEqual(baseline.totals, {
    samples: 4,
    indexDistracted: 2,
    plainDistracted: 2,
    bothDistracted: 1,
    neitherDistracted: 1,
    disagreements: 2,
    indexTokens: 4,
    plainTokens: 3,
  });

  assert.equal(baseline.rows[0].index.distracting, false);
  assert.equal(baseline.rows[0].plain.distracting, false);
  assert.equal(baseline.rows[0].disagreement, false);

  assert.equal(baseline.rows[1].index.distracting, true);
  assert.equal(baseline.rows[1].plain.distracting, false);
  assert.equal(baseline.rows[1].disagreement, true);

  assert.equal(baseline.rows[2].index.distracting, false);
  assert.equal(baseline.rows[2].plain.distracting, true);
  assert.equal(baseline.rows[2].disagreement, true);

  assert.deepEqual(baseline.rows[3].index.ids, ["s1", "s2", "s3", "s4", "s5"]);
  assert.equal(baseline.rows[3].disagreement, false);

  const md = noSearchBaselineMarkdown(baseline);
  assert.ok(
    md.includes(
      "| none-zero-both | literal | no | none | 0 | no | none | 0 | no |",
    ),
  );
  assert.ok(
    md.includes(
      "- none-index-only (literal): index returned distracting results (1), plain returned none",
    ),
  );
  assert.ok(
    md.includes(
      "- none-plain-only (literal): plain returned distracting results (1), index returned none",
    ),
  );
});

test("reproduces the standalone no-search baseline report using request text and shared corpus", async () => {
  const noSearch = selectNoSearchSamples(SEARCH_CHOICE_SAMPLES);
  const indexCorpus = makeCorpus(SYNTHETIC_INDEX_ENTRIES);
  const plainCorpus = makeCorpus(SYNTHETIC_INDEX_ENTRIES);

  const indexSeenQueries = [];
  const plainSeenQueries = [];

  const indexStore = { all: () => makeCorpus(indexCorpus) };
  const basePlainSearch = plainTextSearch(plainCorpus);

  const indexSearch = async (text) => {
    indexSeenQueries.push(text);
    const session = startLocalQuery(indexStore, {
      text,
      limit: MAX_RESULTS,
    });
    assert.ok(session.result.hits.length <= MAX_RESULTS);
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };

  const plainSearch = async (text) => {
    plainSeenQueries.push(text);
    const answer = await basePlainSearch(text);
    assert.ok(answer.ids.length <= MAX_RESULTS);
    return answer;
  };

  const baseline = await measureNoSearchBaseline(
    SEARCH_CHOICE_SAMPLES,
    indexSearch,
    plainSearch,
  );
  const built = await buildNoSearchBaselineReport();

  assert.deepEqual(baseline, built);
  assert.deepEqual(
    indexSeenQueries,
    noSearch.map((item) => item.request),
  );
  assert.deepEqual(
    plainSeenQueries,
    noSearch.map((item) => item.request),
  );

  assert.deepEqual(baseline.totals, {
    samples: 6,
    indexDistracted: 6,
    plainDistracted: 6,
    bothDistracted: 6,
    neitherDistracted: 0,
    disagreements: 0,
    indexTokens: 461,
    plainTokens: 629,
  });

  const generated = noSearchBaselineMarkdown(baseline);
  const reportText = (await readFile(REPORT_PATH, "utf8")).replace(
    /\r\n/g,
    "\n",
  );

  assert.ok(
    reportText.includes(generated.trimEnd()),
    "docs/research/no-search-baseline.md must contain the exact noSearchBaselineMarkdown output",
  );
  const normalizedProse = reportText.replace(/\s+/g, " ");
  assert.ok(
    normalizedProse.includes(
      "says nothing about an agent's decision to search",
    ),
  );
  assert.ok(reportText.includes("HOLD pending #186 and #83"));
});

test("preserves compareSearches validation for empty rightIds and blank queries", async () => {
  const noop = async () => ({ ids: [], text: "" });
  await assert.rejects(
    () =>
      compareSearches(
        [
          {
            id: "none-sql-join-literal",
            query: "Explain SQL joins.",
            rightIds: [],
            wording: "same",
          },
        ],
        noop,
        noop,
      ),
    /empty rightIds/,
  );
  await assert.rejects(
    () =>
      compareSearches(
        [
          {
            id: "blank-query",
            query: "   ",
            rightIds: ["skill:query-planner"],
            wording: "same",
          },
        ],
        noop,
        noop,
      ),
    /blank query/,
  );
});
