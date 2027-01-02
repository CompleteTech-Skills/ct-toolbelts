import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  resultMissingMetadataSection,
  summarizeResultMissingMetadata,
} from "../packages/picker/src/result-missing-metadata.ts";
import { searchSkippedSourceReturn } from "../packages/picker/src/search-skipped-source-return.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const QUERY = "release helper";
const RETURNING_SOURCE = "catalog-returning";
const ZERO_SOURCE = "catalog-zero";
const REMOVED_SOURCE = "catalog-removed";
const PARTIAL_SOURCE = "catalog-partial";

const NAMESAKE_ALPHA = {
  name: "Release helper",
  listingUrl: "https://example.test/alpha/release-helper",
  repo: "github.com/example-alpha/release-helper",
  path: "skills/release-helper",
  description: "Alpha release helper skill.",
  provider: "Alpha Maintainer",
};

const NAMESAKE_BETA = {
  name: "Release helper",
  listingUrl: "https://example.test/beta/release-helper",
  repo: "github.com/example-beta/release-helper",
  path: "skills/release-helper",
  description: "Beta release helper skill.",
  provider: "Beta Maintainer",
};

const UNRELATED_SKILL = {
  name: "Check links",
  listingUrl: "https://example.test/links/check-links",
  repo: "github.com/example-links/check-links",
  path: "skills/check-links",
  description: "Checks links in documentation.",
  provider: "Unrelated Link Team",
};

function makeListing(item, source, scores) {
  return {
    source,
    name: item.name,
    listingUrl: item.listingUrl,
    repo: item.repo,
    path: item.path,
    description: item.description,
    scores,
  };
}

function makePreviousSearch() {
  return {
    query: QUERY,
    requestedSources: [
      RETURNING_SOURCE,
      ZERO_SOURCE,
      REMOVED_SOURCE,
      PARTIAL_SOURCE,
    ],
    outcome: {
      found: [
        {
          source: ZERO_SOURCE,
          results: [
            makeListing(UNRELATED_SKILL, ZERO_SOURCE, [
              { label: "Quality", value: 4, max: 10 },
            ]),
          ],
          more: false,
        },
      ],
      skipped: [
        {
          source: RETURNING_SOURCE,
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: REMOVED_SOURCE,
          reason: "sign-in-needed",
          message: "Source requires sign-in.",
        },
        {
          source: PARTIAL_SOURCE,
          reason: "offline",
          message: "Source is offline.",
        },
      ],
    },
  };
}

function makeCurrentSearch(scorelessItem, zeroScoredItem) {
  return {
    query: QUERY,
    requestedSources: [RETURNING_SOURCE, ZERO_SOURCE, PARTIAL_SOURCE],
    outcome: {
      found: [
        {
          source: RETURNING_SOURCE,
          results: [makeListing(scorelessItem, RETURNING_SOURCE, [])],
          more: false,
        },
        {
          source: ZERO_SOURCE,
          results: [
            makeListing(zeroScoredItem, ZERO_SOURCE, [
              { label: "Quality", value: 0, max: 10 },
            ]),
            makeListing(UNRELATED_SKILL, ZERO_SOURCE, [
              { label: "Quality", value: 4, max: 10 },
            ]),
          ],
          more: false,
        },
      ],
      skipped: [
        {
          source: PARTIAL_SOURCE,
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: Date.UTC(2027, 0, 1, 12, 0, 0),
        },
      ],
    },
  };
}

function toResultRows(combined, providersByRepo) {
  return combined.results.map((merged) => {
    const repo = merged.origin?.repo ?? "";
    const scores = merged.listings.flatMap((listing) =>
      listing.scores.map((score) => ({
        ...score,
        source: listing.source,
      })),
    );
    return {
      id: merged.id,
      kind: "skill",
      name: merged.name,
      description: merged.listings[0]?.description,
      provider: providersByRepo.get(repo) ?? null,
      sources: merged.foundOn,
      trust: "Trust not known",
      scores,
    };
  });
}

function extractResultRowHtml(rendered, index) {
  const pattern = new RegExp(
    `<li id="result-${index}">([\\s\\S]*?)(?=<li id="result-|</ol>)`,
  );
  return rendered.match(pattern)?.[1] ?? "";
}

function extractMetadataRowHtml(rendered, index) {
  const pattern = new RegExp(
    `<li id="missing-metadata-row-${index}">([\\s\\S]*?)(?=<li id="missing-metadata-row-|</ol>)`,
  );
  return rendered.match(pattern)?.[1] ?? "";
}

function assertReconciledSearch(
  previous,
  current,
  scorelessItem,
  zeroScoredItem,
  providersByRepo,
) {
  const returnSummary = searchSkippedSourceReturn(previous, current);
  assert.deepEqual(returnSummary, {
    queryChanged: false,
    contributingMatches: [{ source: RETURNING_SOURCE, count: 1 }],
    answeredWithoutMatches: [],
    continuingFailures: [
      {
        source: PARTIAL_SOURCE,
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: Date.UTC(2027, 0, 1, 12, 0, 0),
      },
    ],
    removedSources: [REMOVED_SOURCE],
    newlySkippedSources: [],
  });

  // A removed source is never classified as a successful empty reply.
  assert.ok(!returnSummary.answeredWithoutMatches.includes(REMOVED_SOURCE));
  assert.ok(
    !returnSummary.contributingMatches.some(
      (entry) => entry.source === REMOVED_SOURCE,
    ),
  );

  const combined = combineSearchResults(current.outcome);
  assert.equal(combined.results.length, 3);
  assert.deepEqual(
    combined.skipped.map((entry) => entry.source),
    [PARTIAL_SOURCE],
  );

  const rows = toResultRows(combined, providersByRepo);
  const missingSummary = summarizeResultMissingMetadata(rows, combined.skipped);
  assert.equal(missingSummary.rows.length, 3);
  assert.deepEqual(
    missingSummary.skipped.map((entry) => entry.source),
    [PARTIAL_SOURCE],
  );

  const scorelessIndex = missingSummary.rows.findIndex(
    (row) => row.provider === scorelessItem.provider,
  );
  const zeroScoredIndex = missingSummary.rows.findIndex(
    (row) => row.provider === zeroScoredItem.provider,
  );
  const unrelatedIndex = missingSummary.rows.findIndex(
    (row) => row.provider === UNRELATED_SKILL.provider,
  );
  assert.ok(scorelessIndex >= 0, "scoreless namesake row exists");
  assert.ok(zeroScoredIndex >= 0, "zero-scored namesake row exists");
  assert.ok(unrelatedIndex >= 0, "unrelated skill row exists");
  assert.notEqual(scorelessIndex, zeroScoredIndex);

  const scorelessRow = missingSummary.rows[scorelessIndex];
  assert.deepEqual(scorelessRow.sources, [RETURNING_SOURCE]);
  assert.deepEqual(scorelessRow.scoredSources, []);
  assert.deepEqual(scorelessRow.sourcesWithoutScore, [RETURNING_SOURCE]);
  assert.deepEqual(scorelessRow.scores, []);
  assert.equal(scorelessRow.missingProvider, false);

  const zeroScoredRow = missingSummary.rows[zeroScoredIndex];
  assert.deepEqual(zeroScoredRow.sources, [ZERO_SOURCE]);
  assert.deepEqual(zeroScoredRow.scoredSources, [ZERO_SOURCE]);
  assert.deepEqual(zeroScoredRow.sourcesWithoutScore, []);
  assert.deepEqual(zeroScoredRow.scores, [
    { source: ZERO_SOURCE, label: "Quality", value: 0, max: 10 },
  ]);
  assert.equal(zeroScoredRow.missingProvider, false);

  const unrelatedRow = missingSummary.rows[unrelatedIndex];
  assert.equal(unrelatedRow.provider, UNRELATED_SKILL.provider);
  assert.deepEqual(unrelatedRow.sources, [ZERO_SOURCE]);
  assert.deepEqual(unrelatedRow.scoredSources, [ZERO_SOURCE]);
  assert.deepEqual(unrelatedRow.sourcesWithoutScore, []);

  // Rendered missing metadata section reconciles with returnSummary.
  const metadataHtml = renderNodes([
    resultMissingMetadataSection(rows, combined.skipped),
  ]);
  assert.match(metadataHtml, /catalog-partial: Rate limit reached/);
  assert.ok(!metadataHtml.includes(REMOVED_SOURCE));
  assert.ok(!metadataHtml.includes("No sources were skipped"));

  const scorelessMetaHtml = extractMetadataRowHtml(
    metadataHtml,
    scorelessIndex,
  );
  assert.ok(scorelessMetaHtml.includes(scorelessItem.provider));
  assert.ok(
    scorelessMetaHtml.includes(
      `${RETURNING_SOURCE}: Listed this item without a score.`,
    ),
  );
  assert.ok(!scorelessMetaHtml.includes("Quality 0 / 10"));

  const zeroScoredMetaHtml = extractMetadataRowHtml(
    metadataHtml,
    zeroScoredIndex,
  );
  assert.ok(zeroScoredMetaHtml.includes(zeroScoredItem.provider));
  assert.ok(zeroScoredMetaHtml.includes(`${ZERO_SOURCE}: Quality 0 / 10`));
  assert.ok(!zeroScoredMetaHtml.includes("Listed this item without a score."));

  const unrelatedMetaHtml = extractMetadataRowHtml(
    metadataHtml,
    unrelatedIndex,
  );
  assert.ok(unrelatedMetaHtml.includes(UNRELATED_SKILL.provider));

  // Rendered search view reconciles partial state, scores, and providers.
  const searchState = searchStateFrom(
    QUERY,
    rows,
    combined.skipped,
    current.outcome.found.length,
  );
  assert.equal(searchState.state, "results");
  const view = searchView({
    ...searchState,
    selectedIds: [scorelessRow.id, zeroScoredRow.id, unrelatedRow.id],
  });
  const searchHtml = renderNodes(view.body);
  assert.match(searchHtml, /<h2>Partial results<\/h2>/);
  assert.match(searchHtml, /catalog-partial: Rate limit reached/);
  assert.ok(!searchHtml.includes(REMOVED_SOURCE));
  assert.match(view.announcement ?? "", /3 results, 1 skipped source\./);

  const renderedResultCount = [...searchHtml.matchAll(/<li id="result-\d+">/g)]
    .length;
  assert.equal(renderedResultCount, 3);

  const scorelessSearchHtml = extractResultRowHtml(searchHtml, scorelessIndex);
  assert.ok(scorelessSearchHtml.includes(scorelessItem.provider));
  assert.ok(scorelessSearchHtml.includes(RETURNING_SOURCE));
  assert.ok(!scorelessSearchHtml.includes("Quality 0 / 10"));
  assert.ok(!scorelessSearchHtml.includes("0 / 10"));

  const zeroScoredSearchHtml = extractResultRowHtml(
    searchHtml,
    zeroScoredIndex,
  );
  assert.ok(zeroScoredSearchHtml.includes(zeroScoredItem.provider));
  assert.ok(zeroScoredSearchHtml.includes(ZERO_SOURCE));
  assert.ok(zeroScoredSearchHtml.includes(`${ZERO_SOURCE}: Quality 0 / 10`));

  const unrelatedSearchHtml = extractResultRowHtml(searchHtml, unrelatedIndex);
  assert.ok(unrelatedSearchHtml.includes(UNRELATED_SKILL.provider));

  // Selection summary preserves both namesakes and the unrelated provider.
  const selectionSummary =
    searchHtml.match(
      /<section id="selection-summary">([\s\S]*?)<\/section>/,
    )?.[1] ?? "";
  assert.ok(selectionSummary.includes(NAMESAKE_ALPHA.provider));
  assert.ok(selectionSummary.includes(NAMESAKE_BETA.provider));
  assert.ok(selectionSummary.includes(UNRELATED_SKILL.provider));

  return {
    resultCount: combined.results.length,
    scorelessRepo: scorelessItem.repo,
    zeroScoredRepo: zeroScoredItem.repo,
    scorelessProvider: scorelessRow.provider,
    zeroScoredProvider: zeroScoredRow.provider,
  };
}

test("reconciles skipped-source return without row metadata across namesake swap", () => {
  const providersByRepo = new Map([
    [NAMESAKE_ALPHA.repo, NAMESAKE_ALPHA.provider],
    [NAMESAKE_BETA.repo, NAMESAKE_BETA.provider],
    [UNRELATED_SKILL.repo, UNRELATED_SKILL.provider],
  ]);
  const previous = makePreviousSearch();

  // First assignment: returning source lists alpha with no score; zero source lists beta with 0.
  const firstCurrent = makeCurrentSearch(NAMESAKE_ALPHA, NAMESAKE_BETA);
  const first = assertReconciledSearch(
    previous,
    firstCurrent,
    NAMESAKE_ALPHA,
    NAMESAKE_BETA,
    providersByRepo,
  );

  // Second assignment: swap which source lists each namesake.
  const swappedCurrent = makeCurrentSearch(NAMESAKE_BETA, NAMESAKE_ALPHA);
  const swapped = assertReconciledSearch(
    previous,
    swappedCurrent,
    NAMESAKE_BETA,
    NAMESAKE_ALPHA,
    providersByRepo,
  );

  assert.equal(first.resultCount, swapped.resultCount);
  assert.equal(first.scorelessRepo, swapped.zeroScoredRepo);
  assert.equal(first.zeroScoredRepo, swapped.scorelessRepo);
  assert.equal(first.scorelessProvider, NAMESAKE_ALPHA.provider);
  assert.equal(swapped.zeroScoredProvider, NAMESAKE_ALPHA.provider);
  assert.equal(first.zeroScoredProvider, NAMESAKE_BETA.provider);
  assert.equal(swapped.scorelessProvider, NAMESAKE_BETA.provider);
});

test("never reports a removed source as a successful empty reply when returning source is empty", () => {
  const previous = makePreviousSearch();
  const current = {
    query: QUERY,
    requestedSources: [RETURNING_SOURCE, ZERO_SOURCE, PARTIAL_SOURCE],
    outcome: {
      found: [
        { source: RETURNING_SOURCE, results: [], more: false },
        {
          source: ZERO_SOURCE,
          results: [
            makeListing(UNRELATED_SKILL, ZERO_SOURCE, [
              { label: "Quality", value: 0, max: 10 },
            ]),
          ],
          more: false,
        },
      ],
      skipped: [
        {
          source: PARTIAL_SOURCE,
          reason: "offline",
          message: "Source is offline.",
        },
      ],
    },
  };

  const summary = searchSkippedSourceReturn(previous, current);
  assert.deepEqual(summary.answeredWithoutMatches, [RETURNING_SOURCE]);
  assert.deepEqual(summary.removedSources, [REMOVED_SOURCE]);
  assert.ok(!summary.answeredWithoutMatches.includes(REMOVED_SOURCE));
});
