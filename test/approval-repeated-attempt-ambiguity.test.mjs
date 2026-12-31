import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;
const ITEM = "skill:writer";

function attempt(
  operation,
  version,
  scan = operation === "download" ? "missing" : "passed",
) {
  const facts = {
    operation,
    scope: "skill",
    scopeId: ITEM,
    setting: "one-time",
    itemId: ITEM,
    currentVersion: version,
    isNewItem: false,
    scan,
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: ITEM,
      setting: "one-time",
      operations: [operation],
      itemId: ITEM,
      approvedVersion: version,
    },
  };
  return {
    kind: "skill",
    itemId: ITEM,
    version,
    facts,
    decision: decideApproval(facts),
  };
}

function find(groups, version = VERSION_A) {
  return groups.find((group) => group.version === version);
}

test("reversed repeat order has the same summary and preserves differing outcomes", () => {
  const downloads = [
    attempt("download", VERSION_A),
    attempt("download", VERSION_A),
  ];
  const loads = [
    attempt("load", VERSION_A, "passed"),
    attempt("load", VERSION_A, "failed"),
  ];
  const first = summarizeApprovalRepeatedAttemptAmbiguity({
    download: downloads,
    load: loads,
  });
  const reversed = summarizeApprovalRepeatedAttemptAmbiguity({
    download: [...downloads].reverse(),
    load: [...loads].reverse(),
  });
  assert.deepEqual(first, reversed);
  const group = find(first);
  assert.equal(group.classification, "ambiguous-repeats");
  assert.deepEqual(
    group.load.map(({ outcome, attempts, unmatchedAttempts }) => ({
      outcome,
      attempts,
      unmatchedAttempts,
    })),
    [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
      { outcome: "paused", attempts: 1, unmatchedAttempts: null },
    ],
  );
  assert.equal(group.unmatchedAttempts, 0);
});

test("two downloads and one load reports one unassigned download attempt", () => {
  const group = find(
    summarizeApprovalRepeatedAttemptAmbiguity({
      download: [
        attempt("download", VERSION_A),
        attempt("download", VERSION_A),
      ],
      load: [attempt("load", VERSION_A)],
    }),
  );
  assert.equal(group.classification, "interchangeable-repeats");
  assert.equal(group.unmatchedAttempts, 1);
  assert.equal(group.download[0].unmatchedAttempts, 1);
  assert.equal(group.load[0].unmatchedAttempts, 0);
});

test("one-sided attempts report every outcome as unmatched", () => {
  const group = find(
    summarizeApprovalRepeatedAttemptAmbiguity({
      download: [
        attempt("download", VERSION_A),
        attempt("download", VERSION_A, "failed"),
      ],
      load: [],
    }),
  );

  assert.equal(group.classification, "unmatched");
  assert.equal(group.unmatchedAttempts, 2);
  assert.deepEqual(
    group.download.map(({ outcome, attempts, unmatchedAttempts }) => ({
      outcome,
      attempts,
      unmatchedAttempts,
    })),
    [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: 1 },
      { outcome: "paused", attempts: 1, unmatchedAttempts: 1 },
    ],
  );
});

test("identical retries are interchangeable and single attempts form a unique pair", () => {
  const groups = summarizeApprovalRepeatedAttemptAmbiguity({
    download: [
      attempt("download", VERSION_A),
      attempt("download", VERSION_A),
      attempt("download", VERSION_B),
    ],
    load: [
      attempt("load", VERSION_A),
      attempt("load", VERSION_A),
      attempt("load", VERSION_B),
    ],
  });
  assert.equal(
    find(groups, VERSION_A).classification,
    "interchangeable-repeats",
  );
  assert.equal(find(groups, VERSION_B).classification, "unique-pair");
});

test("a paused retry makes repeated decisions ambiguous, while versions stay isolated", () => {
  const groups = summarizeApprovalRepeatedAttemptAmbiguity({
    download: [
      attempt("download", VERSION_A),
      attempt("download", VERSION_A),
      attempt("download", VERSION_B),
    ],
    load: [
      attempt("load", VERSION_A, "passed"),
      attempt("load", VERSION_A, "failed"),
      attempt("load", VERSION_B),
    ],
  });
  assert.equal(find(groups, VERSION_A).classification, "ambiguous-repeats");
  assert.equal(
    find(groups, VERSION_A).load.find(({ outcome }) => outcome === "paused")
      .attempts,
    1,
  );
  assert.equal(find(groups, VERSION_B).classification, "unique-pair");
});
