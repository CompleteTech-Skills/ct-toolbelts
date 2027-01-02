import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalConflictBetweenOperations } from "../packages/core/src/approval-conflict-between-operations.ts";

const ITEM = "github.com/example-org/skills/long-history-example";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const OLDER = "c".repeat(40);
const OPS = ["search", "download", "load", "unload"];
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const ALL_ALLOWED = {
  search: "allowed",
  download: "allowed",
  load: "allowed",
  unload: "allowed",
};

function makeFacts(operation, overrides = {}) {
  const {
    version = CURRENT,
    setting = "one-time-plus-updates",
    scan = "passed",
    isNewItem = false,
  } = overrides;
  if (operation === "search") {
    return {
      operation,
      scope: "belt",
      scopeId: "belt:example",
      setting,
    };
  }
  return {
    operation,
    scope: "belt",
    scopeId: "belt:example",
    setting,
    itemId: ITEM,
    currentVersion: version,
    isNewItem,
    scan,
  };
}

function makeRecord(operations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    operations,
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  };
}

function reviewFourOps(records, options = {}) {
  const steps = (options.operations ?? OPS).map((operation) => ({
    operation,
    facts: makeFacts(operation, options),
  }));
  const outcomes = options.outcomes ?? ALL_ALLOWED;
  return reviewApprovalConflictBetweenOperations({
    itemId: ITEM,
    steps,
    records,
    patterns: [{ label: options.label ?? "all-allowed", outcomes }],
  });
}

function exhaustiveOracleMinimalEmptyIntersections(pattern) {
  const entries = pattern.coverage.perOperation;
  const opNames = entries.map((entry) => entry.operation);
  const byOp = new Map(
    entries.map((entry) => [entry.operation, entry.matchingPositions]),
  );

  const emptySubsets = [];
  const total = 1 << opNames.length;
  for (let mask = 1; mask < total; mask += 1) {
    const subset = [];
    for (let bit = 0; bit < opNames.length; bit += 1) {
      if ((mask & (1 << bit)) !== 0) {
        subset.push(opNames[bit]);
      }
    }
    const first = byOp.get(subset[0]) ?? [];
    const common = first.filter((pos) =>
      subset.slice(1).every((op) => (byOp.get(op) ?? []).includes(pos)),
    );
    if (common.length === 0) {
      emptySubsets.push({ mask, operations: subset });
    }
  }

  const minimal = emptySubsets.filter(
    (candidate) =>
      !emptySubsets.some(
        (other) =>
          other.mask !== candidate.mask &&
          (candidate.mask & other.mask) === other.mask,
      ),
  );

  minimal.sort((left, right) => {
    if (left.operations.length !== right.operations.length) {
      return left.operations.length - right.operations.length;
    }
    for (let index = 0; index < left.operations.length; index += 1) {
      const li = opNames.indexOf(left.operations[index]);
      const ri = opNames.indexOf(right.operations[index]);
      if (li !== ri) {
        return li - ri;
      }
    }
    return 0;
  });

  return minimal.map((entry) => ({
    operations: entry.operations,
    kind:
      entry.operations.length === 1
        ? "missing-operation-match"
        : "cross-operation-conflict",
    matchingRecordPositions: [],
  }));
}

function assertMatchesOracleAndImmutable(report) {
  assert.equal(report.informationalOnly, true);
  assert.equal(report.grantsPermission, false);
  assert.equal(report.selectsWinningSetting, false);
  assert.equal(report.combinesRecords, false);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.patterns), true);

  for (const pattern of report.patterns) {
    assert.equal(Object.isFrozen(pattern), true);
    assert.equal(Object.isFrozen(pattern.operationMatchingPositions), true);
    assert.equal(Object.isFrozen(pattern.missingMatchOperations), true);
    assert.equal(Object.isFrozen(pattern.minimalEmptyIntersections), true);

    const expected = exhaustiveOracleMinimalEmptyIntersections(pattern);
    assert.deepEqual(pattern.minimalEmptyIntersections, expected);

    for (const conflict of pattern.minimalEmptyIntersections) {
      assert.equal(Object.isFrozen(conflict), true);
      assert.equal(Object.isFrozen(conflict.operations), true);
      assert.equal(Object.isFrozen(conflict.matchingRecordPositions), true);
      assert.deepEqual(conflict.matchingRecordPositions, []);
    }

    const expectedMissing = pattern.coverage.perOperation
      .filter((entry) => entry.matchingPositions.length === 0)
      .map((entry) => entry.operation);
    assert.deepEqual(pattern.missingMatchOperations, expectedMissing);
  }
}

test("matches exhaustive oracle on four-way conflict with every triple covered", () => {
  const triples = [
    makeRecord(["search", "download", "load"]),
    makeRecord(["search", "download", "unload"]),
    makeRecord(["search", "load", "unload"]),
    makeRecord(["download", "load", "unload"]),
  ];
  const report = reviewFourOps(triples);
  const pattern = report.patterns[0];

  assertMatchesOracleAndImmutable(report);
  assert.equal(pattern.coverage.hasFullMatch, false);
  assert.deepEqual(pattern.coverage.matchingRecordPositions, []);
  assert.deepEqual(pattern.minimalEmptyIntersections, [
    {
      operations: OPS,
      kind: "cross-operation-conflict",
      matchingRecordPositions: [],
    },
  ]);
  assert.deepEqual(pattern.operationMatchingPositions, {
    search: [0, 1, 2],
    download: [0, 1, 3],
    load: [0, 2, 3],
    unload: [1, 2, 3],
  });
});

test("separate matching records for all four operations never form a common witness", () => {
  const report = reviewFourOps([
    makeRecord(["search"]),
    makeRecord(["download"]),
    makeRecord(["load"]),
    makeRecord(["unload"]),
  ]);
  const pattern = report.patterns[0];

  assertMatchesOracleAndImmutable(report);
  assert.equal(pattern.coverage.hasFullMatch, false);
  assert.deepEqual(pattern.coverage.matchingRecordPositions, []);
  assert.equal(pattern.minimalEmptyIntersections.length, 6);
  for (const conflict of pattern.minimalEmptyIntersections) {
    assert.equal(conflict.kind, "cross-operation-conflict");
    assert.equal(conflict.operations.length, 2);
  }
});

test("matches oracle for repeated item versions and preserves input positions", () => {
  const records = [
    makeRecord(["search", "download"], {
      setting: "one-time",
      approvedVersion: OLDER,
    }),
    makeRecord(["search", "download", "load"], {
      setting: "one-time",
      approvedVersion: PREVIOUS,
    }),
    makeRecord(["search", "download", "unload"], {
      setting: "one-time",
      approvedVersion: CURRENT,
    }),
    makeRecord(["load", "unload"], {
      setting: "one-time",
      approvedVersion: PREVIOUS,
    }),
    makeRecord(["load"], {
      setting: "one-time",
      approvedVersion: CURRENT,
    }),
  ];

  const report = reviewFourOps(records, {
    setting: "one-time",
    version: CURRENT,
  });
  const pattern = report.patterns[0];

  assertMatchesOracleAndImmutable(report);
  assert.equal(pattern.coverage.hasFullMatch, false);
  assert.deepEqual(pattern.operationMatchingPositions, {
    search: [0, 1, 2],
    download: [2],
    load: [4],
    unload: [2, 3],
  });
});

test("matches oracle when operations are missing across small histories", () => {
  const cases = [
    {
      name: "no records",
      records: [],
      expectedMissing: OPS,
    },
    {
      name: "one operation missing",
      records: [
        makeRecord(["search", "download"]),
        makeRecord(["download", "load"]),
      ],
      expectedMissing: ["unload"],
    },
    {
      name: "two operations missing",
      records: [makeRecord(["search"]), makeRecord(["unload"])],
      expectedMissing: ["download", "load"],
    },
    {
      name: "three operations missing",
      records: [makeRecord(["download"])],
      expectedMissing: ["search", "load", "unload"],
    },
  ];

  for (const scenario of cases) {
    const report = reviewFourOps(scenario.records);
    const pattern = report.patterns[0];
    assertMatchesOracleAndImmutable(report);
    assert.deepEqual(pattern.missingMatchOperations, scenario.expectedMissing);
    assert.equal(pattern.coverage.hasFullMatch, false);
  }
});

test("adding then removing a common witness clears and restores the exact conflict set", () => {
  const base = [
    makeRecord(["search", "download", "load"]),
    makeRecord(["search", "download", "unload"]),
    makeRecord(["search", "load", "unload"]),
    makeRecord(["download", "load", "unload"]),
  ];

  const before = reviewFourOps(base);
  assertMatchesOracleAndImmutable(before);
  assert.equal(before.patterns[0].coverage.hasFullMatch, false);
  assert.equal(before.patterns[0].minimalEmptyIntersections.length, 1);

  const withCommon = [...base, makeRecord(OPS)];
  const covered = reviewFourOps(withCommon);
  assertMatchesOracleAndImmutable(covered);
  assert.equal(covered.patterns[0].coverage.hasFullMatch, true);
  assert.deepEqual(covered.patterns[0].coverage.matchingRecordPositions, [4]);
  assert.deepEqual(covered.patterns[0].minimalEmptyIntersections, []);

  const afterRemoval = reviewFourOps(withCommon.slice(0, 4));
  assertMatchesOracleAndImmutable(afterRemoval);
  assert.deepEqual(
    afterRemoval.patterns[0].minimalEmptyIntersections,
    before.patterns[0].minimalEmptyIntersections,
  );
  assert.deepEqual(
    afterRemoval.patterns[0].operationMatchingPositions,
    before.patterns[0].operationMatchingPositions,
  );
});

test("preserves non-default input operation order in conflict sets", () => {
  const customOrder = ["unload", "load", "download", "search"];
  const report = reviewFourOps(
    [
      makeRecord(["search", "download", "load"]),
      makeRecord(["search", "download", "unload"]),
      makeRecord(["search", "load", "unload"]),
      makeRecord(["download", "load", "unload"]),
    ],
    {
      operations: customOrder,
      outcomes: {
        unload: "allowed",
        load: "allowed",
        download: "allowed",
        search: "allowed",
      },
    },
  );
  assertMatchesOracleAndImmutable(report);
  assert.deepEqual(report.operations, customOrder);
  assert.deepEqual(
    report.patterns[0].minimalEmptyIntersections[0].operations,
    customOrder,
  );
});

test("keeps missing facts unverified and every failed load check paused under all settings", () => {
  for (const setting of SETTINGS) {
    const report = reviewApprovalConflictBetweenOperations({
      itemId: ITEM,
      steps: [
        { operation: "search", facts: makeFacts("search", { setting }) },
        { operation: "download" },
        {
          operation: "load",
          facts: makeFacts("load", { setting, scan: "failed" }),
        },
        { operation: "unload", facts: makeFacts("unload", { setting }) },
      ],
      records: [makeRecord(OPS, { setting })],
      patterns: [
        {
          label: `failed-load-${setting}`,
          outcomes: {
            search: "allowed",
            download: "unverified",
            load: "paused",
            unload: "allowed",
          },
        },
      ],
    });

    assertMatchesOracleAndImmutable(report);
    const downloadStep = report.steps[1];
    const loadStep = report.steps[2];
    assert.equal(downloadStep.identityStatus, "unverified");
    assert.equal(
      downloadStep.review.evaluations[0].decision.outcome,
      "unverified",
    );
    assert.deepEqual(downloadStep.unresolvedPositions, [0]);
    assert.equal(loadStep.identityStatus, "matched");
    assert.equal(loadStep.review.evaluations[0].decision.outcome, "paused");
    assert.deepEqual(loadStep.unresolvedPositions, [0]);
    assert.equal(report.patterns[0].coverage.hasUnresolvedOutcome, true);
  }
});

test("long overlapping and disjoint histories avoid repeated linear includes scans", () => {
  const originalIncludes = Array.prototype.includes;
  let includesCalls = 0;
  Array.prototype.includes = function countedIncludes(...args) {
    includesCalls += 1;
    return originalIncludes.apply(this, args);
  };

  try {
    // Long overlapping history: 2000 records where triples overlap heavily across
    // hundreds of shared positions, with no single 4-way witness.
    const block = 500;
    const overlapping = [];
    for (let index = 0; index < block; index += 1) {
      overlapping.push(makeRecord(["search", "download", "load"]));
    }
    for (let index = 0; index < block; index += 1) {
      overlapping.push(makeRecord(["search", "download", "unload"]));
    }
    for (let index = 0; index < block; index += 1) {
      overlapping.push(makeRecord(["search", "load", "unload"]));
    }
    for (let index = 0; index < block; index += 1) {
      overlapping.push(makeRecord(["download", "load", "unload"]));
    }

    includesCalls = 0;
    const overlappingReport = reviewFourOps(overlapping);
    const overlappingIncludes = includesCalls;
    const overlappingPattern = overlappingReport.patterns[0];

    assert.equal(overlappingPattern.coverage.hasFullMatch, false);
    assert.deepEqual(overlappingPattern.minimalEmptyIntersections, [
      {
        operations: OPS,
        kind: "cross-operation-conflict",
        matchingRecordPositions: [],
      },
    ]);
    assert.equal(
      overlappingPattern.operationMatchingPositions.search.length,
      block * 3,
    );
    assert.equal(
      overlappingPattern.operationMatchingPositions.download.length,
      block * 3,
    );
    assert.equal(
      overlappingPattern.operationMatchingPositions.load.length,
      block * 3,
    );
    assert.equal(
      overlappingPattern.operationMatchingPositions.unload.length,
      block * 3,
    );

    // Long disjoint history: 2000 records split into 4 disjoint blocks of 500.
    const disjoint = [];
    for (const op of OPS) {
      for (let index = 0; index < block; index += 1) {
        disjoint.push(makeRecord([op]));
      }
    }

    includesCalls = 0;
    const disjointReport = reviewFourOps(disjoint);
    const disjointIncludes = includesCalls;
    const disjointPattern = disjointReport.patterns[0];

    assert.equal(disjointPattern.coverage.hasFullMatch, false);
    assert.equal(disjointPattern.minimalEmptyIntersections.length, 6);
    for (const conflict of disjointPattern.minimalEmptyIntersections) {
      assert.equal(conflict.kind, "cross-operation-conflict");
      assert.equal(conflict.operations.length, 2);
    }

    // With linear-scan code in approval-conflict-between-operations.ts, each of
    // these histories executes millions of Array.prototype.includes calls.
    // Bounded count confirms no repeated linear membership scans remain.
    // Note: reviewApprovalMinimalEvidence/decideApproval may do a constant number
    // of small fixed-array includes per record (e.g. operations.includes/scopes.includes),
    // so check that includesCalls grows at most linearly with record count (<< block * block).
    const maxExpectedIncludes = disjoint.length * 40;
    assert.ok(
      overlappingIncludes < maxExpectedIncludes,
      `expected bounded includes on overlapping history, got ${overlappingIncludes}`,
    );
    assert.ok(
      disjointIncludes < maxExpectedIncludes,
      `expected bounded includes on disjoint history, got ${disjointIncludes}`,
    );
  } finally {
    Array.prototype.includes = originalIncludes;
  }
});
