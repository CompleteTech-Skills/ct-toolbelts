import assert from "node:assert/strict";
import test from "node:test";
import {
  compareQueryFamilies,
  queryFamilyMarkdown,
} from "../experiments/comparison-query-family-weight.ts";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

// Group by the work requested. Preparing a release with link checks is a
// separate job, even though several acceptable answers overlap.
const sampleFamilies = new Map([
  ["single-pdf-literal", "extract invoice tables"],
  ["single-pdf-paraphrase", "extract invoice tables"],
  ["single-screenshot-literal", "capture a page"],
  ["single-screenshot-paraphrase", "capture a page"],
  ["single-contrast-literal", "check contrast"],
  ["single-tracker-literal", "find open bugs"],
  ["single-house-style-literal", "edit an article"],
  ["single-house-style-paraphrase", "edit an article"],
  ["single-release-notes-literal", "write release notes"],
  ["single-release-notes-paraphrase", "write release notes"],
  ["single-pr-convention-literal", "apply the review checklist"],
  ["single-pr-convention-paraphrase", "apply the review checklist"],
  ["single-commit-convention-literal", "format a commit"],
  ["several-release-literal", "prepare a release"],
  ["several-release-paraphrase", "prepare a release"],
  ["several-docs-publish-literal", "publish docs"],
  ["several-web-audit-literal", "audit a page"],
  ["several-pr-review-literal", "review dependencies and coverage"],
  ["several-pr-review-paraphrase", "review dependencies and coverage"],
  ["several-perf-debug-literal", "investigate slow requests"],
  ["several-partial-release-docs", "prepare a release and check links"],
]);

test("offline synthetic sample jobs keep the original totals and give each job equal weight", async (t) => {
  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: sample.acceptableResultIds,
    wording: sample.wording === "literal" ? "same" : "different",
  }));
  const store = { all: () => SYNTHETIC_INDEX_ENTRIES };
  const comparison = await compareSearches(
    jobs,
    async (text) => {
      const { hits } = startLocalQuery(store, { text, limit: 5 }).result;
      return {
        ids: hits.map((hit) => hit.id),
        text: hits.map((hit) => hit.line).join("\n"),
      };
    },
    plainTextSearch(SYNTHETIC_INDEX_ENTRIES),
  );

  const report = compareQueryFamilies(comparison, sampleFamilies);
  assert.deepEqual(report.totals, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
  });
  assert.deepEqual(report.perQuery, {
    indexHitRate: 1,
    plainHitRate: 1,
    indexMeanTokens: 2617 / 21,
    plainMeanTokens: 1778 / 21,
  });
  assert.equal(report.families.length, 14);
  assert.deepEqual(report.equalFamily, {
    indexHitRate: 1,
    plainHitRate: 1,
    indexMeanTokens: 1733 / 14,
    plainMeanTokens: 1191.5 / 14,
  });
  assert.ok(report.families.every((row) => row.worse === "more tokens"));
  const markdown = queryFamilyMarkdown(report);
  assert.match(markdown, /synthetic/i);
  assert.match(markdown, /estimated response tokens/i);
  assert.match(markdown, /21 \| 21 \| 21 \| 2617 \| 1778/);
  assert.match(markdown, /Equal family.*123\.79.*85\.11/);
  assert.match(
    markdown,
    /39\.95 per query and 38\.68 with equal family weights/,
  );
  assert.match(markdown, /capture a page.*115\.00.*67\.00.*more tokens/);
  t.diagnostic(markdown);
});

// Synthetic outcomes share one acceptable answer across unrelated jobs.
// A miss puts that answer sixth to exercise the existing top-five cutoff.
async function syntheticComparison(rows) {
  const jobs = rows.map(([id]) => ({
    id,
    query: id,
    rightIds: ["answer"],
    wording: "different",
  }));
  function search(position) {
    const answers = new Map(
      rows.map((row) => {
        const [hit, tokens] = row[position];
        return [
          row[0],
          {
            ids: hit ? ["answer"] : ["a", "b", "c", "d", "e", "answer"],
            text: "word".repeat(tokens),
          },
        ];
      }),
    );
    return async (query) => answers.get(query);
  }
  return compareSearches(jobs, search(1), search(2));
}

test("synthetic repetitions of an easy job mask a single hard loss in the query average", async () => {
  const easy = Array.from({ length: 99 }, (_, i) => [
    `q${i}`,
    [true, 2],
    [false, 4],
  ]);
  const comparison = await syntheticComparison([
    ...easy,
    ["other", [false, 10], [true, 6]],
  ]);
  const mapping = new Map(easy.map(([id]) => [id, "easy"]));
  mapping.set("other", "hard");
  const report = compareQueryFamilies(comparison, mapping);
  assert.deepEqual(report.totals, {
    jobs: 100,
    indexHits: 99,
    plainHits: 1,
    indexTokens: 208,
    plainTokens: 402,
  });
  assert.deepEqual(report.perQuery, {
    indexHitRate: 0.99,
    plainHitRate: 0.01,
    indexMeanTokens: 2.08,
    plainMeanTokens: 4.02,
  });
  assert.deepEqual(report.equalFamily, {
    indexHitRate: 0.5,
    plainHitRate: 0.5,
    indexMeanTokens: 6,
    plainMeanTokens: 5,
  });
  assert.deepEqual(
    report.families.map(({ family, worse }) => [family, worse]),
    [
      ["easy", null],
      ["hard", "fewer hits"],
    ],
  );
});

test("synthetic gains and losses remain visible when they cancel within and across families", async () => {
  const comparison = await syntheticComparison([
    ["loss", [false, 1], [true, 9]],
    ["gain", [true, 9], [false, 1]],
    ["b", [false, 0], [true, 5]],
    ["a", [true, 7], [false, 2]],
    ["c", [false, 1], [false, 1]],
  ]);
  const mapping = new Map([
    ["a", "mixed"],
    ["b", "mixed"],
    ["c", "mixed"],
    ["gain", "win"],
    ["loss", "loss"],
  ]);
  const original = structuredClone(comparison);
  const report = compareQueryFamilies(comparison, mapping);
  const [loss, mixed, win] = report.families;
  assert.equal(loss.worse, "fewer hits");
  assert.equal(win.worse, null);
  assert.deepEqual(mixed, {
    family: "mixed",
    sampleIds: ["a", "b", "c"],
    indexOnly: ["a"],
    plainOnly: ["b"],
    indexHitRate: 1 / 3,
    plainHitRate: 1 / 3,
    indexMeanTokens: 8 / 3,
    plainMeanTokens: 8 / 3,
    worse: null,
  });
  assert.equal(report.equalFamily.indexHitRate, 4 / 9);
  assert.equal(report.equalFamily.plainHitRate, 4 / 9);
  assert.deepEqual(
    compareQueryFamilies(
      { ...comparison, jobs: comparison.jobs.toReversed() },
      new Map([...mapping].reverse()),
    ),
    report,
  );
  assert.deepEqual(comparison, original);
});

test("synthetic tied hits use mean cost and escape report cells", async () => {
  const comparison = await syntheticComparison([
    ["x|y", [true, 2], [false, 1]],
    ["z", [false, 2], [true, 2]],
  ]);
  const report = compareQueryFamilies(
    comparison,
    new Map([
      ["x|y", "line\r\nbreak"],
      ["z", "line\r\nbreak"],
    ]),
  );
  assert.equal(report.families[0].worse, "more tokens");
  assert.match(queryFamilyMarkdown(report), /line break.*x\\\|y.*more tokens/);
});

test("rejects incomplete or stale mappings and ambiguous comparison data", async () => {
  const comparison = await syntheticComparison([["q", [true, 1], [false, 0]]]);
  const mapping = new Map([["q", "job"]]);
  assert.throws(
    () => compareQueryFamilies(comparison, new Map()),
    /missing.*q/i,
  );
  assert.throws(
    () => compareQueryFamilies(comparison, new Map([["q", "  "]])),
    /blank.*q/i,
  );
  assert.throws(
    () =>
      compareQueryFamilies(comparison, new Map([...mapping, ["extra", "job"]])),
    /unknown.*extra/i,
  );
  assert.throws(
    () =>
      compareQueryFamilies(
        { ...comparison, jobs: comparison.jobs.concat(comparison.jobs) },
        mapping,
      ),
    /duplicate.*q/i,
  );
  assert.throws(
    () => compareQueryFamilies({ ...comparison, jobs: [] }, new Map()),
    /empty/i,
  );
  assert.throws(
    () =>
      compareQueryFamilies(
        { ...comparison, totals: { ...comparison.totals, indexTokens: 2 } },
        mapping,
      ),
    /totals/i,
  );
});
