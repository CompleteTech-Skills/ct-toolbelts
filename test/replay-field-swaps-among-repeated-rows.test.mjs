import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";

const SHARED_URL = "https://listings.example.test/tools/shared";
const REPLAY_EXPECTED_URL = "https://synthetic.example/search?q=expected";
const REPLAY_ACTUAL_URL = "https://synthetic.example/search?q=actual";

function makeListing(overrides = {}) {
  const checked = checkListing({
    source: "synthetic-a",
    name: "Shared Tool",
    listingUrl: SHARED_URL,
    description: "Synthetic tool listing for offline replay checks.",
    provider: "Provider Shared",
    path: "skills/shared",
    sourceVersion: "1.0.0",
    scores: [{ label: "quality", value: 8, max: 10 }],
    tags: ["shared-task"],
    categories: ["common"],
    ...overrides,
  });
  assert.ok(checked, "synthetic fixture listing must pass checkListing");
  return checked;
}

function makeOkPayload(results, dropped = 0, more = false) {
  return { results, dropped, more };
}

async function replayConnectorResult(requestUrl, response) {
  const fetch = createReplayFetch(
    {
      exchanges: [
        {
          purpose: "synthetic-replay",
          request: { method: "GET", url: requestUrl, auth: "none" },
          response,
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );

  const reply = await requestJson(fetch, requestUrl, { now: () => 0 });
  fetch.assertComplete();

  if (!reply.ok) {
    return reply;
  }
  if (
    typeof reply.body !== "object" ||
    reply.body === null ||
    !Array.isArray(reply.body.results)
  ) {
    return {
      ok: false,
      kind: "bad-response",
      message: "Synthetic replay returned an unexpected body.",
    };
  }
  const results = [];
  for (const raw of reply.body.results) {
    const checked = checkListing(raw);
    assert.ok(checked, "replayed listing must pass checkListing");
    results.push(checked);
  }
  return {
    ok: true,
    results,
    dropped: reply.body.dropped ?? 0,
    more: reply.body.more ?? false,
  };
}

async function replayPair(expectedPayload, actualPayload) {
  const expected = await replayConnectorResult(REPLAY_EXPECTED_URL, {
    status: 200,
    body: expectedPayload,
  });
  const actual = await replayConnectorResult(REPLAY_ACTUAL_URL, {
    status: 200,
    body: actualPayload,
  });
  return {
    expected,
    actual,
    multiplicity: compareConnectorReplayListingMultiplicity(expected, actual),
    associations: compareConnectorReplayFieldAssociations(expected, actual),
  };
}

function sortedCounts(values) {
  const counts = new Map();
  for (const value of values) {
    const key = JSON.stringify(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

test("ambiguous swap preserves field totals while cancelling the unchanged duplicate first", async () => {
  const shared = makeListing({
    sourceVersion: "1.0.0",
    provider: "Provider Shared",
    tags: ["shared-task"],
    categories: ["common"],
  });
  const versionTwoAlpha = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Alpha",
    tags: ["task-alpha"],
    categories: ["cat-alpha"],
  });
  const versionThreeBeta = makeListing({
    sourceVersion: "3.0.0",
    provider: "Provider Beta",
    tags: ["task-beta"],
    categories: ["cat-beta"],
  });

  const versionTwoBeta = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Beta",
    tags: ["task-beta"],
    categories: ["cat-beta"],
  });
  const versionThreeAlpha = makeListing({
    sourceVersion: "3.0.0",
    provider: "Provider Alpha",
    tags: ["task-alpha"],
    categories: ["cat-alpha"],
  });

  const expectedRows = [shared, versionTwoAlpha, versionThreeBeta];
  const actualRows = [versionThreeAlpha, { ...shared }, versionTwoBeta];

  // Confirm per-field multisets (totals) agree across the whole address group.
  for (const field of ["sourceVersion", "provider", "tags", "categories"]) {
    assert.deepEqual(
      sortedCounts(expectedRows.map((row) => row[field])),
      sortedCounts(actualRows.map((row) => row[field])),
      `field totals must match for ${field}`,
    );
  }

  const { multiplicity, associations } = await replayPair(
    makeOkPayload(expectedRows),
    makeOkPayload(actualRows),
  );

  // Listing multiplicity report sees 1 matched duplicate, 2 missing variants, 2 extra variants.
  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, false);
  assert.equal(multiplicity.multisetMatches, false);
  assert.equal(multiplicity.orderChanged, false);
  assert.equal(multiplicity.droppedMatches, true);
  assert.deepEqual(multiplicity.totals, {
    expectedRows: 3,
    actualRows: 3,
    missingCount: 2,
    extraCount: 2,
  });
  assert.equal(multiplicity.groups.length, 1);
  assert.equal(multiplicity.groups[0].source, "synthetic-a");
  assert.equal(multiplicity.groups[0].listingUrl, SHARED_URL);
  assert.equal(multiplicity.groups[0].expectedCount, 3);
  assert.equal(multiplicity.groups[0].actualCount, 3);
  assert.equal(multiplicity.groups[0].missingCount, 2);
  assert.equal(multiplicity.groups[0].extraCount, 2);
  assert.equal(multiplicity.groups[0].variants.length, 5);
  assert.deepEqual(
    multiplicity.missing.map((entry) => ({
      source: entry.source,
      listingUrl: entry.listingUrl,
      sourceVersion: entry.row.sourceVersion,
      provider: entry.row.provider,
      tags: entry.row.tags,
      categories: entry.row.categories,
      count: entry.count,
    })),
    [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        sourceVersion: "2.0.0",
        provider: "Provider Alpha",
        tags: ["task-alpha"],
        categories: ["cat-alpha"],
        count: 1,
      },
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        sourceVersion: "3.0.0",
        provider: "Provider Beta",
        tags: ["task-beta"],
        categories: ["cat-beta"],
        count: 1,
      },
    ],
  );
  assert.deepEqual(
    multiplicity.extra.map((entry) => ({
      source: entry.source,
      listingUrl: entry.listingUrl,
      sourceVersion: entry.row.sourceVersion,
      provider: entry.row.provider,
      tags: entry.row.tags,
      categories: entry.row.categories,
      count: entry.count,
    })),
    [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        sourceVersion: "3.0.0",
        provider: "Provider Alpha",
        tags: ["task-alpha"],
        categories: ["cat-alpha"],
        count: 1,
      },
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        sourceVersion: "2.0.0",
        provider: "Provider Beta",
        tags: ["task-beta"],
        categories: ["cat-beta"],
        count: 1,
      },
    ],
  );

  // Field association report cancels the exact duplicate first and refuses to guess a pairing.
  assert.equal(associations.comparable, true);
  assert.equal(associations.status, "ambiguous");
  assert.equal(associations.matches, false);
  assert.equal(associations.associationsMatch, false);
  assert.equal(associations.hasAmbiguousGroups, true);
  assert.equal(associations.hasFieldMismatches, false);
  assert.equal(associations.hasCountMismatches, false);
  assert.equal(associations.totals.exactMatchCount, 1);
  assert.equal(associations.totals.pairedMismatchCount, 0);
  assert.equal(associations.totals.unmatchedExpectedCount, 2);
  assert.equal(associations.totals.unmatchedActualCount, 2);
  assert.equal(associations.groups.length, 1);

  const group = associations.groups[0];
  assert.equal(group.source, "synthetic-a");
  assert.equal(group.listingUrl, SHARED_URL);
  assert.equal(group.status, "ambiguous");
  assert.equal(group.ambiguous, true);
  assert.equal(group.mismatch, null);
  assert.equal(group.exactMatches.length, 1);
  assert.deepEqual(group.exactMatches[0], {
    expectedIndex: 0,
    actualIndex: 1,
    row: shared,
  });
  assert.deepEqual(
    group.unmatchedExpected.map((entry) => entry.index).sort(),
    [1, 2],
  );
  assert.deepEqual(
    group.unmatchedActual.map((entry) => entry.index).sort(),
    [0, 2],
  );
  assert.deepEqual(group.differingFields, [
    "provider",
    "sourceVersion",
    "tags",
    "categories",
  ]);
});

test("cancelling two unchanged duplicates isolates a single provider and task metadata mismatch", async () => {
  const shared = makeListing({
    sourceVersion: "1.0.0",
    provider: "Provider Shared",
    tags: ["shared-task"],
    categories: ["common"],
  });
  const expectedVariant = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Alpha",
    tags: ["task-alpha"],
    categories: ["cat-alpha"],
  });
  const actualVariant = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Beta",
    tags: ["task-beta"],
    categories: ["cat-beta"],
  });

  const { multiplicity, associations } = await replayPair(
    makeOkPayload([shared, { ...shared }, expectedVariant]),
    makeOkPayload([actualVariant, { ...shared }, { ...shared }]),
  );

  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, false);
  assert.deepEqual(multiplicity.totals, {
    expectedRows: 3,
    actualRows: 3,
    missingCount: 1,
    extraCount: 1,
  });
  assert.equal(multiplicity.missing[0].row.provider, "Provider Alpha");
  assert.equal(multiplicity.extra[0].row.provider, "Provider Beta");

  assert.equal(associations.comparable, true);
  assert.equal(associations.status, "mismatch");
  assert.equal(associations.matches, false);
  assert.equal(associations.hasFieldMismatches, true);
  assert.equal(associations.hasAmbiguousGroups, false);
  assert.equal(associations.hasCountMismatches, false);
  assert.equal(associations.totals.exactMatchCount, 2);
  assert.equal(associations.totals.pairedMismatchCount, 1);

  const group = associations.groups[0];
  assert.equal(group.status, "mismatch");
  assert.equal(group.exactMatches.length, 2);
  // Do not assume which indistinguishable copy of `shared` paired with which.
  assert.deepEqual(
    group.exactMatches.map((entry) => entry.expectedIndex).sort(),
    [0, 1],
  );
  assert.deepEqual(
    group.exactMatches.map((entry) => entry.actualIndex).sort(),
    [1, 2],
  );
  for (const match of group.exactMatches) {
    assert.deepEqual(match.row, shared);
  }
  assert.ok(group.mismatch);
  assert.equal(group.mismatch.expectedIndex, 2);
  assert.equal(group.mismatch.actualIndex, 0);
  assert.deepEqual(group.differingFields, ["provider", "tags", "categories"]);
});

test("contrasts an order-only change against swaps and missing rows", async () => {
  const shared = makeListing({ sourceVersion: "1.0.0" });
  const versionTwo = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Alpha",
    tags: ["task-alpha"],
    categories: ["cat-alpha"],
  });
  const versionThree = makeListing({
    sourceVersion: "3.0.0",
    provider: "Provider Beta",
    tags: ["task-beta"],
    categories: ["cat-beta"],
  });

  const { multiplicity, associations } = await replayPair(
    makeOkPayload([shared, versionTwo, versionThree]),
    makeOkPayload([versionThree, shared, versionTwo]),
  );

  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, true);
  assert.equal(multiplicity.multisetMatches, true);
  assert.equal(multiplicity.orderMatches, false);
  assert.equal(multiplicity.orderChanged, true);
  assert.deepEqual(multiplicity.missing, []);
  assert.deepEqual(multiplicity.extra, []);
  assert.equal(multiplicity.orderChanges.length, 3);

  assert.equal(associations.comparable, true);
  assert.equal(associations.status, "order-changed");
  assert.equal(associations.matches, true);
  assert.equal(associations.associationsMatch, true);
  assert.equal(associations.orderMatches, false);
  assert.equal(associations.orderChanged, true);
  assert.equal(associations.hasFieldMismatches, false);
  assert.equal(associations.hasAmbiguousGroups, false);
  assert.equal(associations.hasCountMismatches, false);
  assert.equal(associations.totals.exactMatchCount, 3);
  assert.deepEqual(associations.mismatchedGroups, []);
  assert.deepEqual(associations.ambiguousGroups, []);
});

test("contrasts a genuinely missing occurrence without assuming which duplicate disappeared", async () => {
  const shared = makeListing({ sourceVersion: "1.0.0" });
  const versionTwo = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Alpha",
    tags: ["task-alpha"],
    categories: ["cat-alpha"],
  });

  const { multiplicity, associations } = await replayPair(
    makeOkPayload([shared, { ...shared }, versionTwo]),
    makeOkPayload([{ ...shared }, versionTwo]),
  );

  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, false);
  assert.equal(multiplicity.multisetMatches, false);
  assert.equal(multiplicity.orderChanged, false);
  assert.deepEqual(multiplicity.totals, {
    expectedRows: 3,
    actualRows: 2,
    missingCount: 1,
    extraCount: 0,
  });
  assert.equal(multiplicity.missing.length, 1);
  assert.equal(multiplicity.missing[0].expectedCount, 2);
  assert.equal(multiplicity.missing[0].actualCount, 1);
  assert.equal(multiplicity.missing[0].count, 1);
  assert.deepEqual(multiplicity.missing[0].row, shared);
  assert.deepEqual(multiplicity.extra, []);

  assert.equal(associations.comparable, true);
  assert.equal(associations.status, "mismatch");
  assert.equal(associations.matches, false);
  assert.equal(associations.hasCountMismatches, true);
  assert.equal(associations.hasFieldMismatches, false);
  assert.equal(associations.hasAmbiguousGroups, false);
  assert.equal(associations.groups.length, 1);

  const group = associations.groups[0];
  assert.equal(group.status, "missing-only");
  assert.equal(group.exactMatches.length, 2);
  assert.equal(group.unmatchedExpected.length, 1);
  assert.equal(group.unmatchedActual.length, 0);
  // Only assert the row identity and valid duplicate index set, not which copy stayed unmatched.
  assert.deepEqual(group.unmatchedExpected[0].row, shared);
  assert.ok([0, 1].includes(group.unmatchedExpected[0].index));
});

test("keeps identical listing addresses from different sources in separate groups", async () => {
  const fromSourceA = makeListing({
    source: "synthetic-a",
    provider: "Provider Alpha",
    tags: ["task-alpha"],
  });
  const fromSourceB = makeListing({
    source: "synthetic-b",
    provider: "Provider Beta",
    tags: ["task-beta"],
  });

  const { multiplicity, associations } = await replayPair(
    makeOkPayload([fromSourceA, fromSourceB]),
    makeOkPayload([
      {
        ...fromSourceA,
        provider: fromSourceB.provider,
        tags: fromSourceB.tags,
      },
      {
        ...fromSourceB,
        provider: fromSourceA.provider,
        tags: fromSourceA.tags,
      },
    ]),
  );

  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, false);
  assert.deepEqual(
    multiplicity.groups.map((group) => group.source),
    ["synthetic-a", "synthetic-b"],
  );
  assert.deepEqual(
    multiplicity.missing.map((entry) => entry.source),
    ["synthetic-a", "synthetic-b"],
  );
  assert.deepEqual(
    multiplicity.extra.map((entry) => entry.source),
    ["synthetic-a", "synthetic-b"],
  );

  assert.equal(associations.comparable, true);
  assert.equal(associations.status, "mismatch");
  assert.equal(associations.hasAmbiguousGroups, false);
  assert.equal(associations.mismatchedGroups.length, 2);
  assert.deepEqual(
    associations.mismatchedGroups.map((group) => group.source),
    ["synthetic-a", "synthetic-b"],
  );
  for (const group of associations.mismatchedGroups) {
    assert.equal(group.listingUrl, SHARED_URL);
    assert.deepEqual(group.differingFields, ["provider", "tags"]);
  }
});

test("keeps replayed failures separate from successful empty replies in both reports", async () => {
  const emptyReply = await replayConnectorResult(REPLAY_EXPECTED_URL, {
    status: 200,
    body: makeOkPayload([]),
  });
  const emptyMultiplicity = compareConnectorReplayListingMultiplicity(
    emptyReply,
    emptyReply,
  );
  const emptyAssociations = compareConnectorReplayFieldAssociations(
    emptyReply,
    emptyReply,
  );
  assert.equal(emptyMultiplicity.comparable, true);
  assert.equal(emptyMultiplicity.matches, true);
  assert.equal(emptyAssociations.comparable, true);
  assert.equal(emptyAssociations.status, "match");
  assert.equal(emptyAssociations.matches, true);

  const failureFixtures = [
    { kind: "offline", response: { status: 503, body: {} } },
    { kind: "limit-reached", response: { status: 429, body: {} } },
    { kind: "sign-in-needed", response: { status: 401, body: {} } },
    { kind: "bad-response", response: { status: 200, body: { invalid: [] } } },
  ];

  const replayedFailures = [];
  for (const fixture of failureFixtures) {
    const failure = await replayConnectorResult(
      REPLAY_ACTUAL_URL,
      fixture.response,
    );
    assert.equal(failure.ok, false);
    assert.equal(failure.kind, fixture.kind);
    replayedFailures.push(failure);

    const multiplicity = compareConnectorReplayListingMultiplicity(
      emptyReply,
      failure,
    );
    assert.equal(multiplicity.comparable, false);
    assert.equal(multiplicity.matches, false);
    assert.deepEqual(multiplicity.expected, {
      outcome: "ok",
      rowCount: 0,
      dropped: 0,
    });
    assert.deepEqual(multiplicity.actual, {
      outcome: "failure",
      failureKind: fixture.kind,
      rowCount: null,
      dropped: null,
    });

    const associations = compareConnectorReplayFieldAssociations(
      emptyReply,
      failure,
    );
    assert.equal(associations.comparable, false);
    assert.equal(associations.status, "outcome-mismatch");
    assert.equal(associations.matches, false);
    assert.deepEqual(associations.expected, {
      outcome: "ok",
      rowCount: 0,
      dropped: 0,
    });
    assert.deepEqual(associations.actual, {
      outcome: "failure",
      failureKind: fixture.kind,
      rowCount: null,
      dropped: null,
    });
  }

  const sameFailureMultiplicity = compareConnectorReplayListingMultiplicity(
    replayedFailures[0],
    replayedFailures[0],
  );
  assert.equal(sameFailureMultiplicity.comparable, false);
  assert.equal(sameFailureMultiplicity.matches, true);

  const sameFailureAssociations = compareConnectorReplayFieldAssociations(
    replayedFailures[0],
    replayedFailures[0],
  );
  assert.equal(sameFailureAssociations.comparable, false);
  assert.equal(sameFailureAssociations.status, "failure-match");
  assert.equal(sameFailureAssociations.matches, true);

  const diffFailureAssociations = compareConnectorReplayFieldAssociations(
    replayedFailures[0],
    replayedFailures[1],
  );
  assert.equal(diffFailureAssociations.comparable, false);
  assert.equal(diffFailureAssociations.status, "failure-mismatch");
  assert.equal(diffFailureAssociations.matches, false);
});
