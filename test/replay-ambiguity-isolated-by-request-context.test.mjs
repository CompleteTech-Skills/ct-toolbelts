import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";
import { analyzeConnectorReplayPageReplacements } from "../packages/core/src/connector-replay-page-replacements.ts";

const SHARED_URL = "https://items.example.test/shared-tool";

const listing = (overrides = {}) => ({
  source: "alpha-source",
  name: "Shared Tool",
  listingUrl: SHARED_URL,
  provider: "example-provider",
  scores: [
    { label: "fit", value: 10 },
    { label: "trust", value: 2 },
  ],
  tags: ["alpha", "beta"],
  ...overrides,
});

const otherListing = (slug, overrides = {}) => ({
  source: "alpha-source",
  name: slug,
  listingUrl: `https://items.example.test/${slug}`,
  provider: "example-provider",
  scores: [{ label: "fit", value: 1 }],
  ...overrides,
});

const ok = (results, overrides = {}) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
  ...overrides,
});

const failure = (kind = "offline", message = "offline") => ({
  ok: false,
  kind,
  message,
});

const attempt = (source, input, result) => ({
  source,
  input: { ...input },
  result,
});

const remapGroupToLocalAttempts = (group, globalToLocal) => ({
  ...group,
  failedAttempts: group.failedAttempts.map((index) => globalToLocal.get(index)),
  comparisons: group.comparisons.map((comparison) => ({
    ...comparison,
    attempts: comparison.attempts.map((index) => globalToLocal.get(index)),
  })),
  returns: group.returns.map((entry) => ({
    ...entry,
    absentAttempts: entry.absentAttempts.map((index) =>
      globalToLocal.get(index),
    ),
    lastObserved:
      entry.lastObserved === null
        ? null
        : {
            ...entry.lastObserved,
            attempt: globalToLocal.get(entry.lastObserved.attempt),
          },
    returnedAt: {
      ...entry.returnedAt,
      attempt: globalToLocal.get(entry.returnedAt.attempt),
    },
  })),
  ambiguousAddresses: group.ambiguousAddresses.map((entry) => ({
    ...entry,
    attempts: entry.attempts.map((index) => globalToLocal.get(index)),
    positionsByAttempt: entry.positionsByAttempt.map((row) => ({
      ...row,
      attempt: globalToLocal.get(row.attempt),
    })),
  })),
});

test("isolates ambiguity, tag/score swap returns, and failure gaps across interleaved request contexts", () => {
  const inputA = { text: "shared query", owner: "alice", limit: 5, page: 1 };
  const inputB = { text: "shared query", owner: "alice", limit: 5, page: 2 };
  const inputC = { text: "shared query", owner: "bob", limit: 5, page: 1 };

  const baselineA = listing({ name: "Context A Baseline" });
  const duplicateA = listing({ name: "Context A Duplicate" });
  const spacerA = otherListing("spacer-a");
  const returnedA = listing({ name: "Context A Returned" });

  const baselineB = listing({
    name: "Context B Tool",
    tags: ["alpha", "beta"],
    scores: [
      { label: "fit", value: 10 },
      { label: "trust", value: 2 },
    ],
  });
  const swappedB = listing({
    name: "Context B Tool",
    tags: ["beta", "alpha"],
    scores: [
      { label: "trust", value: 2 },
      { label: "fit", value: 10 },
    ],
  });
  const spacerB = otherListing("spacer-b");

  const identicalC = listing({ name: "Context C Stable" });

  const contextAAttempts = [
    attempt("alpha-source", inputA, ok([baselineA])),
    attempt("alpha-source", inputA, ok([baselineA, spacerA, duplicateA])),
    attempt("alpha-source", inputA, ok([spacerA])),
    attempt("alpha-source", inputA, ok([returnedA])),
  ];
  const contextBAttempts = [
    attempt("alpha-source", inputB, ok([baselineB])),
    attempt("alpha-source", inputB, ok([spacerB])),
    attempt("alpha-source", inputB, ok([])),
    attempt("alpha-source", inputB, ok([spacerB, swappedB])),
  ];
  const contextCAttempts = [
    attempt("alpha-source", inputC, ok([identicalC])),
    attempt("alpha-source", inputC, failure("offline", "network interrupted")),
    attempt("alpha-source", inputC, ok([identicalC])),
  ];

  const schedule = [
    { context: "A", entry: contextAAttempts[0] }, // 1 (A1)
    { context: "B", entry: contextBAttempts[0] }, // 2 (B1)
    { context: "C", entry: contextCAttempts[0] }, // 3 (C1)
    { context: "A", entry: contextAAttempts[1] }, // 4 (A2)
    { context: "B", entry: contextBAttempts[1] }, // 5 (B2)
    { context: "C", entry: contextCAttempts[1] }, // 6 (C2)
    { context: "A", entry: contextAAttempts[2] }, // 7 (A3)
    { context: "B", entry: contextBAttempts[2] }, // 8 (B3)
    { context: "C", entry: contextCAttempts[2] }, // 9 (C3)
    { context: "B", entry: contextBAttempts[3] }, // 10 (B4)
    { context: "A", entry: contextAAttempts[3] }, // 11 (A4)
  ];

  const interleaved = analyzeConnectorReplayPageReplacements(
    schedule.map((item) => item.entry),
  );
  assert.equal(interleaved.groups.length, 3);

  const [groupA, groupB, groupC] = interleaved.groups;

  assert.deepEqual(groupA.request, {
    source: "alpha-source",
    owner: "alice",
    query: "shared query",
    limit: 5,
    page: 1,
  });
  assert.deepEqual(groupA.failedAttempts, []);
  assert.deepEqual(groupA.ambiguousAddresses, [
    {
      source: "alpha-source",
      listingUrl: SHARED_URL,
      attempts: [4],
      positionsByAttempt: [{ attempt: 4, positions: [1, 3] }],
    },
  ]);
  assert.deepEqual(groupA.returns, [
    {
      source: "alpha-source",
      listingUrl: SHARED_URL,
      absentAttempts: [7],
      lastObserved: null,
      returnedAt: { attempt: 11, position: 1 },
      changedWhileAbsent: null,
      changedFields: null,
      ambiguous: true,
    },
  ]);

  assert.deepEqual(groupB.request, {
    source: "alpha-source",
    owner: "alice",
    query: "shared query",
    limit: 5,
    page: 2,
  });
  assert.deepEqual(groupB.failedAttempts, []);
  assert.deepEqual(groupB.ambiguousAddresses, []);
  assert.deepEqual(groupB.returns, [
    {
      source: "alpha-source",
      listingUrl: spacerB.listingUrl,
      absentAttempts: [8],
      lastObserved: { attempt: 5, position: 1, listing: spacerB },
      returnedAt: { attempt: 10, position: 1 },
      changedWhileAbsent: false,
      changedFields: [],
      ambiguous: false,
    },
    {
      source: "alpha-source",
      listingUrl: SHARED_URL,
      absentAttempts: [5, 8],
      lastObserved: { attempt: 2, position: 1, listing: baselineB },
      returnedAt: { attempt: 10, position: 2 },
      changedWhileAbsent: true,
      changedFields: ["scores", "tags"],
      ambiguous: false,
    },
  ]);

  const associationB = compareConnectorReplayFieldAssociations(
    ok([baselineB]),
    ok([swappedB]),
  );
  assert.equal(associationB.comparable, true);
  assert.equal(associationB.status, "mismatch");
  assert.equal(associationB.hasFieldMismatches, true);
  assert.equal(associationB.hasAmbiguousGroups, false);
  assert.equal(associationB.hasCountMismatches, false);
  assert.equal(associationB.mismatchedGroups.length, 1);
  assert.deepEqual(associationB.mismatchedGroups[0].differingFields, [
    "scores",
    "tags",
  ]);
  assert.deepEqual(
    groupB.returns[1].changedFields,
    [...associationB.mismatchedGroups[0].differingFields].sort(),
  );

  assert.deepEqual(groupC.request, {
    source: "alpha-source",
    owner: "bob",
    query: "shared query",
    limit: 5,
    page: 1,
  });
  assert.deepEqual(groupC.failedAttempts, [6]);
  assert.deepEqual(groupC.ambiguousAddresses, []);
  assert.deepEqual(groupC.returns, []);
  assert.equal(groupC.comparisons.length, 1);
  assert.deepEqual(groupC.comparisons[0].attempts, [3, 9]);
  assert.equal(groupC.comparisons[0].relocation.comparable, true);
  assert.equal(groupC.comparisons[0].relocation.exactOrder, true);
  assert.deepEqual(
    groupC.comparisons[0].relocation.matched[0].changedFields,
    [],
  );

  const associationC = compareConnectorReplayFieldAssociations(
    contextCAttempts[0].result,
    contextCAttempts[2].result,
  );
  assert.equal(associationC.status, "match");
  assert.equal(associationC.matches, true);
  assert.equal(associationC.associationsMatch, true);
  assert.equal(associationC.orderMatches, true);

  const controlA =
    analyzeConnectorReplayPageReplacements(contextAAttempts).groups[0];
  const controlB =
    analyzeConnectorReplayPageReplacements(contextBAttempts).groups[0];
  const controlC =
    analyzeConnectorReplayPageReplacements(contextCAttempts).groups[0];

  const makeIndexMap = (contextName) => {
    const map = new Map();
    let local = 0;
    for (let i = 0; i < schedule.length; i += 1) {
      if (schedule[i].context === contextName) {
        local += 1;
        map.set(i + 1, local);
      }
    }
    return map;
  };

  assert.deepEqual(
    remapGroupToLocalAttempts(groupA, makeIndexMap("A")),
    controlA,
  );
  assert.deepEqual(
    remapGroupToLocalAttempts(groupB, makeIndexMap("B")),
    controlB,
  );
  assert.deepEqual(
    remapGroupToLocalAttempts(groupC, makeIndexMap("C")),
    controlC,
  );
});

test("keeps source identities separate and distinguishes missing from empty optional fields", () => {
  const sharedInput = { text: "shared query", owner: "carol", page: 1 };

  const missingOptionals = {
    source: "alpha-source",
    name: "Optional Fields Tool",
    listingUrl: SHARED_URL,
    scores: [{ label: "fit", value: 5 }],
  };
  const emptyOptionals = {
    source: "alpha-source",
    name: "Optional Fields Tool",
    listingUrl: SHARED_URL,
    description: "",
    scores: [{ label: "fit", value: 5 }],
    tags: [],
    categories: [],
  };

  const betaRowOne = {
    source: "beta-source",
    name: "Beta One",
    listingUrl: SHARED_URL,
    scores: [{ label: "fit", value: 1 }],
  };
  const betaRowTwo = {
    source: "beta-source",
    name: "Beta Two",
    listingUrl: SHARED_URL,
    scores: [{ label: "fit", value: 2 }],
  };

  const report = analyzeConnectorReplayPageReplacements([
    attempt("alpha-source", sharedInput, ok([missingOptionals])),
    attempt("beta-source", sharedInput, ok([betaRowOne, betaRowTwo])),
    attempt("alpha-source", sharedInput, ok([])),
    attempt("beta-source", sharedInput, ok([])),
    attempt("alpha-source", sharedInput, ok([emptyOptionals])),
    attempt("beta-source", sharedInput, ok([betaRowOne])),
  ]);

  assert.equal(report.groups.length, 2);

  const [alphaGroup, betaGroup] = report.groups;
  assert.equal(alphaGroup.request.source, "alpha-source");
  assert.deepEqual(alphaGroup.ambiguousAddresses, []);
  assert.deepEqual(alphaGroup.returns, [
    {
      source: "alpha-source",
      listingUrl: SHARED_URL,
      absentAttempts: [3],
      lastObserved: { attempt: 1, position: 1, listing: missingOptionals },
      returnedAt: { attempt: 5, position: 1 },
      changedWhileAbsent: true,
      changedFields: ["categories", "description", "tags"],
      ambiguous: false,
    },
  ]);

  const association = compareConnectorReplayFieldAssociations(
    ok([missingOptionals]),
    ok([emptyOptionals]),
  );
  assert.equal(association.comparable, true);
  assert.equal(association.status, "mismatch");
  assert.equal(association.hasFieldMismatches, true);
  assert.equal(association.mismatchedGroups.length, 1);
  assert.deepEqual(
    association.mismatchedGroups[0].mismatch.differences.map((diff) => ({
      field: diff.field,
      expectedPresent: diff.expectedPresent,
      actualPresent: diff.actualPresent,
      expected: diff.expected,
      actual: diff.actual,
    })),
    [
      {
        field: "description",
        expectedPresent: false,
        actualPresent: true,
        expected: undefined,
        actual: "",
      },
      {
        field: "tags",
        expectedPresent: false,
        actualPresent: true,
        expected: undefined,
        actual: [],
      },
      {
        field: "categories",
        expectedPresent: false,
        actualPresent: true,
        expected: undefined,
        actual: [],
      },
    ],
  );
  assert.deepEqual(
    alphaGroup.returns[0].changedFields,
    [...association.mismatchedGroups[0].differingFields].sort(),
  );

  assert.equal(betaGroup.request.source, "beta-source");
  assert.deepEqual(betaGroup.ambiguousAddresses, [
    {
      source: "beta-source",
      listingUrl: SHARED_URL,
      attempts: [2],
      positionsByAttempt: [{ attempt: 2, positions: [1, 2] }],
    },
  ]);
  assert.deepEqual(betaGroup.returns, [
    {
      source: "beta-source",
      listingUrl: SHARED_URL,
      absentAttempts: [4],
      lastObserved: null,
      returnedAt: { attempt: 6, position: 1 },
      changedWhileAbsent: null,
      changedFields: null,
      ambiguous: true,
    },
  ]);
});
