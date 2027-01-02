import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import {
  formatAgentskillCountSummary,
  summarizeAgentskillFilteredTotals,
} from "../packages/core/src/agentskill-filtered-total-evidence.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";

const QUERY = "reused";
const LIMIT = 2;
const SHARED_SLUG = "shared/reused-skill";
const SHARED_URL = `https://agentskill.sh/${SHARED_SLUG}`;
const SECURITY_SCORE_LABEL = "agentskill.sh security score";

function makeSkill({
  slug,
  name,
  githubOwner,
  githubRepo,
  githubPath,
  securityScore,
  score = 0,
  ratingCount = 0,
  installCount = 1,
  githubStars = 10,
  githubSha = "0123456789abcdef0123456789abcdef01234567",
}) {
  const item = {
    slug,
    name,
    owner: githubOwner,
    description: "Synthetic skill listing for offline owner-turnover replay.",
    githubOwner,
    githubRepo,
    githubBranch: "main",
    githubPath,
    githubSha,
    repositoryUrl: `https://github.com/${githubOwner}/${githubRepo}`,
    sourceType: "github",
    category: "development",
    jobCategories: ["development"],
    jobRoles: ["backend-developer"],
    platforms: ["codex", "claude-code"],
    skillTypes: ["api"],
    tools: ["other:synthetic-tool-1"],
    tags: [QUERY],
    score,
    ratingCount,
    installCount,
    githubStars,
    securityIssues: [],
    contentQualityScore: 67,
    isVerified: false,
    isFeatured: false,
    claimed: false,
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    lastCrawledAt: "2026-05-01T00:00:00.000Z",
    lastAnalyzedAt: "2026-05-01T00:00:00.000Z",
  };
  if (securityScore !== undefined) {
    item.securityScore = securityScore;
  }
  return item;
}

function makeExchange({
  query = QUERY,
  limit = LIMIT,
  page = 1,
  data,
  total,
  totalPages,
  hasMore,
  totalExact,
}) {
  const url = new URL("https://agentskill.sh/api/skills");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  if (page > 1) url.searchParams.set("page", String(page));

  return {
    request: {
      method: "GET",
      url: url.href,
      auth: "none",
    },
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: {
        data,
        total,
        page,
        limit,
        totalPages,
        hasMore,
        totalExact,
      },
    },
  };
}

function makeBeforeTurnoverExchanges() {
  return [
    makeExchange({
      page: 1,
      data: [
        makeSkill({
          slug: "owner-gamma/other-one",
          name: "other-one",
          githubOwner: "owner-gamma",
          githubRepo: "gamma-skills",
          githubPath: "skills/other-one/SKILL.md",
          securityScore: 92,
          score: 4,
          ratingCount: 2,
          installCount: 15,
          githubStars: 20,
        }),
        makeSkill({
          slug: "owner-delta/other-two",
          name: "other-two",
          githubOwner: "owner-delta",
          githubRepo: "delta-skills",
          githubPath: "skills/other-two/SKILL.md",
          securityScore: 85,
          score: 3,
          ratingCount: 1,
          installCount: 22,
          githubStars: 30,
        }),
      ],
      total: 6,
      totalPages: 2,
      hasMore: true,
      totalExact: false,
    }),
    makeExchange({
      page: 2,
      data: [
        makeSkill({
          slug: SHARED_SLUG,
          name: "reused-skill",
          githubOwner: "owner-alpha",
          githubRepo: "alpha-skills",
          githubPath: "skills/reused-skill/SKILL.md",
          securityScore: 0,
          score: 5,
          ratingCount: 3,
          installCount: 42,
          githubStars: 17,
          githubSha: "1111111111111111111111111111111111111111",
        }),
        makeSkill({
          slug: "owner-delta/other-three",
          name: "other-three",
          githubOwner: "owner-delta",
          githubRepo: "delta-skills",
          githubPath: "skills/other-three/SKILL.md",
          securityScore: 77,
          score: 2,
          ratingCount: 1,
          installCount: 8,
          githubStars: 5,
        }),
      ],
      total: 4,
      totalPages: 2,
      hasMore: false,
      totalExact: true,
    }),
  ];
}

function makeAfterTurnoverExchanges(replacementScore) {
  return [
    makeExchange({
      page: 1,
      data: [
        makeSkill({
          slug: "owner-gamma/other-one",
          name: "other-one",
          githubOwner: "owner-gamma",
          githubRepo: "gamma-skills",
          githubPath: "skills/other-one/SKILL.md",
          securityScore: 92,
          score: 4,
          ratingCount: 2,
          installCount: 15,
          githubStars: 20,
        }),
        makeSkill({
          slug: "owner-delta/other-two",
          name: "other-two",
          githubOwner: "owner-delta",
          githubRepo: "delta-skills",
          githubPath: "skills/other-two/SKILL.md",
          securityScore: 85,
          score: 3,
          ratingCount: 1,
          installCount: 22,
          githubStars: 30,
        }),
      ],
      total: 5,
      totalPages: 2,
      hasMore: true,
      totalExact: false,
    }),
    makeExchange({
      page: 2,
      data: [
        makeSkill({
          slug: SHARED_SLUG,
          name: "reused-skill",
          githubOwner: "owner-beta",
          githubRepo: "beta-skills",
          githubPath: "skills/reused-skill/SKILL.md",
          securityScore: replacementScore,
          score: 9,
          ratingCount: 8,
          installCount: 99,
          githubStars: 55,
          githubSha: "2222222222222222222222222222222222222222",
        }),
        makeSkill({
          slug: "owner-delta/other-three",
          name: "other-three",
          githubOwner: "owner-delta",
          githubRepo: "delta-skills",
          githubPath: "skills/other-three/SKILL.md",
          securityScore: 77,
          score: 2,
          ratingCount: 1,
          installCount: 8,
          githubStars: 5,
        }),
      ],
      total: 4,
      totalPages: 2,
      hasMore: false,
      totalExact: true,
    }),
  ];
}

async function replayOwnerSearch({ exchanges, owner }) {
  const fetch = createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = createAgentskillShConnector({ fetch, now: () => 1700 });
  const page1 = await connector.search({
    text: QUERY,
    owner,
    limit: LIMIT,
    page: 1,
  });
  const page2 = await connector.search({
    text: QUERY,
    owner,
    limit: LIMIT,
    page: 2,
  });
  fetch.assertComplete?.();

  assert.equal(page1.ok, true);
  assert.equal(page2.ok, true);

  const [summary] = summarizeAgentskillFilteredTotals(
    [
      { query: QUERY, page: 1, result: page1 },
      { query: QUERY, page: 2, result: page2 },
    ],
    { ownerFilter: owner },
  );
  return {
    page1,
    page2,
    retainedRows: [...page1.results, ...page2.results],
    summary,
    formatted: formatAgentskillCountSummary(summary),
  };
}

test("reused listing URL keeps right score and filtered evidence across owner turnover", async () => {
  const before = makeBeforeTurnoverExchanges();
  const after = makeAfterTurnoverExchanges(undefined);

  const alphaBefore = await replayOwnerSearch({
    exchanges: before,
    owner: "owner-alpha",
  });
  const betaBefore = await replayOwnerSearch({
    exchanges: before,
    owner: "owner-beta",
  });
  const alphaAfter = await replayOwnerSearch({
    exchanges: after,
    owner: "owner-alpha",
  });
  const betaAfter = await replayOwnerSearch({
    exchanges: after,
    owner: "owner-beta",
  });

  // Before turnover: owner-alpha sees an empty page 1, then its zero-scored row on page 2.
  assert.equal(alphaBefore.summary.seenMatches, 1);
  assert.equal(alphaBefore.summary.droppedCount, 3);
  assert.deepEqual(alphaBefore.summary.emptyMatchingPagesWithMore, [1]);
  assert.equal(alphaBefore.summary.reachedLaterMatchAfterEmptyPage, true);
  assert.equal(alphaBefore.summary.securityScoreCount, 1);
  assert.equal(alphaBefore.summary.zeroSecurityScoreCount, 1);
  assert.deepEqual(alphaBefore.summary.sourceTotal.latest, {
    count: 4,
    exact: true,
  });
  assert.equal(alphaBefore.summary.sourceTotal.scope, "whole-query");
  assert.equal(
    alphaBefore.summary.sourceTotal.representsExactFilteredCount,
    false,
  );
  assert.equal(
    alphaBefore.summary.filteredCount.exactEvidence,
    "complete-local-scan",
  );
  assert.deepEqual(alphaBefore.summary.pages[0], {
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
  assert.deepEqual(alphaBefore.summary.pages[1], {
    page: 2,
    ok: true,
    sourceTotal: { count: 4, exact: true },
    sourceTotalStatus: "exact",
    matchedReturned: 1,
    dropped: 1,
    more: false,
    canContinueToNextPage: false,
    securityScoreCount: 1,
    zeroSecurityScoreCount: 1,
  });
  assert.match(alphaBefore.formatted, /1 matching skill seen/);
  assert.match(
    alphaBefore.formatted,
    /whole-query total 4 \(unfiltered; not filtered count\)/,
  );

  assert.equal(alphaBefore.retainedRows.length, 1);
  const alphaRow = alphaBefore.retainedRows[0];
  assert.equal(alphaRow.listingUrl, SHARED_URL);
  assert.equal(alphaRow.provider, "owner-alpha");
  assert.equal(alphaRow.repo, "github.com/owner-alpha/alpha-skills");
  assert.equal(alphaRow.path, "skills/reused-skill");
  assert.deepEqual(alphaRow.scores, [
    { label: SECURITY_SCORE_LABEL, value: 0, max: 100 },
    { label: "installCount", value: 42 },
    { label: "githubStars", value: 17 },
  ]);

  // Before turnover: owner-beta has no matching rows on either page.
  assert.equal(betaBefore.summary.seenMatches, 0);
  assert.equal(betaBefore.summary.droppedCount, 4);
  assert.deepEqual(betaBefore.summary.emptyMatchingPagesWithMore, [1]);
  assert.equal(betaBefore.summary.reachedLaterMatchAfterEmptyPage, false);
  assert.equal(betaBefore.summary.securityScoreCount, 0);
  assert.equal(betaBefore.summary.zeroSecurityScoreCount, 0);
  assert.equal(
    betaBefore.summary.sourceTotal.representsExactFilteredCount,
    false,
  );
  assert.deepEqual(betaBefore.retainedRows, []);

  // After turnover: owner-alpha no longer owns the reused URL and sees zero matches.
  assert.equal(alphaAfter.summary.seenMatches, 0);
  assert.equal(alphaAfter.summary.droppedCount, 4);
  assert.deepEqual(alphaAfter.summary.emptyMatchingPagesWithMore, [1]);
  assert.equal(alphaAfter.summary.reachedLaterMatchAfterEmptyPage, false);
  assert.equal(alphaAfter.summary.securityScoreCount, 0);
  assert.equal(alphaAfter.summary.zeroSecurityScoreCount, 0);
  assert.deepEqual(alphaAfter.summary.sourceTotal.latest, {
    count: 4,
    exact: true,
  });
  assert.equal(alphaAfter.summary.sourceTotal.scope, "whole-query");
  assert.equal(
    alphaAfter.summary.sourceTotal.representsExactFilteredCount,
    false,
  );
  assert.deepEqual(alphaAfter.summary.pages[0], {
    page: 1,
    ok: true,
    sourceTotal: { count: 5, exact: false },
    sourceTotalStatus: "approximate",
    matchedReturned: 0,
    dropped: 2,
    more: true,
    canContinueToNextPage: true,
    securityScoreCount: 0,
    zeroSecurityScoreCount: 0,
  });
  assert.deepEqual(alphaAfter.summary.pages[1], {
    page: 2,
    ok: true,
    sourceTotal: { count: 4, exact: true },
    sourceTotalStatus: "exact",
    matchedReturned: 0,
    dropped: 2,
    more: false,
    canContinueToNextPage: false,
    securityScoreCount: 0,
    zeroSecurityScoreCount: 0,
  });
  assert.match(alphaAfter.formatted, /0 matching skills seen/);
  assert.match(
    alphaAfter.formatted,
    /whole-query total 4 \(unfiltered; not filtered count\)/,
  );
  assert.deepEqual(alphaAfter.retainedRows, []);

  // After turnover: owner-beta sees an empty page 1, then the replacement row with missing score.
  assert.equal(betaAfter.summary.seenMatches, 1);
  assert.equal(betaAfter.summary.droppedCount, 3);
  assert.deepEqual(betaAfter.summary.emptyMatchingPagesWithMore, [1]);
  assert.equal(betaAfter.summary.reachedLaterMatchAfterEmptyPage, true);
  assert.equal(betaAfter.summary.securityScoreCount, 0);
  assert.equal(betaAfter.summary.zeroSecurityScoreCount, 0);
  assert.deepEqual(betaAfter.summary.sourceTotal.latest, {
    count: 4,
    exact: true,
  });
  assert.equal(betaAfter.summary.sourceTotal.scope, "whole-query");
  assert.equal(
    betaAfter.summary.sourceTotal.representsExactFilteredCount,
    false,
  );
  assert.deepEqual(betaAfter.summary.pages[1], {
    page: 2,
    ok: true,
    sourceTotal: { count: 4, exact: true },
    sourceTotalStatus: "exact",
    matchedReturned: 1,
    dropped: 1,
    more: false,
    canContinueToNextPage: false,
    securityScoreCount: 0,
    zeroSecurityScoreCount: 0,
  });
  assert.match(betaAfter.formatted, /1 matching skill seen/);
  assert.match(
    betaAfter.formatted,
    /whole-query total 4 \(unfiltered; not filtered count\)/,
  );

  assert.equal(betaAfter.retainedRows.length, 1);
  const betaRow = betaAfter.retainedRows[0];
  assert.equal(betaRow.listingUrl, SHARED_URL);
  assert.equal(betaRow.provider, "owner-beta");
  assert.equal(betaRow.repo, "github.com/owner-beta/beta-skills");
  assert.equal(betaRow.path, "skills/reused-skill");
  assert.deepEqual(betaRow.scores, [
    { label: "installCount", value: 99 },
    { label: "githubStars", value: 55 },
  ]);
  assert.equal(
    betaRow.scores.some((entry) => entry.label === SECURITY_SCORE_LABEL),
    false,
  );

  // Confirm retained rows from both searches stay distinct when combined.
  const combined = combineSearchResults({
    found: [
      {
        source: "agentskill.sh",
        results: [alphaRow, betaRow],
        more: false,
      },
    ],
    skipped: [],
  });
  assert.equal(combined.results.length, 2);
  const alphaGroup = combined.results.find(
    (group) => group.origin?.repo === "github.com/owner-alpha/alpha-skills",
  );
  const betaGroup = combined.results.find(
    (group) => group.origin?.repo === "github.com/owner-beta/beta-skills",
  );
  assert.ok(alphaGroup && betaGroup);
  assert.notEqual(alphaGroup.id, betaGroup.id);
  assert.deepEqual(alphaGroup.listings[0].scores, [
    { label: SECURITY_SCORE_LABEL, value: 0, max: 100 },
    { label: "installCount", value: 42 },
    { label: "githubStars", value: 17 },
  ]);
  assert.deepEqual(betaGroup.listings[0].scores, [
    { label: "installCount", value: 99 },
    { label: "githubStars", value: 55 },
  ]);
});

test("omitted, null, and out-of-range replacement scores stay absent under case-insensitive owner filter", async () => {
  for (const replacementScore of [undefined, null, 101]) {
    const replay = await replayOwnerSearch({
      exchanges: makeAfterTurnoverExchanges(replacementScore),
      owner: "OWNER-BETA",
    });

    assert.equal(replay.summary.seenMatches, 1);
    assert.equal(replay.summary.droppedCount, 3);
    assert.equal(replay.summary.securityScoreCount, 0);
    assert.equal(replay.summary.zeroSecurityScoreCount, 0);
    assert.equal(
      replay.summary.sourceTotal.representsExactFilteredCount,
      false,
    );
    assert.equal(replay.retainedRows.length, 1);

    const row = replay.retainedRows[0];
    assert.equal(row.listingUrl, SHARED_URL);
    assert.equal(row.provider, "owner-beta");
    assert.deepEqual(row.scores, [
      { label: "installCount", value: 99 },
      { label: "githubStars", value: 55 },
    ]);
  }
});
