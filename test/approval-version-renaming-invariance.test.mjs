import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const SCOPE = Object.freeze({ scope: "belt", scopeId: "belt:synthetic" });
const VERSIONS = Object.freeze(["alpha", "beta", "gamma"]);
const RELABELINGS = Object.freeze([
  Object.freeze({ alpha: "z-version", beta: "m-version", gamma: "a-version" }),
  Object.freeze({
    alpha: "shared-prefix-00000000000000000003",
    beta: "shared-prefix-00000000000000000002",
    gamma: "shared-prefix-00000000000000000001",
  }),
]);

const operations = Object.freeze(["download", "load", "unload"]);
const settings = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

function renameVersion(version, mapping) {
  return mapping[version] ?? version;
}

function renameFacts(facts, mapping) {
  const evidence = facts.evidence;
  return {
    ...facts,
    ...(facts.currentVersion === undefined
      ? {}
      : { currentVersion: renameVersion(facts.currentVersion, mapping) }),
    ...(evidence === undefined
      ? {}
      : {
          evidence: {
            ...evidence,
            ...(evidence.approvedVersion === undefined
              ? {}
              : {
                  approvedVersion: renameVersion(
                    evidence.approvedVersion,
                    mapping,
                  ),
                }),
            ...(evidence.observedVersions === undefined
              ? {}
              : {
                  observedVersions: evidence.observedVersions.map((entry) => ({
                    ...entry,
                    version: renameVersion(entry.version, mapping),
                  })),
                }),
          },
        }),
  };
}

function explicitCase({ operation, setting, approved, current, isNewItem }) {
  const itemId = "item:explicit";
  return {
    operation,
    ...SCOPE,
    setting,
    itemId,
    currentVersion: current,
    isNewItem,
    scan: "passed",
    evidence: {
      valid: true,
      ...SCOPE,
      setting,
      operations: [operation],
      itemId,
      approvedVersion: approved,
    },
  };
}

function observedCase({ operation, approved, current, isNewItem = false }) {
  const itemId = "item:observed";
  return {
    operation,
    ...SCOPE,
    setting: "never-ask",
    itemId,
    currentVersion: current,
    isNewItem,
    scan: "passed",
    evidence: {
      valid: true,
      ...SCOPE,
      setting: "never-ask",
      operations: [operation],
      observedVersions: [
        { itemId: "item:sibling", version: "gamma" },
        { itemId, version: approved },
      ],
    },
  };
}

function casesFor(operation) {
  const cases = [];
  for (const setting of settings) {
    for (const [label, approved, current, isNewItem] of [
      ["explicit exact match", "alpha", "alpha", false],
      ["explicit changed version", "alpha", "beta", false],
      ["explicit new member exact match", "beta", "beta", true],
      ["explicit new member changed version", "alpha", "beta", true],
    ]) {
      cases.push({
        label: `${setting}: ${label}`,
        facts: explicitCase({
          operation,
          setting,
          approved,
          current,
          isNewItem,
        }),
      });
    }
  }
  for (const [label, approved, current, isNewItem] of [
    ["observed exact match", "alpha", "alpha", false],
    ["observed changed version", "alpha", "beta", false],
    ["observed new member", "beta", "beta", true],
  ]) {
    cases.push({
      label,
      facts: observedCase({ operation, approved, current, isNewItem }),
    });
  }
  return cases;
}

test("approval decisions depend on version equality, not lexical ordering", async (t) => {
  for (const operation of operations) {
    await t.test(operation, async (operationTest) => {
      for (const { label, facts } of casesFor(operation)) {
        await operationTest.test(label, () => {
          const original = decideApproval(facts);
          for (const [index, mapping] of RELABELINGS.entries()) {
            assert.deepEqual(
              decideApproval(renameFacts(facts, mapping)),
              original,
              `relabeling ${index + 1} changed ${label}`,
            );
          }
        });
      }
    });
  }
});

test("missing evidence and failed scans remain unresolved or paused after relabeling", () => {
  const base = explicitCase({
    operation: "load",
    setting: "one-time",
    approved: "alpha",
    current: "beta",
    isNewItem: false,
  });
  const controls = [
    { label: "missing evidence", facts: { ...base, evidence: undefined } },
    { label: "failed scan", facts: { ...base, scan: "failed" } },
  ];

  for (const { label, facts } of controls) {
    const original = decideApproval(facts);
    assert.notEqual(original.outcome, "allowed", label);
    for (const [index, mapping] of RELABELINGS.entries()) {
      assert.deepEqual(
        decideApproval(renameFacts(facts, mapping)),
        original,
        `relabeling ${index + 1} changed ${label}`,
      );
    }
  }
  assert.equal(decideApproval(controls[0].facts).outcome, "approval-required");
  assert.equal(decideApproval(controls[1].facts).outcome, "paused");
});

test("the fixed table includes lexical reversals and long common prefixes", () => {
  for (const mapping of RELABELINGS) {
    assert.deepEqual(
      VERSIONS.map((version) => mapping[version]),
      [mapping.alpha, mapping.beta, mapping.gamma],
    );
  }
  assert.ok(mappingOrderIsReversed(RELABELINGS[0]));
  assert.ok(mappingOrderIsReversed(RELABELINGS[1]));
});

function mappingOrderIsReversed(mapping) {
  return (
    mapping.alpha > mapping.beta &&
    mapping.beta > mapping.gamma &&
    mapping.alpha.length > 0
  );
}
