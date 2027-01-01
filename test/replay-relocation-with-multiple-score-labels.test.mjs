import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";

const endpoint = "https://saved.example.test/search";
const source = "synthetic-catalog";
const sharedUrl = "https://listings.example.test/shared";
const movedUrl = "https://listings.example.test/moved";
const missingScoreUrl = "https://listings.example.test/missing-score";

const listing = (listingUrl, scores, overrides = {}) => ({
  source,
  name: "Synthetic listing",
  listingUrl,
  scores,
  ...overrides,
});

const success = (results) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
});

const score = (label, value) => ({ label, value });

function exchange(page, results, { status = 200, failureKind } = {}) {
  return {
    request: {
      method: "GET",
      url: `${endpoint}?page=${page}`,
      auth: "none",
    },
    response:
      status === 200
        ? { status, body: { results } }
        : { status, body: { kind: failureKind } },
  };
}

function replayRecording(exchanges) {
  const fetch = createReplayFetch(
    { exchanges },
    {
      mode: "sequential",
      trackCompletion: true,
    },
  );
  const connector = {
    source,
    async search({ page = 1 }) {
      const response = await fetch(`${endpoint}?page=${page}`, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      const body = JSON.parse(await response.text());
      if (response.status >= 500) {
        return {
          ok: false,
          kind: body.kind,
          message: `Synthetic page ${page} recording failed.`,
        };
      }
      return success(body.results);
    },
  };
  return { connector, fetch };
}

async function readPages(recording, pageNumbers) {
  const rows = [];
  const results = [];
  for (const page of pageNumbers) {
    const result = await recording.connector.search({
      text: "synthetic",
      page,
    });
    results.push(result);
    if (result.ok) rows.push(...result.results);
  }
  recording.fetch.assertComplete();
  return { rows, results };
}

test("replayed relocation, score-label swaps, repeated identities, and failed second recording keep evidence scoped", async () => {
  const movedBefore = listing(movedUrl, [
    score("quality", 8),
    score("coverage", 3),
  ]);
  const movedAfter = listing(movedUrl, [
    score("quality", 3),
    score("coverage", 8),
  ]);
  const sharedFirst = listing(sharedUrl, [score("quality", 4)], {
    name: "Repeated listing",
  });
  const sharedSecond = listing(sharedUrl, [score("quality", 6)], {
    name: "Repeated listing",
  });
  const sharedFirstAfter = listing(sharedUrl, [score("quality", 5)], {
    name: "Repeated listing",
  });
  const sharedSecondAfter = listing(sharedUrl, [score("quality", 7)], {
    name: "Repeated listing",
  });
  const missingBefore = listing(missingScoreUrl, [score("quality", 5)]);
  const missingAfter = listing(missingScoreUrl, []);
  const otherSourceNamesake = listing(sharedUrl, [score("quality", 4)], {
    source: "synthetic-other-catalog",
    name: "Shared variant one",
  });

  const firstRecording = replayRecording([
    exchange(1, [movedBefore, sharedFirst, otherSourceNamesake]),
    exchange(2, [missingBefore, sharedSecond]),
  ]);
  const secondRecording = replayRecording([
    exchange(1, [sharedFirstAfter, otherSourceNamesake, missingAfter]),
    exchange(2, [movedAfter, sharedSecondAfter]),
  ]);

  const first = await readPages(firstRecording, [1, 2]);
  const second = await readPages(secondRecording, [1, 2]);
  const previous = success(first.rows);
  const next = success(second.rows);

  const relocation = compareConnectorReplayListingRelocation(previous, next);
  assert.equal(relocation.comparable, true);
  assert.deepEqual(
    relocation.matched.map(
      ({
        source: rowSource,
        listingUrl,
        previousPosition,
        nextPosition,
        moved,
        changedFields,
      }) => ({
        source: rowSource,
        listingUrl,
        previousPosition,
        nextPosition,
        moved,
        changedFields,
      }),
    ),
    [
      {
        source,
        listingUrl: movedUrl,
        previousPosition: 1,
        nextPosition: 4,
        moved: true,
        changedFields: ["scores"],
      },
      {
        source: "synthetic-other-catalog",
        listingUrl: sharedUrl,
        previousPosition: 3,
        nextPosition: 2,
        moved: true,
        changedFields: [],
      },
      {
        source,
        listingUrl: missingScoreUrl,
        previousPosition: 4,
        nextPosition: 3,
        moved: true,
        changedFields: ["scores"],
      },
    ],
  );
  assert.deepEqual(relocation.ambiguous, [
    {
      source,
      listingUrl: sharedUrl,
      previousPositions: [2, 5],
      nextPositions: [1, 5],
    },
  ]);

  const associations = compareConnectorReplayFieldAssociations(previous, next);
  assert.equal(associations.comparable, true);
  assert.equal(associations.hasFieldMismatches, true);
  assert.equal(associations.hasAmbiguousGroups, true);
  const movedAssociation = associations.mismatchedGroups.find(
    (group) => group.source === source && group.listingUrl === movedUrl,
  );
  assert.deepEqual(movedAssociation?.differingFields, ["scores"]);
  const missingScoreAssociation = associations.mismatchedGroups.find(
    (group) => group.source === source && group.listingUrl === missingScoreUrl,
  );
  assert.deepEqual(missingScoreAssociation?.differingFields, ["scores"]);
  const repeatedAssociation = associations.ambiguousGroups.find(
    (group) => group.source === source && group.listingUrl === sharedUrl,
  );
  assert.ok(repeatedAssociation);
  assert.equal(repeatedAssociation.expectedCount, 2);
  assert.equal(repeatedAssociation.actualCount, 2);
  assert.deepEqual(repeatedAssociation.differingFields, ["scores"]);

  const multiplicity = compareConnectorReplayListingMultiplicity(
    previous,
    next,
  );
  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.multisetMatches, false);
  assert.equal(multiplicity.totals.expectedRows, 5);
  assert.equal(multiplicity.totals.actualRows, 5);
  const repeatedMultiplicity = multiplicity.groups.find(
    (group) => group.source === source && group.listingUrl === sharedUrl,
  );
  assert.equal(repeatedMultiplicity?.expectedCount, 2);
  assert.equal(repeatedMultiplicity?.actualCount, 2);
  assert.equal(repeatedMultiplicity?.missingCount, 2);
  assert.equal(repeatedMultiplicity?.extraCount, 2);
  const namesakeMultiplicity = multiplicity.groups.find(
    (group) =>
      group.source === "synthetic-other-catalog" &&
      group.listingUrl === sharedUrl,
  );
  assert.equal(namesakeMultiplicity?.expectedCount, 1);
  assert.equal(namesakeMultiplicity?.actualCount, 1);
  assert.equal(namesakeMultiplicity?.missingCount, 0);
  assert.equal(namesakeMultiplicity?.extraCount, 0);

  const failedSecondRecording = replayRecording([
    exchange(1, [movedAfter]),
    exchange(2, [], { status: 503, failureKind: "offline" }),
  ]);
  const failedPages = await readPages(failedSecondRecording, [1, 2]);
  assert.deepEqual(failedPages.results[1], {
    ok: false,
    kind: "offline",
    message: "Synthetic page 2 recording failed.",
  });
  assert.deepEqual(failedSecondRecording.fetch.remainingPositions, []);
  assert.deepEqual(
    compareConnectorReplayListingRelocation(previous, failedPages.results[1]),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: true,
      nextOk: false,
    },
  );
  const failedAssociation = compareConnectorReplayFieldAssociations(
    previous,
    failedPages.results[1],
  );
  assert.equal(failedAssociation.comparable, false);
  assert.equal(failedAssociation.actual.failureKind, "offline");
  const failedMultiplicity = compareConnectorReplayListingMultiplicity(
    previous,
    failedPages.results[1],
  );
  assert.equal(failedMultiplicity.comparable, false);
  assert.equal(failedMultiplicity.actual.failureKind, "offline");
});
