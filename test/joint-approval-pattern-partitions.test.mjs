import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const BELT = "belt:example";
const OTHER_BELT = "belt:other";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const OPERATIONS = ["search", "download", "load", "unload"];

function record(operations, overrides = {}) {
  return Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: BELT,
    setting: "one-time-plus-updates",
    operations,
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  });
}

const steps = Object.freeze([
  {
    operation: "search",
    facts: {
      operation: "search",
      scope: "belt",
      scopeId: BELT,
      setting: "one-time-plus-updates",
    },
  },
  ...["download", "load", "unload"].map((operation) => ({
    operation,
    facts: {
      operation,
      scope: "belt",
      scopeId: BELT,
      setting: "one-time-plus-updates",
      itemId: ITEM,
      currentVersion: CURRENT,
      isNewItem: operation === "download" || operation === "load",
      scan: "passed",
    },
  })),
]);

const patterns = Object.freeze([
  {
    label: "all-allowed",
    outcomes: {
      search: "allowed",
      download: "allowed",
      load: "allowed",
      unload: "allowed",
    },
  },
  {
    label: "changed-version",
    outcomes: {
      search: "allowed",
      download: "soft-warning",
      load: "soft-warning",
      unload: "allowed",
    },
  },
  {
    label: "unresolved",
    outcomes: {
      search: "allowed",
      download: "approval-required",
      load: "approval-required",
      unload: "unverified",
    },
  },
]);

function outcomesAt(position, records) {
  return Object.fromEntries(
    steps.map(({ operation, facts }) => {
      const present = Object.hasOwn(records, position);
      const evidence = present ? records[position] : undefined;
      return [
        operation,
        !present
          ? "unverified"
          : decideApproval({
              ...facts,
              ...(evidence === undefined ? {} : { evidence }),
            }).outcome,
      ];
    }),
  );
}

function expectedPositions(pattern, records) {
  const requested = Object.entries(pattern.outcomes);
  const full = [];
  const partialByOperation = Object.fromEntries(
    requested.map(([operation]) => [operation, []]),
  );
  const partial = [];
  for (let position = 0; position < records.length; position += 1) {
    const evaluated = outcomesAt(position, records);
    const matched = requested.filter(
      ([operation, outcome]) => evaluated[operation] === outcome,
    );
    if (matched.length === requested.length) full.push(position);
    else if (matched.length > 0) {
      partial.push(position);
      for (const [operation] of matched)
        partialByOperation[operation].push(position);
    }
  }
  return { full, partial, partialByOperation };
}

function assertMatchesOracle(records, checkedPatterns = patterns) {
  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: checkedPatterns,
  });
  assert.equal(report.informationalOnly, true);
  assert.equal(report.grantsPermission, false);
  assert.equal(report.selectsWinningSetting, false);
  assert.equal(report.combinesRecords, false);

  for (let index = 0; index < checkedPatterns.length; index += 1) {
    const expected = expectedPositions(checkedPatterns[index], records);
    const actual = report.patterns[index];
    assert.deepEqual(actual.matchingRecordPositions, expected.full);
    assert.deepEqual(actual.partialMatchPositions, expected.partial);
    assert.deepEqual(
      actual.partialMatchesByOperation,
      expected.partialByOperation,
    );
    assert.equal(actual.fullMatchCount, expected.full.length);
  }
  for (let position = 0; position < records.length; position += 1) {
    for (const step of report.steps) {
      const evidence = Object.hasOwn(records, position)
        ? records[position]
        : undefined;
      const expected = !Object.hasOwn(records, position)
        ? { outcome: "unverified", requiresHumanApproval: true }
        : decideApproval({
            ...steps.find((candidate) => candidate.operation === step.operation)
              .facts,
            ...(evidence === undefined ? {} : { evidence }),
          });
      if (!Object.hasOwn(records, position)) {
        assert.equal(
          step.review.evaluations[position].decision.outcome,
          "unverified",
        );
        assert.equal(
          step.review.evaluations[position].decision.requiresHumanApproval,
          true,
        );
      } else {
        assert.deepEqual(step.review.evaluations[position].decision, expected);
      }
    }
  }
  return report;
}

test("joint pattern matches remain tied to one original record through pool partitions", () => {
  const partialSearchDownload = record(["search", "download"]);
  const partialLoadUnload = record(["load", "unload"]);
  const oldVersion = record(OPERATIONS, { approvedVersion: PREVIOUS });
  const otherScope = record(OPERATIONS, { scopeId: OTHER_BELT });
  const otherMember = record(OPERATIONS, { itemId: OTHER_ITEM });
  const exactDuplicate = record(["search", "download"]);
  const pool = [
    partialSearchDownload,
    partialLoadUnload,
    oldVersion,
    otherScope,
    otherMember,
    undefined,
    exactDuplicate,
  ];
  const baseline = assertMatchesOracle(pool);

  // The first two records collectively witness all four allowed outcomes, but
  // neither position is a full witness for the pattern.
  assert.deepEqual(baseline.patterns[0].matchingRecordPositions, []);
  for (const operation of OPERATIONS) {
    assert.ok(
      baseline.patterns[0].partialMatchesByOperation[operation].includes(
        operation === "search" || operation === "download" ? 0 : 1,
      ),
    );
  }
  assert.ok(baseline.patterns[0].partialMatchPositions.includes(0));
  assert.ok(baseline.patterns[0].partialMatchPositions.includes(1));

  // Full matches are omitted from each operation's partial-only positions,
  // including when duplicate records both match every requested outcome.
  const duplicateFullMatches = assertMatchesOracle(
    [record(OPERATIONS), record(OPERATIONS)],
    [patterns[0]],
  );
  assert.deepEqual(
    duplicateFullMatches.patterns[0].matchingRecordPositions,
    [0, 1],
  );
  assert.deepEqual(duplicateFullMatches.patterns[0].partialMatchesByOperation, {
    search: [],
    download: [],
    load: [],
    unload: [],
  });

  // A sparse hole and an explicit undefined remain separate original positions.
  const sparse = [pool[0], , pool[1], ...pool.slice(2)];
  const sparseReport = assertMatchesOracle(sparse);
  assert.equal(sparseReport.recordCount, pool.length + 1);
  assert.equal(sparseReport.steps[0].review.evaluations[1].present, false);
  assert.equal(sparseReport.steps[0].review.evaluations[6].present, false);

  // Partition by version and scope, reorder each partition, then recombine.
  const current = [pool[0], pool[1], pool[4], pool[6]];
  const prior = [pool[2]];
  const otherScopePool = [pool[3]];
  const missing = [pool[5]];
  const recombined = [
    ...prior,
    ...missing,
    ...otherScopePool,
    ...current.slice().reverse(),
  ];
  const recombinedReport = assertMatchesOracle(recombined);
  assert.deepEqual(recombinedReport.patterns[1].matchingRecordPositions, []);
  assert.equal(recombinedReport.patterns[1].hasUnresolvedOutcome, false);
  const versionSteps = steps.map((step) => ({
    ...step,
    facts: { ...step.facts, isNewItem: false },
  }));
  const versionReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: versionSteps,
    records: recombined,
    patterns: [patterns[1]],
  });
  assert.deepEqual(versionReport.patterns[0].matchingRecordPositions, [0]);

  // A belt-wide record cannot approve a newly added member under
  // one-time-plus-updates.
  const scopeOnly = record(OPERATIONS, {
    itemId: undefined,
    approvedVersion: undefined,
  });
  const newMemberReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: [scopeOnly],
    patterns: [
      {
        outcomes: {
          download: "approval-required",
          load: "approval-required",
        },
      },
    ],
  });
  assert.deepEqual(newMemberReport.patterns[0].matchingRecordPositions, [0]);
  assert.equal(
    newMemberReport.steps[1].review.evaluations[0].decision.outcome,
    "approval-required",
  );
  assert.equal(
    newMemberReport.steps[2].review.evaluations[0].decision.outcome,
    "approval-required",
  );

  // The proposed unload facts have unresolved identity and remain unverified.
  const unresolvedSteps = steps.map((step) =>
    step.operation === "unload" ? { operation: "unload" } : step,
  );
  const unresolvedReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: unresolvedSteps,
    records: pool,
    patterns: [
      {
        outcomes: {
          search: "allowed",
          download: "approval-required",
          load: "approval-required",
          unload: "unverified",
        },
      },
    ],
  });
  assert.equal(unresolvedReport.steps[3].identityStatus, "unverified");
  assert.deepEqual(
    unresolvedReport.patterns[0].matchingRecordPositions,
    [2, 4],
  );
  assert.equal(unresolvedReport.patterns[0].hasUnresolvedOutcome, true);
  assert.equal(unresolvedReport.grantsPermission, false);
});
