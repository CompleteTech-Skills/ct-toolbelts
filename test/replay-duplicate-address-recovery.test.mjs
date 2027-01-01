import assert from "node:assert/strict";
import test from "node:test";
import { analyzeConnectorReplayPageReplacements } from "../packages/core/src/connector-replay-page-replacements.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";

const sharedUrl = "https://catalog.example.test/listings/shared-tool";

const makeListing = (overrides = {}) => ({
  source: "synthetic-catalog",
  name: "Shared Tool",
  listingUrl: sharedUrl,
  provider: "provider-alpha",
  scores: [{ label: "fit", value: 9, max: 10 }],
  tags: ["search", "offline"],
  ...overrides,
});

const ok = (results, dropped = 0, more = false) => ({
  ok: true,
  results,
  dropped,
  more,
});

const offline = (message = "synthetic interruption") => ({
  ok: false,
  kind: "offline",
  message,
});

const makeAttempt = (result, inputOverrides = {}) => ({
  source: "synthetic-catalog",
  input: {
    text: "shared query",
    owner: "alice",
    limit: 5,
    page: 1,
    ...inputOverrides,
  },
  result,
});

test("connects page replacement report to field association comparison across duplicate-address recovery", () => {
  const rowA = makeListing({
    provider: "provider-alpha",
    tags: ["search", "offline"],
    scores: [{ label: "fit", value: 9, max: 10 }],
  });
  const rowB = makeListing({
    provider: "provider-beta",
    tags: ["lint", "format"],
    scores: [{ label: "fit", value: 4, max: 10 }],
  });
  const rowRecovered = makeListing({
    provider: "provider-alpha",
    scores: [{ label: "fit", value: 10, max: 10 }],
    categories: ["discovery"],
  });
  delete rowRecovered.tags;

  const bobRow = makeListing({
    listingUrl: "https://catalog.example.test/listings/bob-tool",
    provider: "provider-gamma",
    tags: ["review"],
    scores: [{ label: "fit", value: 7, max: 10 }],
  });

  // Interleave bob's request for the same source so alice's original attempt positions have gaps.
  const attempts = [
    makeAttempt(ok([rowA, rowB])), // 1: alice duplicate address
    makeAttempt(ok([bobRow]), { owner: "bob" }), // 2: bob same source, different owner
    makeAttempt(ok([rowB, rowA])), // 3: alice reversed order
    makeAttempt(ok([rowA])), // 4: alice one occurrence removed (now unique)
    makeAttempt(ok([]), { owner: "bob" }), // 5: bob empty success
    makeAttempt(offline()), // 6: alice failed attempt (not absence)
    makeAttempt(ok([])), // 7: alice empty success (establishes absence)
    makeAttempt(ok([rowRecovered])), // 8: alice restored unique row with field presence changes
  ];

  const report = analyzeConnectorReplayPageReplacements(attempts);

  assert.equal(report.groups.length, 2);
  const alice = report.groups[0];
  const bob = report.groups[1];

  assert.deepEqual(alice.request, {
    source: "synthetic-catalog",
    owner: "alice",
    query: "shared query",
    limit: 5,
    page: 1,
  });
  assert.deepEqual(bob.request, {
    source: "synthetic-catalog",
    owner: "bob",
    query: "shared query",
    limit: 5,
    page: 1,
  });

  // Original attempt positions are preserved per owner.
  assert.deepEqual(alice.failedAttempts, [6]);
  assert.deepEqual(bob.failedAttempts, []);
  assert.deepEqual(alice.ambiguousAddresses, [
    {
      source: "synthetic-catalog",
      listingUrl: sharedUrl,
      attempts: [1, 3],
      positionsByAttempt: [
        { attempt: 1, positions: [1, 2] },
        { attempt: 3, positions: [1, 2] },
      ],
    },
  ]);
  assert.deepEqual(bob.ambiguousAddresses, []);
  assert.deepEqual(
    alice.comparisons.map((comparison) => comparison.attempts),
    [
      [1, 3],
      [3, 4],
      [4, 7],
      [7, 8],
    ],
  );
  assert.deepEqual(
    bob.comparisons.map((comparison) => comparison.attempts),
    [[2, 5]],
  );

  // Only the empty success (attempt 7) establishes absence, not failed attempt 6.
  assert.deepEqual(alice.returns, [
    {
      source: "synthetic-catalog",
      listingUrl: sharedUrl,
      absentAttempts: [7],
      lastObserved: { attempt: 4, position: 1, listing: rowA },
      returnedAt: { attempt: 8, position: 1 },
      changedWhileAbsent: true,
      changedFields: ["categories", "scores", "tags"],
      ambiguous: false,
    },
  ]);
  assert.deepEqual(bob.returns, []);

  // Connect each adjacent successful pair to compareConnectorReplayFieldAssociations.
  const orderOnly = compareConnectorReplayFieldAssociations(
    attempts[0].result,
    attempts[2].result,
  );
  assert.equal(orderOnly.comparable, true);
  assert.equal(orderOnly.status, "order-changed");
  assert.equal(orderOnly.matches, true);
  assert.equal(orderOnly.associationsMatch, true);
  assert.equal(orderOnly.orderMatches, false);
  assert.equal(orderOnly.orderChanged, true);
  assert.equal(orderOnly.hasAmbiguousGroups, false);
  assert.equal(orderOnly.totals.exactMatchCount, 2);
  assert.deepEqual(
    orderOnly.groups[0].exactMatches.map((match) => [
      match.expectedIndex,
      match.actualIndex,
    ]),
    [
      [0, 1],
      [1, 0],
    ],
  );

  const removedOne = compareConnectorReplayFieldAssociations(
    attempts[2].result,
    attempts[3].result,
  );
  assert.equal(removedOne.comparable, true);
  assert.equal(removedOne.status, "mismatch");
  assert.equal(removedOne.matches, false);
  assert.equal(removedOne.hasCountMismatches, true);
  assert.equal(removedOne.hasAmbiguousGroups, false);
  assert.equal(removedOne.groups[0].status, "missing-only");
  assert.equal(removedOne.groups[0].exactMatches.length, 1);
  assert.equal(removedOne.groups[0].exactMatches[0].expectedIndex, 1);
  assert.equal(removedOne.groups[0].exactMatches[0].actualIndex, 0);
  assert.equal(removedOne.groups[0].unmatchedExpected.length, 1);
  assert.equal(removedOne.groups[0].unmatchedExpected[0].index, 0);
  assert.equal(
    removedOne.groups[0].unmatchedExpected[0].row.provider,
    "provider-beta",
  );

  // Failed attempt is distinct from both success and empty success.
  const uniqueVsFailure = compareConnectorReplayFieldAssociations(
    attempts[3].result,
    attempts[5].result,
  );
  assert.equal(uniqueVsFailure.comparable, false);
  assert.equal(uniqueVsFailure.status, "outcome-mismatch");
  assert.equal(uniqueVsFailure.matches, false);
  assert.deepEqual(uniqueVsFailure.expected, {
    outcome: "ok",
    rowCount: 1,
    dropped: 0,
  });
  assert.deepEqual(uniqueVsFailure.actual, {
    outcome: "failure",
    failureKind: "offline",
    rowCount: null,
    dropped: null,
  });

  const failureVsEmpty = compareConnectorReplayFieldAssociations(
    attempts[5].result,
    attempts[6].result,
  );
  assert.equal(failureVsEmpty.comparable, false);
  assert.equal(failureVsEmpty.status, "outcome-mismatch");
  assert.equal(failureVsEmpty.matches, false);

  const uniqueVsEmpty = compareConnectorReplayFieldAssociations(
    attempts[3].result,
    attempts[6].result,
  );
  assert.equal(uniqueVsEmpty.comparable, true);
  assert.equal(uniqueVsEmpty.status, "mismatch");
  assert.equal(uniqueVsEmpty.hasCountMismatches, true);
  assert.equal(uniqueVsEmpty.groups[0].status, "missing-only");
  assert.equal(uniqueVsEmpty.groups[0].unmatchedExpected[0].index, 0);

  const emptyVsRestored = compareConnectorReplayFieldAssociations(
    attempts[6].result,
    attempts[7].result,
  );
  assert.equal(emptyVsRestored.comparable, true);
  assert.equal(emptyVsRestored.status, "mismatch");
  assert.equal(emptyVsRestored.hasCountMismatches, true);
  assert.equal(emptyVsRestored.groups[0].status, "extra-only");
  assert.equal(emptyVsRestored.groups[0].unmatchedActual[0].index, 0);

  // Compare the unique lastObserved baseline directly against the recovered row.
  const recoveryReturn = alice.returns[0];
  const recoveryDiff = compareConnectorReplayFieldAssociations(
    ok([recoveryReturn.lastObserved.listing]),
    attempts[recoveryReturn.returnedAt.attempt - 1].result,
  );
  assert.equal(recoveryDiff.comparable, true);
  assert.equal(recoveryDiff.status, "mismatch");
  assert.equal(recoveryDiff.hasAmbiguousGroups, false);
  assert.equal(recoveryDiff.hasFieldMismatches, true);
  assert.deepEqual(
    [...recoveryDiff.mismatchedGroups[0].differingFields].sort(),
    recoveryReturn.changedFields,
  );
  assert.deepEqual(recoveryDiff.mismatchedGroups[0].differingFields, [
    "scores",
    "tags",
    "categories",
  ]);
  assert.deepEqual(recoveryDiff.mismatchedGroups[0].mismatch.differences, [
    {
      field: "scores",
      expected: [{ label: "fit", value: 9, max: 10 }],
      actual: [{ label: "fit", value: 10, max: 10 }],
      expectedPresent: true,
      actualPresent: true,
    },
    {
      field: "tags",
      expected: ["search", "offline"],
      actual: undefined,
      expectedPresent: true,
      actualPresent: false,
    },
    {
      field: "categories",
      expected: undefined,
      actual: ["discovery"],
      expectedPresent: false,
      actualPresent: true,
    },
  ]);

  // Bob's group only compares bob's own empty-success absence.
  const bobAbsence = compareConnectorReplayFieldAssociations(
    attempts[1].result,
    attempts[4].result,
  );
  assert.equal(bobAbsence.comparable, true);
  assert.equal(bobAbsence.status, "mismatch");
  assert.equal(bobAbsence.groups[0].status, "missing-only");
  assert.equal(bobAbsence.groups[0].listingUrl, bobRow.listingUrl);
});

test("refuses to attribute field changes when duplicate-address rows remain ambiguous", () => {
  const rowA = makeListing({
    provider: "provider-alpha",
    tags: ["search"],
    scores: [{ label: "fit", value: 9, max: 10 }],
  });
  const rowB = makeListing({
    provider: "provider-beta",
    tags: ["lint"],
    scores: [{ label: "fit", value: 4, max: 10 }],
  });
  const swappedA = makeListing({
    provider: "provider-alpha",
    tags: ["lint"],
    scores: [{ label: "fit", value: 4, max: 10 }],
  });
  const swappedB = makeListing({
    provider: "provider-beta",
    tags: ["search"],
    scores: [{ label: "fit", value: 9, max: 10 }],
  });

  const duplicateRecovery = analyzeConnectorReplayPageReplacements([
    makeAttempt(ok([rowA, rowB])), // 1: ambiguous duplicate address
    makeAttempt(offline()), // 2: failure (not absence)
    makeAttempt(ok([])), // 3: empty success (establishes absence)
    makeAttempt(ok([rowA])), // 4: single row restored, no unique baseline
  ]);

  assert.deepEqual(duplicateRecovery.groups[0].failedAttempts, [2]);
  assert.deepEqual(duplicateRecovery.groups[0].ambiguousAddresses, [
    {
      source: "synthetic-catalog",
      listingUrl: sharedUrl,
      attempts: [1],
      positionsByAttempt: [{ attempt: 1, positions: [1, 2] }],
    },
  ]);
  assert.deepEqual(duplicateRecovery.groups[0].returns, [
    {
      source: "synthetic-catalog",
      listingUrl: sharedUrl,
      absentAttempts: [3],
      lastObserved: null,
      returnedAt: { attempt: 4, position: 1 },
      changedWhileAbsent: null,
      changedFields: null,
      ambiguous: true,
    },
  ]);

  const ambiguousAssociation = compareConnectorReplayFieldAssociations(
    ok([rowA, rowB]),
    ok([swappedA, swappedB]),
  );
  assert.equal(ambiguousAssociation.comparable, true);
  assert.equal(ambiguousAssociation.status, "ambiguous");
  assert.equal(ambiguousAssociation.matches, false);
  assert.equal(ambiguousAssociation.hasAmbiguousGroups, true);
  assert.equal(ambiguousAssociation.ambiguousGroups.length, 1);
  assert.equal(ambiguousAssociation.ambiguousGroups[0].mismatch, null);
  assert.equal(
    ambiguousAssociation.ambiguousGroups[0].unmatchedExpected.length,
    2,
  );
  assert.equal(
    ambiguousAssociation.ambiguousGroups[0].unmatchedActual.length,
    2,
  );
  assert.deepEqual(ambiguousAssociation.ambiguousGroups[0].differingFields, [
    "provider",
    "scores",
    "tags",
  ]);
});
