import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const PROVIDER_ID = "github.com/example-org/synthetic-skills";
const SKILL_A = `${PROVIDER_ID}/skills/alpha`;
const SKILL_B = `${PROVIDER_ID}/skills/bravo`;
const SKILL_C = `${PROVIDER_ID}/skills/charlie`;
const VERSION_A1 = "a".repeat(40);
const VERSION_A2 = "b".repeat(40);
const VERSION_B1 = "c".repeat(40);
const VERSION_B2 = "e".repeat(40);
const VERSION_C1 = "d".repeat(40);
const OPERATIONS = Object.freeze(["download", "load"]);

function evidence({ setting, itemId, approvedVersion, observedVersions }) {
  return Object.freeze({
    valid: true,
    scope: "provider",
    scopeId: PROVIDER_ID,
    setting,
    operations: OPERATIONS,
    ...(itemId ? { itemId } : {}),
    ...(approvedVersion ? { approvedVersion } : {}),
    ...(observedVersions ? { observedVersions } : {}),
  });
}

const providerEvidence = evidence({
  setting: "never-ask",
  observedVersions: [
    { itemId: SKILL_A, version: VERSION_A1 },
    { itemId: SKILL_B, version: VERSION_B1 },
  ],
});

const stages = [
  {
    name: "one exact skill",
    evidence: evidence({
      setting: "one-time",
      itemId: SKILL_A,
      approvedVersion: VERSION_A1,
    }),
    expected: {
      [SKILL_A]: ["allowed", false],
      [SKILL_B]: ["approval-required", true],
      [SKILL_C]: ["approval-required", true],
      [`${SKILL_A}@changed`]: ["approval-required", true],
    },
  },
  {
    name: "that skill and its updates",
    evidence: evidence({
      setting: "one-time-plus-updates",
      itemId: SKILL_A,
      approvedVersion: VERSION_A1,
    }),
    expected: {
      [SKILL_A]: ["allowed", false],
      [SKILL_B]: ["approval-required", true],
      [SKILL_C]: ["approval-required", true],
      [`${SKILL_A}@changed`]: ["soft-warning", false],
    },
  },
  {
    name: "no evidence",
    evidence: undefined,
    expected: {
      [SKILL_A]: ["approval-required", true],
      [SKILL_B]: ["approval-required", true],
      [SKILL_C]: ["approval-required", true],
      [`${SKILL_A}@changed`]: ["approval-required", true],
    },
  },
];

const subjects = [
  { label: SKILL_A, itemId: SKILL_A, version: VERSION_A1, isNewItem: false },
  { label: SKILL_B, itemId: SKILL_B, version: VERSION_B1, isNewItem: false },
  { label: SKILL_C, itemId: SKILL_C, version: VERSION_C1, isNewItem: true },
  {
    label: `${SKILL_A}@changed`,
    itemId: SKILL_A,
    version: VERSION_A2,
    isNewItem: false,
  },
];

test("replacement evidence narrows provider coverage without implicit history", async (t) => {
  // Start from a provider grant that covered both initial skills and updates.
  for (const operation of OPERATIONS) {
    for (const subject of subjects.slice(0, 2)) {
      assert.deepEqual(
        decideApproval({
          operation,
          scope: "provider",
          scopeId: PROVIDER_ID,
          setting: "never-ask",
          itemId: subject.itemId,
          currentVersion: subject.version,
          isNewItem: false,
          scan: "passed",
          evidence: providerEvidence,
        }),
        {
          outcome: "allowed",
          reason: "The exact approved version matches.",
          requiresHumanApproval: false,
        },
      );
    }
    for (const [itemId, version] of [
      [SKILL_A, VERSION_A2],
      [SKILL_B, VERSION_B2],
    ]) {
      const update = decideApproval({
        operation,
        scope: "provider",
        scopeId: PROVIDER_ID,
        setting: "never-ask",
        itemId,
        currentVersion: version,
        isNewItem: false,
        scan: "passed",
        evidence: providerEvidence,
      });
      assert.equal(
        update.outcome,
        "soft-warning",
        `${operation}: ${itemId} update`,
      );
      assert.equal(
        update.requiresHumanApproval,
        false,
        `${operation}: ${itemId} update`,
      );
    }
  }

  for (const stage of stages) {
    await t.test(stage.name, () => {
      for (const operation of OPERATIONS) {
        for (const subject of subjects) {
          const [outcome, requiresHumanApproval] =
            stage.expected[subject.label];
          const decision = decideApproval({
            operation,
            scope: "provider",
            scopeId: PROVIDER_ID,
            setting: stage.evidence?.setting ?? "one-time",
            itemId: subject.itemId,
            currentVersion: subject.version,
            isNewItem: subject.isNewItem,
            scan: "passed",
            ...(stage.evidence ? { evidence: stage.evidence } : {}),
          });
          assert.equal(
            decision.outcome,
            outcome,
            `${operation}: ${subject.label}`,
          );
          assert.equal(
            decision.requiresHumanApproval,
            requiresHumanApproval,
            `${operation}: ${subject.label}`,
          );
        }

        const paused = decideApproval({
          operation,
          scope: "provider",
          scopeId: PROVIDER_ID,
          setting: stage.evidence?.setting ?? "one-time",
          itemId: SKILL_A,
          currentVersion: VERSION_A1,
          isNewItem: false,
          scan: "failed",
          ...(stage.evidence ? { evidence: stage.evidence } : {}),
        });
        assert.equal(paused.outcome, "paused", `${operation}: failed scan`);
        assert.equal(
          paused.requiresHumanApproval,
          true,
          `${operation}: failed scan`,
        );
      }
    });
  }

  // Old facts are still reusable when supplied; later calls did not consult them.
  for (const operation of OPERATIONS) {
    const replay = decideApproval({
      operation,
      scope: "provider",
      scopeId: PROVIDER_ID,
      setting: "never-ask",
      itemId: SKILL_B,
      currentVersion: VERSION_B1,
      isNewItem: false,
      scan: "passed",
      evidence: providerEvidence,
    });
    assert.equal(replay.outcome, "allowed", `${operation}: supplied old facts`);
    assert.equal(
      replay.requiresHumanApproval,
      false,
      `${operation}: supplied old facts`,
    );
  }
});
