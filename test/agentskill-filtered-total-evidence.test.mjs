import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import {
  formatAgentskillCountSummary,
  summarizeAgentskillFilteredTotals,
} from "../packages/core/src/agentskill-filtered-total-evidence.ts";

function makeSkill({
  slug,
  name,
  githubOwner,
  githubRepo = "example-skills",
  githubPath = "skills/example/SKILL.md",
  securityScore,
  installCount = 1,
  githubStars = 10,
}) {
  const item = {
    slug,
    name,
    owner: githubOwner,
    description: "Synthetic skill listing for offline replay.",
    githubOwner,
    githubRepo,
    githubPath,
    installCount,
    githubStars,
    tags: ["pdf"],
    jobCategories: ["development"],
  };
  if (securityScore !== undefined) {
    item.securityScore = securityScore;
  }
  return item;
}

function makeExchange({
  query,
  limit = 2,
  page = 1,
  data,
  hasMore,
  total,
  totalExact,
  status = 200,
}) {
  const url = new URL("https://agentskill.sh/api/skills");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  if (page > 1) url.searchParams.set("page", String(page));

  const body = {
    data,
    hasMore,
    ...(total === undefined ? {} : { total }),
    ...(totalExact === undefined ? {} : { totalExact }),
  };

  return {
    request: {
      method: "GET",
      url: url.href,
      auth: "none",
    },
    response: {
      status,
      headers: { "content-type": "application/json" },
      body,
    },
  };
}

function replayConnector(exchanges) {
  const fetch = createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = createAgentskillShConnector({ fetch, now: () => 1700 });
  return { connector, fetch };
}

test("replays multi-page owner-filtered search with empty page then zero-security-score match", async () => {
  const exchanges = [
    makeExchange({
      query: "pdf",
      limit: 2,
      page: 1,
      data: [
        makeSkill({
          slug: "other-org/alpha",
          name: "alpha",
          githubOwner: "other-org",
          securityScore: 95,
        }),
        makeSkill({
          slug: "another-org/beta",
          name: "beta",
          githubOwner: "another-org",
          securityScore: 80,
        }),
      ],
      hasMore: true,
      total: 6,
      totalExact: false,
    }),
    makeExchange({
      query: "pdf",
      limit: 2,
      page: 2,
      data: [
        makeSkill({
          slug: "target-org/gamma",
          name: "gamma",
          githubOwner: "target-org",
          securityScore: 0,
        }),
        makeSkill({
          slug: "other-org/delta",
          name: "delta",
          githubOwner: "other-org",
          securityScore: 70,
        }),
      ],
      hasMore: true,
      total: 11,
      totalExact: false,
    }),
  ];

  const { connector, fetch } = replayConnector(exchanges);
  const page1 = await connector.search({
    text: "pdf",
    owner: "target-org",
    limit: 2,
    page: 1,
  });
  const page2 = await connector.search({
    text: "pdf",
    owner: "target-org",
    limit: 2,
    page: 2,
  });
  fetch.assertComplete?.();

  assert.equal(page1.ok, true);
  assert.equal(page1.results.length, 0);
  assert.equal(page1.more, true);
  assert.equal(page1.dropped, 2);

  assert.equal(page2.ok, true);
  assert.equal(page2.results.length, 1);
  assert.equal(page2.more, true);
  assert.equal(page2.dropped, 1);
  assert.deepEqual(page2.results[0].scores[0], {
    label: "agentskill.sh security score",
    value: 0,
    max: 100,
  });

  const [summary] = summarizeAgentskillFilteredTotals(
    [
      { query: "pdf", page: 1, result: page1 },
      { query: "pdf", page: 2, result: page2 },
    ],
    { ownerFilter: "target-org" },
  );

  assert.equal(summary.query, "pdf");
  assert.equal(summary.ownerFilterApplied, true);
  assert.equal(summary.ownerFilter, "target-org");
  assert.equal(summary.seenMatches, 1);
  assert.equal(summary.droppedCount, 3);
  assert.equal(summary.pagesScanned, 2);
  assert.equal(summary.successfulPages, 2);
  assert.equal(summary.failedPages, 0);
  assert.deepEqual(summary.emptyMatchingPagesWithMore, [1]);
  assert.equal(summary.reachedLaterMatchAfterEmptyPage, true);
  assert.equal(summary.hasMoreResults, true);
  assert.equal(summary.nextPage, 3);
  assert.equal(summary.canContinuePaging, true);
  assert.equal(summary.zeroSecurityScoreCount, 1);
  assert.equal(summary.securityScoreCount, 1);

  assert.deepEqual(summary.sourceTotal.latest, { count: 11, exact: false });
  assert.equal(summary.sourceTotal.status, "approximate");
  assert.equal(summary.sourceTotal.scope, "whole-query");
  assert.equal(summary.sourceTotal.representsExactFilteredCount, false);
  assert.deepEqual(summary.sourceTotal.changes, [
    {
      page: 2,
      kind: "revised",
      previous: { count: 6, exact: false },
      current: { count: 11, exact: false },
    },
  ]);

  assert.equal(summary.filteredCount.seen, 1);
  assert.equal(summary.filteredCount.exactEvidence, "partial-local-scan");
  assert.equal(summary.filteredCount.isExactCompleteScan, false);

  assert.equal(summary.pages.length, 2);
  assert.deepEqual(summary.pages[0], {
    page: 1,
    ok: true,
    sourceTotal: { count: 6, exact: false },
    sourceTotalStatus: "approximate",
    matchedReturned: 0,
    dropped: 2,
    more: true,
    canContinueToNextPage: true,
    securityScoreCount: 0,
    zeroSecurityScoreCount: 0,
  });
  assert.deepEqual(summary.pages[1], {
    page: 2,
    ok: true,
    sourceTotal: { count: 11, exact: false },
    sourceTotalStatus: "approximate",
    matchedReturned: 1,
    dropped: 1,
    more: true,
    canContinueToNextPage: true,
    securityScoreCount: 1,
    zeroSecurityScoreCount: 1,
  });

  const text = formatAgentskillCountSummary(summary);
  assert.match(text, /1 matching skill seen/);
  assert.match(text, /whole-query total ~11 \(approximate/);
  assert.match(text, /page 3/);
  assert.doesNotMatch(text, /exact filtered/i);
});

test("never describes an exact whole-query source total as an exact filtered count when owner filter is applied", async () => {
  const exchanges = [
    makeExchange({
      query: "lint",
      limit: 2,
      page: 1,
      data: [
        makeSkill({
          slug: "other-org/one",
          name: "one",
          githubOwner: "other-org",
          securityScore: 88,
        }),
        makeSkill({
          slug: "target-org/two",
          name: "two",
          githubOwner: "target-org",
          securityScore: 0,
        }),
      ],
      hasMore: false,
      total: 2,
      totalExact: true,
    }),
  ];

  const { connector, fetch } = replayConnector(exchanges);
  const page1 = await connector.search({
    text: "lint",
    owner: "target-org",
    limit: 2,
    page: 1,
  });
  fetch.assertComplete?.();

  const [summary] = summarizeAgentskillFilteredTotals(
    [{ query: "lint", page: 1, result: page1 }],
    { ownerFilter: "target-org" },
  );

  assert.equal(summary.seenMatches, 1);
  assert.equal(summary.droppedCount, 1);
  assert.deepEqual(summary.sourceTotal.latest, { count: 2, exact: true });
  assert.equal(summary.sourceTotal.status, "exact");
  assert.equal(summary.sourceTotal.scope, "whole-query");
  assert.equal(summary.sourceTotal.representsExactFilteredCount, false);
  assert.equal(summary.filteredCount.exactEvidence, "complete-local-scan");
  assert.equal(summary.filteredCount.isExactCompleteScan, true);
  assert.equal(summary.canContinuePaging, false);
  assert.equal(summary.nextPage, null);

  const text = formatAgentskillCountSummary(summary);
  assert.match(text, /1 matching skill seen/);
  assert.match(text, /whole-query total 2 \(unfiltered; not filtered count\)/);
  assert.doesNotMatch(text, /2 matching/);
  assert.doesNotMatch(text, /exact filtered/i);
});

test("handles missing totals without inventing counts or claiming exactness", async () => {
  const exchanges = [
    makeExchange({
      query: "docs",
      limit: 2,
      page: 1,
      data: [
        makeSkill({
          slug: "other-org/doc1",
          name: "doc1",
          githubOwner: "other-org",
          securityScore: 50,
        }),
      ],
      hasMore: true,
    }),
    makeExchange({
      query: "docs",
      limit: 2,
      page: 2,
      data: [
        makeSkill({
          slug: "target-org/doc2",
          name: "doc2",
          githubOwner: "target-org",
          securityScore: 0,
        }),
      ],
      hasMore: false,
    }),
  ];

  const { connector, fetch } = replayConnector(exchanges);
  const page1 = await connector.search({
    text: "docs",
    owner: "target-org",
    limit: 2,
    page: 1,
  });
  const page2 = await connector.search({
    text: "docs",
    owner: "target-org",
    limit: 2,
    page: 2,
  });
  fetch.assertComplete?.();

  const [summary] = summarizeAgentskillFilteredTotals(
    [
      { query: "docs", page: 1, result: page1 },
      { query: "docs", page: 2, result: page2 },
    ],
    { ownerFilter: "target-org" },
  );

  assert.equal(summary.sourceTotal.latest, null);
  assert.equal(summary.sourceTotal.status, "missing");
  assert.equal(summary.sourceTotal.representsExactFilteredCount, false);
  assert.equal(summary.seenMatches, 1);
  assert.equal(summary.zeroSecurityScoreCount, 1);
  assert.equal(summary.reachedLaterMatchAfterEmptyPage, true);
  assert.equal(summary.filteredCount.exactEvidence, "complete-local-scan");

  const text = formatAgentskillCountSummary(summary);
  assert.match(text, /source total unavailable/);
  assert.match(text, /1 matching skill seen/);
});

test("keeps interrupted pages and page gaps from producing a complete-scan claim", async () => {
  const exchanges = [
    makeExchange({
      query: "sql",
      limit: 2,
      page: 1,
      data: [
        makeSkill({
          slug: "other-org/s1",
          name: "s1",
          githubOwner: "other-org",
        }),
      ],
      hasMore: true,
      total: 4,
      totalExact: false,
    }),
    makeExchange({
      query: "sql",
      limit: 2,
      page: 2,
      data: [],
      hasMore: false,
      status: 503,
    }),
  ];

  const { connector, fetch } = replayConnector(exchanges);
  const page1 = await connector.search({
    text: "sql",
    owner: "target-org",
    limit: 2,
    page: 1,
  });
  const page2 = await connector.search({
    text: "sql",
    owner: "target-org",
    limit: 2,
    page: 2,
  });
  fetch.assertComplete?.();

  assert.equal(page1.ok, true);
  assert.equal(page2.ok, false);
  assert.equal(page2.kind, "offline");

  const [interrupted] = summarizeAgentskillFilteredTotals(
    [
      { query: "sql", page: 1, result: page1 },
      { query: "sql", page: 2, result: page2 },
    ],
    { ownerFilter: "target-org" },
  );

  assert.equal(interrupted.failedPages, 1);
  assert.equal(interrupted.successfulPages, 1);
  assert.equal(interrupted.seenMatches, 0);
  assert.equal(interrupted.sourceTotal.representsExactFilteredCount, false);
  assert.equal(interrupted.filteredCount.exactEvidence, "partial-local-scan");
  assert.equal(interrupted.filteredCount.isExactCompleteScan, false);
  assert.equal(interrupted.canContinuePaging, false);
  assert.equal(interrupted.pages[1].ok, false);
  assert.equal(interrupted.pages[1].matchedReturned, null);
  assert.equal(interrupted.pages[1].sourceTotalStatus, "missing");

  const [gapped] = summarizeAgentskillFilteredTotals(
    [
      { query: "sql", page: 1, result: page1 },
      {
        query: "sql",
        page: 3,
        result: {
          ok: true,
          results: [],
          more: false,
          total: { count: 4, exact: true },
          dropped: 0,
        },
      },
    ],
    { ownerFilter: "target-org" },
  );
  assert.equal(gapped.filteredCount.exactEvidence, "partial-local-scan");
  assert.equal(gapped.filteredCount.isExactCompleteScan, false);
  assert.equal(gapped.sourceTotal.representsExactFilteredCount, false);
});

test("handles unfiltered exact match with complete scan separately from filtered queries", () => {
  const [summary] = summarizeAgentskillFilteredTotals([
    {
      query: "all",
      page: 1,
      result: {
        ok: true,
        results: [
          {
            source: "agentskill.sh",
            name: "alpha",
            listingUrl: "https://agentskill.sh/org/alpha",
            provider: "org",
            scores: [
              { label: "agentskill.sh security score", value: 0, max: 100 },
            ],
          },
        ],
        more: false,
        total: { count: 1, exact: true },
        dropped: 0,
      },
    },
  ]);

  assert.equal(summary.ownerFilterApplied, false);
  assert.equal(summary.sourceTotal.status, "exact");
  assert.equal(summary.sourceTotal.representsExactFilteredCount, true);
  assert.equal(summary.filteredCount.isExactCompleteScan, true);
  assert.equal(summary.zeroSecurityScoreCount, 1);
});

test("rejects invalid owner filter option and preserves multi-query independence", () => {
  assert.throws(
    () => summarizeAgentskillFilteredTotals([], { ownerFilter: "   " }),
    RangeError,
  );

  const summaries = summarizeAgentskillFilteredTotals(
    [
      {
        query: "q1",
        page: 1,
        result: {
          ok: true,
          results: [],
          more: true,
          total: { count: 5, exact: false },
          dropped: 1,
        },
      },
      {
        query: "q2",
        page: 1,
        result: {
          ok: true,
          results: [],
          more: false,
          dropped: 0,
        },
      },
      {
        query: "q1",
        page: 2,
        result: {
          ok: true,
          results: [],
          more: false,
          total: { count: 5, exact: true },
          dropped: 0,
        },
      },
    ],
    { ownerFilter: "target-org" },
  );

  assert.equal(summaries.length, 2);
  assert.equal(summaries[0].query, "q1");
  assert.equal(summaries[0].sourceTotal.status, "exact");
  assert.equal(summaries[0].sourceTotal.changes[0].kind, "became-exact");
  assert.equal(summaries[0].sourceTotal.representsExactFilteredCount, false);
  assert.equal(summaries[1].query, "q2");
  assert.equal(summaries[1].sourceTotal.status, "missing");
  assert.equal(summaries[1].sourceTotal.representsExactFilteredCount, false);
});
