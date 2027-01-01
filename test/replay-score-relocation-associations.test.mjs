import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import {
  assertReplayScoreContract,
  checkReplayScoreContract,
} from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";

const source = "synthetic-catalog";
const endpoint = "https://saved.example.test/search";
const listing = (slug, scores, overrides = {}) => ({
  source,
  name: "Shared Display Name",
  listingUrl: `https://saved.example.test/listings/${slug}`,
  scores,
  ...overrides,
});
const score = (value) => ({ label: "rank", value, max: 10 });
const page = (results) => ({ ok: true, results, more: false, dropped: 0 });
const exchange = (pageNumber, results) => ({
  request: {
    method: "GET",
    url: `${endpoint}?page=${pageNumber}`,
    auth: "none",
  },
  response: { status: 200, body: { results } },
});

function replayConnector(pages) {
  const fetch = createReplayFetch(
    {
      exchanges: pages.map(([pageNumber, results]) =>
        exchange(pageNumber, results),
      ),
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = {
    source,
    async search(input) {
      const pageNumber = input.page ?? 1;
      const response = await fetch(`${endpoint}?page=${pageNumber}`, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      const body = JSON.parse(await response.text());
      return {
        ok: response.status === 200,
        ...(response.status === 200
          ? { results: body.results, more: false, dropped: 0 }
          : { kind: body.kind, message: "synthetic failure" }),
      };
    },
  };
  return { connector, fetch };
}

const input = (pageNumber) => ({ text: "saved", page: pageNumber });
const expectation = (rows) => ({
  ok: true,
  listings: rows.map(({ source: rowSource, name, listingUrl, scores }) => ({
    source: rowSource,
    name,
    listingUrl,
    scores,
  })),
});

async function readReplayPages(replay, pages) {
  const results = [];
  for (const [pageNumber] of pages) {
    const result = await replay.connector.search(input(pageNumber));
    assert.equal(result.ok, true);
    results.push(...result.results);
  }
  replay.fetch.assertComplete();
  return results;
}

test("replays score ownership across page relocation and retains duplicate identity uncertainty", async () => {
  const zero = listing("zero", [score(0)]);
  const absent = listing("absent", []);
  const third = listing("third", [score(7)]);
  const repeatedFirst = listing("repeated", [score(2)], { provider: "first" });
  const repeatedSecond = listing("repeated", [score(3)], {
    provider: "second",
  });

  const savedPages = [
    [1, [zero, absent, repeatedFirst]],
    [2, [third, repeatedSecond]],
  ];
  const relocatedPages = [
    [1, [third, absent, repeatedFirst]],
    [2, [zero, repeatedSecond]],
  ];
  const savedReplay = replayConnector(savedPages);
  const relocatedReplay = replayConnector(relocatedPages);
  const stableScoreReport = await assertReplayScoreContract(
    savedReplay.connector,
    savedPages.map(([pageNumber, rows]) => ({
      id: `saved-page-${pageNumber}`,
      input: input(pageNumber),
      expected: expectation(rows),
    })),
  );
  assert.equal(stableScoreReport.passed, 2);
  assert.doesNotThrow(() => savedReplay.fetch.assertComplete());

  const replayedSavedResults = await readReplayPages(
    replayConnector(savedPages),
    savedPages,
  );
  const replayedRelocatedResults = await readReplayPages(
    relocatedReplay,
    relocatedPages,
  );

  const stableAssociations = compareConnectorReplayFieldAssociations(
    page(replayedSavedResults),
    page(replayedRelocatedResults),
  );
  assert.equal(stableAssociations.associationsMatch, true);
  assert.equal(stableAssociations.orderChanged, true);

  const relocation = compareConnectorReplayListingRelocation(
    page(replayedSavedResults),
    page(replayedRelocatedResults),
  );
  assert.equal(relocation.comparable, true);
  assert.deepEqual(
    relocation.matched
      .filter(({ moved }) => moved)
      .map(({ listingUrl }) => listingUrl),
    [zero.listingUrl, third.listingUrl],
  );
  assert.deepEqual(relocation.ambiguous, [
    {
      source,
      listingUrl: repeatedFirst.listingUrl,
      previousPositions: [3, 5],
      nextPositions: [3, 5],
    },
  ]);

  const movedScorePages = [
    [1, [listing("third", [score(0)]), absent, repeatedFirst]],
    [2, [listing("zero", [score(7)]), repeatedSecond]],
  ];
  const movedScoreReplay = replayConnector(movedScorePages);
  const scoreReport = await checkReplayScoreContract(
    movedScoreReplay.connector,
    relocatedPages.map(([pageNumber, rows]) => ({
      id: `moved-score-page-${pageNumber}`,
      input: input(pageNumber),
      expected: expectation(rows),
    })),
  );
  assert.equal(scoreReport.ok, false);
  assert.deepEqual(
    scoreReport.differences.map(
      ({ page: pageNumber, listing: listingUrl, field }) => [
        pageNumber,
        listingUrl,
        field,
      ],
    ),
    [
      [1, third.listingUrl, "scores[0].value"],
      [2, zero.listingUrl, "scores[0].value"],
    ],
  );
  assert.doesNotThrow(() => movedScoreReplay.fetch.assertComplete());

  const ownership = compareConnectorReplayFieldAssociations(
    page(replayedRelocatedResults),
    page(
      await readReplayPages(replayConnector(movedScorePages), movedScorePages),
    ),
  );
  assert.equal(ownership.totals.expectedRows, ownership.totals.actualRows);
  assert.equal(ownership.hasCountMismatches, false);
  assert.deepEqual(
    ownership.mismatchedGroups.map(({ listingUrl, differingFields }) => [
      listingUrl,
      differingFields,
    ]),
    [
      [third.listingUrl, ["scores"]],
      [zero.listingUrl, ["scores"]],
    ],
  );

  const repeatedActualFirst = listing("repeated", [score(4)], {
    provider: "first",
  });
  const repeatedActualSecond = listing("repeated", [score(5)], {
    provider: "second",
  });
  const repeatedAssociations = compareConnectorReplayFieldAssociations(
    page([repeatedFirst, repeatedSecond]),
    page([repeatedActualFirst, repeatedActualSecond]),
  );
  assert.equal(repeatedAssociations.status, "ambiguous");
  assert.equal(repeatedAssociations.hasAmbiguousGroups, true);
  assert.deepEqual(repeatedAssociations.ambiguousGroups[0].differingFields, [
    "provider",
    "scores",
  ]);
});
