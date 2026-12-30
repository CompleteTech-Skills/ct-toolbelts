import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const collisionId = "shared-literal-id";
const previousVersion = "1".repeat(40);
const currentVersion = "2".repeat(40);
const items = [
  { itemId: "skill:alpha", version: previousVersion },
  { itemId: "skill:beta", version: previousVersion },
  { itemId: "skill:gamma", version: previousVersion },
];
const scopes = ["skill", "belt", "provider", "source", "organization"];

function evidence(scope, setting, itemId = "skill:alpha") {
  return {
    valid: true,
    scope,
    scopeId: collisionId,
    setting,
    operations: ["download", "load"],
    itemId: setting === "never-ask" ? undefined : itemId,
    approvedVersion: setting === "never-ask" ? undefined : previousVersion,
    observedVersions: setting === "never-ask" ? items : undefined,
  };
}

function loadFacts(
  scope,
  setting,
  current = currentVersion,
  itemId = "skill:alpha",
  approval = evidence(scope, setting, itemId),
  scan = "passed",
) {
  return {
    operation: "load",
    scope,
    scopeId: collisionId,
    setting,
    itemId,
    currentVersion: current,
    isNewItem: false,
    scan,
    evidence: approval,
  };
}

test("a colliding scope ID only matches evidence from the same scope", async (t) => {
  const settingsByScope = {
    skill: ["one-time", "one-time-plus-updates"],
    belt: ["one-time", "one-time-plus-updates", "never-ask"],
    provider: ["one-time", "one-time-plus-updates", "never-ask"],
    source: ["one-time", "one-time-plus-updates", "never-ask"],
    organization: ["one-time", "one-time-plus-updates", "never-ask"],
  };

  for (const targetScope of scopes) {
    for (const setting of settingsByScope[targetScope]) {
      await t.test(`${targetScope}/${setting}`, () => {
        const targetVersion =
          setting === "one-time" ? previousVersion : currentVersion;
        const targetItemId =
          targetScope === "skill" ? collisionId : "skill:alpha";
        for (const evidenceScope of scopes) {
          const decision = decideApproval(
            loadFacts(
              targetScope,
              setting,
              targetVersion,
              targetItemId,
              evidence(evidenceScope, setting, targetItemId),
            ),
          );
          if (evidenceScope === targetScope) {
            assert.equal(
              decision.outcome,
              setting === "one-time" ? "allowed" : "soft-warning",
              `${targetScope} evidence should apply to its matching scope`,
            );
            assert.equal(decision.requiresHumanApproval, false);
          } else {
            assert.equal(decision.outcome, "approval-required");
            assert.equal(decision.requiresHumanApproval, true);
          }
        }
      });
    }
  }
});

test("never-ask observed versions are selected by item ID within the matching scope", () => {
  const target = decideApproval(
    loadFacts("provider", "never-ask", currentVersion, "skill:beta"),
  );
  assert.equal(target.outcome, "soft-warning");
  assert.equal(target.requiresHumanApproval, false);

  const unrelatedScope = decideApproval(
    loadFacts(
      "provider",
      "never-ask",
      currentVersion,
      "skill:beta",
      evidence("organization", "never-ask"),
    ),
  );
  assert.equal(unrelatedScope.outcome, "approval-required");
  assert.equal(unrelatedScope.requiresHumanApproval, true);
});

test("a failed scan pauses a load even when matching evidence would otherwise allow it", () => {
  for (const [scope, setting] of [
    ["skill", "one-time"],
    ["skill", "one-time-plus-updates"],
    ["belt", "never-ask"],
    ["provider", "never-ask"],
    ["source", "never-ask"],
    ["organization", "never-ask"],
  ]) {
    const decision = decideApproval(
      loadFacts(
        scope,
        setting,
        previousVersion,
        "skill:alpha",
        undefined,
        "failed",
      ),
    );
    assert.equal(decision.outcome, "paused", `${scope}/${setting}`);
    assert.equal(decision.requiresHumanApproval, true, `${scope}/${setting}`);
  }
});

test("a batch keeps independent decisions when exactly one row has the wrong scope", () => {
  const rows = [
    { scope: "belt", evidenceScope: "belt", itemId: "skill:alpha" },
    { scope: "provider", evidenceScope: "source", itemId: "skill:beta" },
    {
      scope: "organization",
      evidenceScope: "organization",
      itemId: "skill:gamma",
    },
  ];
  const decisions = rows.map(({ scope, evidenceScope, itemId }) =>
    decideApproval(
      loadFacts(
        scope,
        "never-ask",
        previousVersion,
        itemId,
        evidence(evidenceScope, "never-ask"),
      ),
    ),
  );

  assert.deepEqual(
    decisions.map(({ outcome, requiresHumanApproval }) => ({
      outcome,
      requiresHumanApproval,
    })),
    [
      { outcome: "allowed", requiresHumanApproval: false },
      { outcome: "approval-required", requiresHumanApproval: true },
      { outcome: "allowed", requiresHumanApproval: false },
    ],
  );
});
