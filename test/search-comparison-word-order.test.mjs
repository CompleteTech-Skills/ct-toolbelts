import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFixtureWordOrderPairs,
  buildSearchWordOrderReport,
  compareSearchWordOrder,
  searchWordOrderMarkdown,
} from "../experiments/search-comparison-word-order.ts";

function answer(ids, text = ids.join(" ")) {
  return { ids, text };
}

test("measures phrase-matching order sensitivity, token deltas, and explicit regressions", async () => {
  const phraseSearch = async (query) => {
    if (query === "house style draft article") {
      return answer(
        ["skill:house-style-lint"],
        "House Style Guide: exact phrase",
      );
    }
    if (query === "draft article house style") {
      return answer(
        ["skill:release-notes-guide", "skill:team-pr-checklist"],
        "Release Notes Guide and Team PR Checklist",
      );
    }
    if (query === "broken links check") {
      return answer(["tool:link-checker"], "Link Checker Tool");
    }
    if (query === "check broken links") {
      return answer(
        ["tool:link-checker"],
        "Link Checker Tool: crawl built pages",
      );
    }
    return answer([], "");
  };

  const bagSearch = async (query) => {
    if (query.includes("house") && query.includes("draft")) {
      return answer(["skill:house-style-lint"], "House Style Guide");
    }
    if (query.includes("broken") && query.includes("links")) {
      return answer(["tool:link-checker"], "Link Checker Tool");
    }
    return answer([], "");
  };

  const report = await compareSearchWordOrder(
    [
      {
        id: "phrase-loss",
        wording: "same",
        originalQuery: "house style draft article",
        rearrangedQuery: "draft article house style",
        rightIds: ["skill:house-style-lint"],
      },
      {
        id: "phrase-gain",
        wording: "same",
        originalQuery: "broken links check",
        rearrangedQuery: "check broken links",
        rightIds: ["tool:link-checker"],
      },
      {
        id: "phrase-from-miss",
        wording: "different",
        originalQuery: "missing phrase order",
        rearrangedQuery: "order phrase missing",
        rightIds: ["skill:unit-runner"],
      },
    ],
    async (query) => {
      if (query === "order phrase missing") {
        return answer(["skill:unit-runner"], "Unit Test Runner");
      }
      return phraseSearch(query);
    },
    bagSearch,
  );

  assert.equal(report.counts.totalInput, 3);
  assert.equal(report.counts.paired, 3);
  assert.equal(report.counts.excludedUnchanged, 0);

  assert.equal(report.summary.index.pairedCount, 3);
  assert.equal(report.summary.index.hitsGained, 1);
  assert.equal(report.summary.index.hitsLost, 1);
  assert.equal(report.summary.index.unchangedHits, 1);
  assert.equal(report.summary.index.unchangedMisses, 0);
  assert.equal(report.summary.index.netHitDelta, 0);
  assert.deepEqual(report.summary.index.regressions, ["phrase-loss"]);

  assert.equal(report.summary.plain.hitsGained, 0);
  assert.equal(report.summary.plain.hitsLost, 0);
  assert.equal(report.summary.plain.unchangedHits, 2);
  assert.equal(report.summary.plain.unchangedMisses, 1);
  assert.equal(report.summary.plain.tokenDelta, 0);
  assert.deepEqual(report.summary.plain.regressions, []);

  assert.equal(
    report.pairs[0].index.tokenDelta,
    report.pairs[0].index.rearranged.tokens -
      report.pairs[0].index.original.tokens,
  );
  assert.ok(report.pairs[1].index.tokenDelta > 0);
  assert.deepEqual(
    report.allRegressions.map((r) => ({ id: r.id, method: r.method })),
    [{ id: "phrase-loss", method: "index" }],
  );
});

test("excludes unchanged queries from the paired denominator", async () => {
  const report = await compareSearchWordOrder(
    [
      {
        id: "unchanged-exact",
        wording: "same",
        originalQuery: "pdf tables csv",
        rearrangedQuery: "  pdf   tables  csv ",
        rightIds: ["skill:pdf-table-extract"],
      },
      {
        id: "changed-pair",
        wording: "same",
        originalQuery: "pdf tables csv",
        rearrangedQuery: "csv tables pdf",
        rightIds: ["skill:pdf-table-extract"],
      },
    ],
    async () => answer(["skill:pdf-table-extract"], "PDF Table Extractor"),
    async () => answer(["tool:pdf-extract"], "PDF Extract Tool"),
  );

  assert.equal(report.counts.totalInput, 2);
  assert.equal(report.counts.paired, 1);
  assert.equal(report.counts.excludedUnchanged, 1);
  assert.deepEqual(
    report.excludedUnchanged.map((p) => p.id),
    ["unchanged-exact"],
  );
  assert.equal(report.summary.index.pairedCount, 1);
  assert.equal(report.summary.plain.pairedCount, 1);

  const md = searchWordOrderMarkdown(report);
  assert.match(md, /Excluded unchanged queries.*unchanged-exact/s);
  assert.match(md, /Paired denominator: 1/);
});

test("handles repeated words, several valid answers, rank-six cutoffs, and no-hit pairs", async () => {
  const report = await compareSearchWordOrder(
    [
      {
        id: "repeated-words",
        wording: "same",
        originalQuery: "tests run tests",
        rearrangedQuery: "tests tests run",
        rightIds: ["skill:unit-runner"],
      },
      {
        id: "several-valid-answers",
        wording: "different",
        originalQuery: "release notes changelog",
        rearrangedQuery: "changelog release notes",
        rightIds: [
          "belt:release-kit",
          "skill:unit-runner",
          "skill:release-notes-guide",
        ],
      },
      {
        id: "no-hits-and-rank-six",
        wording: "different",
        originalQuery: "alpha beta gamma",
        rearrangedQuery: "gamma beta alpha",
        rightIds: ["skill:nonexistent"],
      },
    ],
    async (query) => {
      if (query === "tests run tests") {
        return answer(["skill:unit-runner"], "Unit Test Runner");
      }
      if (query === "tests tests run") {
        return answer(
          ["d1", "d2", "d3", "d4", "d5", "skill:unit-runner"],
          "d1 d2 d3 d4 d5 skill:unit-runner",
        );
      }
      if (query === "release notes changelog") {
        return answer(["belt:release-kit"], "release-kit");
      }
      if (query === "changelog release notes") {
        return answer(["skill:release-notes-guide"], "Release Notes Guide");
      }
      return answer([], "");
    },
    async (query) => {
      if (query.includes("tests") && query.includes("run")) {
        return answer(["skill:unit-runner"], "Unit Test Runner");
      }
      if (query.includes("release") && query.includes("changelog")) {
        return answer(["skill:unit-runner"], "Unit Test Runner");
      }
      return answer([], "");
    },
  );

  // Repeated words: rank-6 push-out counts as a loss for index, unchanged-hit for plain.
  assert.equal(report.pairs[0].index.hitChange, "lost");
  assert.equal(report.pairs[0].plain.hitChange, "unchanged-hit");

  // Several valid answers: switching from one right ID to another stays unchanged-hit.
  assert.equal(report.pairs[1].index.hitChange, "unchanged-hit");
  assert.equal(report.pairs[1].plain.hitChange, "unchanged-hit");

  // No hits: neither original nor rearranged hits.
  assert.equal(report.pairs[2].index.hitChange, "unchanged-miss");
  assert.equal(report.pairs[2].plain.hitChange, "unchanged-miss");
  assert.equal(report.pairs[2].index.tokenDelta, 0);

  assert.deepEqual(report.summary.index.regressions, ["repeated-words"]);
  assert.deepEqual(report.summary.plain.regressions, []);
});

test("rejects invalid pair inputs without side effects", async () => {
  const noop = async () => answer([], "");

  await assert.rejects(
    () => compareSearchWordOrder([], noop, noop),
    /must not be empty/i,
  );
  await assert.rejects(
    () =>
      compareSearchWordOrder(
        [
          {
            id: "dup",
            wording: "same",
            originalQuery: "a b",
            rearrangedQuery: "b a",
            rightIds: ["x"],
          },
          {
            id: "dup",
            wording: "same",
            originalQuery: "c d",
            rearrangedQuery: "d c",
            rightIds: ["y"],
          },
        ],
        noop,
        noop,
      ),
    /repeated pair id/i,
  );
  await assert.rejects(
    () =>
      compareSearchWordOrder(
        [
          {
            id: "blank-rearranged",
            wording: "same",
            originalQuery: "a b",
            rearrangedQuery: "   ",
            rightIds: ["x"],
          },
        ],
        noop,
        noop,
      ),
    /blank rearrangedQuery/i,
  );
  await assert.rejects(
    () =>
      compareSearchWordOrder(
        [
          {
            id: "empty-right",
            wording: "same",
            originalQuery: "a b",
            rearrangedQuery: "b a",
            rightIds: [],
          },
        ],
        noop,
        noop,
      ),
    /empty rightIds/i,
  );
});

test("fixture report covers all 21 eligible samples reproducibly on offline searches", async () => {
  const pairs = buildFixtureWordOrderPairs();
  assert.equal(pairs.length, 21);

  for (const pair of pairs) {
    assert.notEqual(
      pair.originalQuery.trim(),
      pair.rearrangedQuery.trim(),
      `expected rearranged query for ${pair.id}`,
    );
    const origSorted = pair.originalQuery
      .toLowerCase()
      .split(/\s+/)
      .sort()
      .join(" ");
    const rearSorted = pair.rearrangedQuery
      .toLowerCase()
      .split(/\s+/)
      .sort()
      .join(" ");
    assert.equal(
      origSorted,
      rearSorted,
      `expected exact word-order rearrangement for ${pair.id}`,
    );
  }

  const first = await buildSearchWordOrderReport();
  const second = await buildSearchWordOrderReport();

  assert.deepEqual(first, second);
  assert.equal(searchWordOrderMarkdown(first), searchWordOrderMarkdown(second));
  assert.equal(first.counts.totalInput, 21);
  assert.equal(first.counts.paired, 21);
  assert.equal(first.counts.excludedUnchanged, 0);

  // Both current offline search functions are bag-of-words / order-independent.
  assert.equal(first.summary.index.hitsGained, 0);
  assert.equal(first.summary.index.hitsLost, 0);
  assert.equal(first.summary.index.tokenDelta, 0);
  assert.equal(first.summary.plain.hitsGained, 0);
  assert.equal(first.summary.plain.hitsLost, 0);
  assert.equal(first.summary.plain.tokenDelta, 0);
  assert.deepEqual(first.allRegressions, []);

  const md = searchWordOrderMarkdown(first);
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /Paired denominator: 21/);
  assert.match(md, /## Regressions/);
  assert.match(md, /None/);
});
