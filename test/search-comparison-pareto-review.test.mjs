import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import {
  buildSearchParetoReview,
  paretoReviewMarkdown,
  reviewSearchComparison,
} from "../experiments/search-comparison-pareto-review.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function checkSummaries(report, comparison) {
  assert.deepEqual(
    report.jobs.map(({ outcome, estimatedTokenDelta, ...job }) => job),
    comparison.jobs,
  );
  for (const [wording, summary] of Object.entries({
    all: report.totals,
    ...report.byWording,
  })) {
    const rows = report.jobs.filter(
      (job) => wording === "all" || job.wording === wording,
    );
    const sum = (value) => rows.reduce((total, row) => total + value(row), 0);
    assert.equal(summary.jobs, rows.length);
    assert.equal(summary.indexHits, rows.filter((row) => row.index.hit).length);
    assert.equal(summary.plainHits, rows.filter((row) => row.plain.hit).length);
    assert.equal(
      summary.indexTokens,
      sum((row) => row.index.tokens),
    );
    assert.equal(
      summary.plainTokens,
      sum((row) => row.plain.tokens),
    );
    assert.equal(
      summary.estimatedTokenDelta,
      sum((row) => row.estimatedTokenDelta),
    );
    assert.equal(summary.regressions, rows.filter((row) => row.worse).length);
    assert.equal(
      Object.values(summary.counts).reduce((a, b) => a + b, 0),
      rows.length,
    );
    for (const [outcome, count] of Object.entries(summary.counts)) {
      assert.equal(count, rows.filter((row) => row.outcome === outcome).length);
    }
  }
}

test("separates top-five gains from extra-cost hits in both directions, even when deltas cancel", async () => {
  // Each method can find only the second acceptable ID, at rank five or six.
  const fifth = ["a", "b", "c", "d", "alternate"];
  const sixth = ["e", ...fifth];
  const cases = [
    // index, plain, index minus plain, outcome, baseline regression
    [fifth, sixth, -1, "indexOnlyNoExtraCost", false],
    [fifth, sixth, 0, "indexOnlyNoExtraCost", false],
    [fifth, sixth, 1, "indexOnlyExtraCost", false],
    [sixth, fifth, -1, "plainOnlyExtraCost", true],
    [sixth, fifth, 0, "plainOnlyNoExtraCost", true],
    [sixth, fifth, 1, "plainOnlyNoExtraCost", true],
    [fifth, fifth, -1, "bothHitIndexCheaper", false],
    [fifth, fifth, 0, "tie", false],
    [fifth, fifth, 1, "bothHitPlainCheaper", true],
    [sixth, sixth, -1, "bothMiss", false],
    [sixth, sixth, 0, "bothMiss", false],
    [sixth, sixth, 1, "bothMiss", true],
  ];
  const jobs = cases.map((_, i) => ({
    id: `job-${i}`,
    query: String(i),
    rightIds: ["first", "alternate"],
    wording: i % 2 ? "different" : "same",
  }));
  const comparison = await compareSearches(
    jobs,
    async (q) => ({ ids: cases[q][0], text: "🌿".repeat(5 + 4 * cases[q][2]) }),
    async (q) => ({ ids: cases[q][1], text: "12345678" }),
  );
  const before = structuredClone(comparison);
  const report = reviewSearchComparison(comparison);
  assert.deepEqual(comparison, before);
  assert.deepEqual(
    report.jobs.map((row) => [row.estimatedTokenDelta, row.outcome, row.worse]),
    cases.map((row) => row.slice(2)),
  );
  assert.equal(report.totals.estimatedTokenDelta, 0);
  assert.equal(report.totals.regressions, 5);
  checkSummaries(report, comparison);
  const markdown = paretoReviewMarkdown(report);
  assert.match(markdown, /index minus plain/i);
  assert.match(
    markdown,
    /one estimated token per four Unicode code points, rounded up/i,
  );
  assert.ok(
    markdown.includes(
      "| job-2 | same | yes | no | 3 | 2 | +1 | Index only, extra cost | no |",
    ),
  );
  assert.ok(
    markdown.includes(
      "| job-3 | different | no | yes | 1 | 2 | -1 | Plain only, extra cost | yes |",
    ),
  );
  assert.ok(
    markdown.includes(
      "| job-7 | different | yes | yes | 2 | 2 | 0 | Both hit, equal cost | no |",
    ),
  );
  assert.ok(
    markdown.includes(
      "| job-11 | different | no | no | 3 | 2 | +1 | Both miss | yes |",
    ),
  );
});

test("empty answers count as a double miss and an absent wording group has zero jobs", async () => {
  const empty = async () => ({ ids: [], text: "" });
  const comparison = await compareSearches(
    [
      {
        id: "a|b\r\nc",
        query: "empty",
        rightIds: ["right"],
        wording: "different",
      },
    ],
    empty,
    empty,
  );
  const report = reviewSearchComparison(comparison);
  assert.equal(report.totals.counts.bothMiss, 1);
  assert.equal(report.totals.counts.tie, 0);
  assert.equal(report.byWording.same.jobs, 0);
  checkSummaries(report, comparison);
  assert.ok(
    paretoReviewMarkdown(report).includes(
      "| a\\|b c | different | no | no | 0 | 0 | 0 | Both miss | no |",
    ),
  );
});

test("rejects each inconsistent harness total", async () => {
  const hit = async () => ({ ids: ["right"], text: "yes" });
  const comparison = await compareSearches(
    [{ id: "one", query: "one", rightIds: ["right"], wording: "same" }],
    hit,
    hit,
  );
  for (const key of Object.keys(comparison.totals)) {
    const changed = structuredClone(comparison);
    changed.totals[key]++;
    assert.throws(() => reviewSearchComparison(changed), /totals/i, key);
  }
});

test("reproduces every searchable fixture job including all seven paraphrases", async () => {
  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: sample.acceptableResultIds,
    wording: sample.wording === "literal" ? "same" : "different",
  }));
  const comparison = await compareSearches(
    jobs,
    async (text) => {
      const { hits } = startLocalQuery(
        { all: () => SYNTHETIC_INDEX_ENTRIES },
        { text, limit: 5 },
      ).result;
      return {
        ids: hits.map((hit) => hit.id),
        text: hits.map((hit) => hit.line).join("\n"),
      };
    },
    plainTextSearch(SYNTHETIC_INDEX_ENTRIES),
  );
  const report = await buildSearchParetoReview();
  assert.deepEqual(report, await buildSearchParetoReview());
  checkSummaries(report, comparison);
  for (const [summary, count, delta] of [
    [report.byWording.same, 14, 477],
    [report.byWording.different, 7, 362],
    [report.totals, 21, 839],
  ]) {
    assert.equal(summary.jobs, count);
    assert.equal(summary.counts.bothHitPlainCheaper, count);
    assert.equal(summary.estimatedTokenDelta, delta);
    assert.equal(summary.regressions, count);
  }
  const markdown = paretoReviewMarkdown(report);
  assert.match(markdown, /HOLD pending #186 and #83/);
  assert.match(markdown, /offline.*synthetic/i);
  assert.ok(
    markdown.includes("| all | 21 | 21 | 21 | 2617 | 1778 | +839 | 21 |"),
  );
  assert.ok(
    markdown.includes("| different | 7 | 7 | 7 | 872 | 510 | +362 | 7 |"),
  );
  for (const { id, wording, index, plain } of comparison.jobs) {
    assert.ok(
      markdown.includes(
        `| ${id} | ${wording} | yes | yes | ${index.tokens} | ${plain.tokens} | +${index.tokens - plain.tokens} | Both hit, plain cheaper | yes |`,
      ),
    );
  }
});
