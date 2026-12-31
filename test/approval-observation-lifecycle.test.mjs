import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const SCOPE_ID = "belt:observation-lifecycle";
const ITEM_A = "github.com/example-org/synthetic/skills/a";
const ITEM_B = "github.com/example-org/synthetic/skills/b";
const ITEM_NEW = "github.com/example-org/synthetic/skills/new";
const V1 = "a".repeat(40);
const V2 = "b".repeat(40);
const V3 = "c".repeat(40);

function beltFacts({
  itemId,
  version,
  isNewItem = false,
  observedVersions,
  scan = "passed",
}) {
  const evidence = deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    operations: ["load"],
    observedVersions,
  });
  return deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    itemId,
    currentVersion: version,
    isNewItem,
    scan,
    evidence,
  });
}

function observed(entries) {
  return deepFreeze(entries.map(([itemId, version]) => ({ itemId, version })));
}

const history = deepFreeze([
  {
    label: "both at first versions",
    entries: [
      [ITEM_A, V1],
      [ITEM_B, V1],
    ],
  },
  {
    label: "A advances independently",
    entries: [
      [ITEM_A, V2],
      [ITEM_B, V1],
    ],
  },
  { label: "A disappears", entries: [[ITEM_B, V1]] },
  {
    label: "A returns and B advances",
    entries: [
      [ITEM_A, V2],
      [ITEM_B, V2],
    ],
  },
  { label: "B disappears", entries: [[ITEM_A, V2]] },
  {
    label: "B returns at a later version",
    entries: [
      [ITEM_A, V2],
      [ITEM_B, V3],
    ],
  },
]);

function outcome(facts) {
  const decision = decideApproval(facts);
  return deepFreeze({
    outcome: decision.outcome,
    requiresHumanApproval: decision.requiresHumanApproval,
    reason: decision.reason,
  });
}

test("belt observedVersions snapshots track independent item lifecycles without state", () => {
  const originalResults = [];

  for (const snapshot of history) {
    const versions = new Map(snapshot.entries);
    for (const [itemId, lastKnown] of [
      [ITEM_A, V2],
      [ITEM_B, V3],
    ]) {
      const presentVersion = versions.get(itemId);
      const known = outcome(
        beltFacts({
          itemId,
          version: presentVersion ?? lastKnown,
          observedVersions: observed(snapshot.entries),
        }),
      );
      if (presentVersion === undefined) {
        assert.equal(
          known.outcome,
          "unverified",
          `${snapshot.label}: ${itemId} absent`,
        );
        assert.equal(known.requiresHumanApproval, true);
      } else {
        assert.equal(
          known.outcome,
          "allowed",
          `${snapshot.label}: ${itemId} known`,
        );
        assert.equal(known.requiresHumanApproval, false);
      }

      const update = outcome(
        beltFacts({
          itemId,
          version: presentVersion === V3 ? V2 : V3,
          observedVersions: observed(snapshot.entries),
        }),
      );
      if (presentVersion === undefined) {
        assert.equal(
          update.outcome,
          "unverified",
          `${snapshot.label}: ${itemId} missing update baseline`,
        );
        assert.equal(update.requiresHumanApproval, true);
      } else {
        assert.equal(
          update.outcome,
          "soft-warning",
          `${snapshot.label}: ${itemId} update`,
        );
        assert.equal(update.requiresHumanApproval, false);
      }

      originalResults.push({
        facts: beltFacts({
          itemId,
          version: presentVersion ?? lastKnown,
          observedVersions: observed(snapshot.entries),
        }),
        decision: known,
      });
    }

    const newItem = outcome(
      beltFacts({
        itemId: ITEM_NEW,
        version: V1,
        isNewItem: true,
        observedVersions: observed(snapshot.entries),
      }),
    );
    assert.equal(newItem.outcome, "allowed", `${snapshot.label}: new item`);
    assert.equal(newItem.requiresHumanApproval, false);
  }

  const failed = outcome(
    beltFacts({
      itemId: ITEM_A,
      version: V2,
      observedVersions: observed([
        [ITEM_A, V2],
        [ITEM_B, V3],
      ]),
      scan: "failed",
    }),
  );
  assert.equal(failed.outcome, "paused");
  assert.equal(failed.requiresHumanApproval, true);

  const missingEvidence = outcome(
    deepFreeze({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      itemId: ITEM_A,
      currentVersion: V2,
      isNewItem: false,
      scan: "passed",
    }),
  );
  assert.equal(missingEvidence.outcome, "approval-required");
  assert.equal(missingEvidence.requiresHumanApproval, true);

  for (const { facts, decision } of originalResults) {
    assert.deepStrictEqual(
      outcome(facts),
      decision,
      "later decisions do not change old results",
    );
  }
});

test("single skill supports exact and update settings, with human approval for new versions", () => {
  const skillId = "skill:synthetic-writer";
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const evidence = deepFreeze({
      valid: true,
      scope: "skill",
      scopeId: skillId,
      setting,
      operations: ["load"],
      itemId: skillId,
      approvedVersion: V1,
    });
    const facts = (version) =>
      deepFreeze({
        operation: "load",
        scope: "skill",
        scopeId: skillId,
        setting,
        itemId: skillId,
        currentVersion: version,
        isNewItem: false,
        scan: "passed",
        evidence,
      });

    const known = outcome(facts(V1));
    assert.equal(known.outcome, "allowed", `${setting}: known version`);
    assert.equal(known.requiresHumanApproval, false);

    const update = outcome(facts(V2));
    assert.equal(
      update.outcome,
      setting === "one-time" ? "approval-required" : "soft-warning",
      `${setting}: update`,
    );
    assert.equal(update.requiresHumanApproval, setting === "one-time");

    const failed = outcome({ ...facts(V2), scan: "failed" });
    assert.equal(failed.outcome, "paused", `${setting}: failed scan`);
    assert.equal(failed.requiresHumanApproval, true);

    const newSkill = outcome(
      deepFreeze({
        operation: "load",
        scope: "skill",
        scopeId: skillId,
        setting,
        itemId: skillId,
        currentVersion: V1,
        isNewItem: true,
        scan: "passed",
      }),
    );
    assert.equal(
      newSkill.outcome,
      "approval-required",
      `${setting}: new skill`,
    );
    assert.equal(newSkill.requiresHumanApproval, true);
  }
});
