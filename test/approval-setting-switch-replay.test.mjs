import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const BELT_ID = "belt:synthetic-team";
const MEMBER_ID = "skill:synthetic-member";
const NEW_MEMBER_ID = "skill:synthetic-new-member";
const SINGLE_SKILL_ID = "skill:synthetic-single";

const V1 = "1.0.0";
const V2 = "2.0.0";
const V3 = "3.0.0";

const ALL_OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const VERSIONED_OPERATIONS = Object.freeze(["download", "load"]);
const BELT_SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const SKILL_SETTINGS = Object.freeze(["one-time", "one-time-plus-updates"]);

const REASON = Object.freeze({
  exact: "The exact approved version matches.",
  updated:
    "The approved item changed; updates remain covered with a soft warning.",
  differs: "This version differs from the exact approved version.",
  noMatch: "No valid approval evidence matches this operation and scope.",
  newAllowedScope: "The matching scope approval covers this new item.",
  newAllowedExact: "The new item and exact version were explicitly approved.",
  newNeedsApproval: "A new item needs approval under this setting.",
  paused: "The security scan failed; the item is paused.",
  skillNeverAsk:
    "Never ask is not an available setting for an individual skill.",
});

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function orderedPairs(values) {
  const pairs = [];
  for (const from of values) {
    for (const to of values) {
      if (from !== to) pairs.push([from, to]);
    }
  }
  return pairs;
}

function makeEvidence({
  valid = true,
  scope,
  scopeId,
  setting,
  operations,
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return deepFreeze({
    valid,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId !== undefined ? { itemId } : {}),
    ...(approvedVersion !== undefined ? { approvedVersion } : {}),
    ...(observedVersions !== undefined
      ? { observedVersions: observedVersions.map((entry) => ({ ...entry })) }
      : {}),
  });
}

function makeMemberEvidence({
  scope = "belt",
  scopeId = BELT_ID,
  setting,
  operations = VERSIONED_OPERATIONS,
  itemId = MEMBER_ID,
  version = V1,
}) {
  return makeEvidence({
    scope,
    scopeId,
    setting,
    operations,
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  });
}

function makeFacts({
  operation,
  scope = "belt",
  scopeId = BELT_ID,
  setting,
  itemId = MEMBER_ID,
  currentVersion = V1,
  isNewItem = false,
  scan = "passed",
  evidence,
}) {
  return deepFreeze({
    operation,
    scope,
    scopeId,
    setting,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(currentVersion !== undefined ? { currentVersion } : {}),
    ...(isNewItem !== undefined ? { isNewItem } : {}),
    ...(scan !== undefined ? { scan } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  });
}

function assertDecision(facts, outcome, reason, requiresHumanApproval, label) {
  assert.ok(Object.isFrozen(facts), `${label}: facts must be frozen`);
  if (facts.evidence !== undefined) {
    assert.ok(
      Object.isFrozen(facts.evidence),
      `${label}: evidence must be frozen`,
    );
  }
  const actual = decideApproval(facts);
  assert.ok(Object.isFrozen(actual), `${label}: decision must be frozen`);
  assert.deepEqual(actual, { outcome, reason, requiresHumanApproval }, label);
}

test("belt setting transitions require matching evidence as a known member advances", async (t) => {
  for (const [oldSetting, newSetting] of orderedPairs(BELT_SETTINGS)) {
    await t.test(`${oldSetting} -> ${newSetting}`, () => {
      for (const operation of VERSIONED_OPERATIONS) {
        const prefix = `belt ${oldSetting}->${newSetting} ${operation}`;
        const oldEvidence = makeMemberEvidence({
          setting: oldSetting,
          operations: [operation],
          version: V1,
        });
        const newEvidenceAtV1 = makeMemberEvidence({
          setting: newSetting,
          operations: [operation],
          version: V1,
        });
        const newEvidenceAtV2 = makeMemberEvidence({
          setting: newSetting,
          operations: [operation],
          version: V2,
        });

        // Baseline: old setting matches v1.
        const baselineFacts = makeFacts({
          operation,
          setting: oldSetting,
          currentVersion: V1,
          evidence: oldEvidence,
        });
        assertDecision(
          baselineFacts,
          "allowed",
          REASON.exact,
          false,
          `${prefix}: baseline v1`,
        );

        // Transition retaining old evidence cannot establish coverage under new setting.
        const retainedOldFacts = makeFacts({
          operation,
          setting: newSetting,
          currentVersion: V2,
          evidence: oldEvidence,
        });
        assertDecision(
          retainedOldFacts,
          "approval-required",
          REASON.noMatch,
          true,
          `${prefix}: stale old evidence at v2`,
        );

        // New evidence matching the new setting at v1 applies the new setting's update rule.
        const newAtV1Facts = makeFacts({
          operation,
          setting: newSetting,
          currentVersion: V2,
          evidence: newEvidenceAtV1,
        });
        if (newSetting === "one-time") {
          assertDecision(
            newAtV1Facts,
            "approval-required",
            REASON.differs,
            true,
            `${prefix}: new evidence at v1 under one-time`,
          );
        } else {
          assertDecision(
            newAtV1Facts,
            "soft-warning",
            REASON.updated,
            false,
            `${prefix}: new evidence at v1 under ${newSetting}`,
          );
        }

        // New evidence explicitly matching the new setting and v2 allows the version.
        const newAtV2Facts = makeFacts({
          operation,
          setting: newSetting,
          currentVersion: V2,
          evidence: newEvidenceAtV2,
        });
        assertDecision(
          newAtV2Facts,
          "allowed",
          REASON.exact,
          false,
          `${prefix}: new evidence at v2`,
        );

        // Failed scan always pauses regardless of retained or fresh evidence.
        assertDecision(
          makeFacts({
            operation,
            setting: newSetting,
            currentVersion: V2,
            scan: "failed",
            evidence: oldEvidence,
          }),
          "paused",
          REASON.paused,
          true,
          `${prefix}: failed scan with stale evidence`,
        );
        assertDecision(
          makeFacts({
            operation,
            setting: newSetting,
            currentVersion: V2,
            scan: "failed",
            evidence: newEvidenceAtV2,
          }),
          "paused",
          REASON.paused,
          true,
          `${prefix}: failed scan with fresh evidence`,
        );

        // Replaying the original frozen baseline facts stays unaffected by intervening calls.
        assertDecision(
          baselineFacts,
          "allowed",
          REASON.exact,
          false,
          `${prefix}: replay frozen baseline`,
        );
      }
    });
  }
});

test("switching back after an intervening edit rejects stale intervening evidence", async (t) => {
  for (const [originalSetting, interveningSetting] of orderedPairs(
    BELT_SETTINGS,
  )) {
    await t.test(
      `${originalSetting} -> ${interveningSetting} -> ${originalSetting}`,
      () => {
        for (const operation of VERSIONED_OPERATIONS) {
          const prefix = `switchback ${originalSetting}->${interveningSetting}->${originalSetting} ${operation}`;
          const originalEvidence = makeMemberEvidence({
            setting: originalSetting,
            operations: [operation],
            version: V1,
          });
          const interveningEvidence = makeMemberEvidence({
            setting: interveningSetting,
            operations: [operation],
            version: V2,
          });
          const restoredEvidence = makeMemberEvidence({
            setting: originalSetting,
            operations: [operation],
            version: V3,
          });

          assertDecision(
            makeFacts({
              operation,
              setting: originalSetting,
              currentVersion: V1,
              evidence: originalEvidence,
            }),
            "allowed",
            REASON.exact,
            false,
            `${prefix}: original v1`,
          );

          assertDecision(
            makeFacts({
              operation,
              setting: interveningSetting,
              currentVersion: V2,
              evidence: interveningEvidence,
            }),
            "allowed",
            REASON.exact,
            false,
            `${prefix}: intervening v2`,
          );

          // Switching back with only intervening evidence must not match on v2 or v3.
          assertDecision(
            makeFacts({
              operation,
              setting: originalSetting,
              currentVersion: V2,
              evidence: interveningEvidence,
            }),
            "approval-required",
            REASON.noMatch,
            true,
            `${prefix}: switch back at v2 with intervening evidence only`,
          );
          assertDecision(
            makeFacts({
              operation,
              setting: originalSetting,
              currentVersion: V3,
              evidence: interveningEvidence,
            }),
            "approval-required",
            REASON.noMatch,
            true,
            `${prefix}: switch back at v3 with intervening evidence only`,
          );

          // Failed scan during switch back pauses the item.
          assertDecision(
            makeFacts({
              operation,
              setting: originalSetting,
              currentVersion: V3,
              scan: "failed",
              evidence: interveningEvidence,
            }),
            "paused",
            REASON.paused,
            true,
            `${prefix}: switch back failed scan`,
          );

          // Explicit evidence matching the restored setting and v3 allows it.
          assertDecision(
            makeFacts({
              operation,
              setting: originalSetting,
              currentVersion: V3,
              evidence: restoredEvidence,
            }),
            "allowed",
            REASON.exact,
            false,
            `${prefix}: restored v3 evidence`,
          );
        }
      },
    );
  }
});

test("separate operations keep approval evidence distinct during setting transitions", async (t) => {
  for (const [oldSetting, newSetting] of orderedPairs(BELT_SETTINGS)) {
    await t.test(`${oldSetting} -> ${newSetting}`, () => {
      for (const grantedOp of ALL_OPERATIONS) {
        const oldOpEvidence = makeMemberEvidence({
          setting: oldSetting,
          operations: [grantedOp],
          version: V1,
        });
        const newOpEvidence = makeMemberEvidence({
          setting: newSetting,
          operations: [grantedOp],
          version: V2,
        });

        for (const requestedOp of ALL_OPERATIONS) {
          const isVersioned =
            requestedOp === "download" || requestedOp === "load";
          const label = `ops ${oldSetting}->${newSetting} grant=${grantedOp} req=${requestedOp}`;

          // Stale setting never grants any operation.
          assertDecision(
            makeFacts({
              operation: requestedOp,
              setting: newSetting,
              currentVersion: V2,
              evidence: oldOpEvidence,
            }),
            "approval-required",
            REASON.noMatch,
            true,
            `${label}: stale evidence`,
          );

          // Fresh evidence matches only the granted operation, except never-ask load covers download.
          const coveredByScopeDownload =
            newSetting === "never-ask" &&
            grantedOp === "load" &&
            requestedOp === "download";
          const matchesOp = grantedOp === requestedOp || coveredByScopeDownload;

          if (!matchesOp) {
            assertDecision(
              makeFacts({
                operation: requestedOp,
                setting: newSetting,
                currentVersion: V2,
                evidence: newOpEvidence,
              }),
              "approval-required",
              REASON.noMatch,
              true,
              `${label}: ungranted operation`,
            );
          } else if (isVersioned) {
            assertDecision(
              makeFacts({
                operation: requestedOp,
                setting: newSetting,
                currentVersion: V2,
                evidence: newOpEvidence,
              }),
              "allowed",
              REASON.exact,
              false,
              `${label}: granted versioned operation`,
            );
          } else {
            assertDecision(
              makeFacts({
                operation: requestedOp,
                setting: newSetting,
                currentVersion: V2,
                evidence: newOpEvidence,
              }),
              "allowed",
              `The approval covers this ${requestedOp} operation.`,
              false,
              `${label}: granted non-versioned operation`,
            );
          }
        }
      }
    });
  }
});

test("a new belt member follows the new setting after explicit evidence replaces stale evidence", async (t) => {
  for (const [oldSetting, newSetting] of orderedPairs(BELT_SETTINGS)) {
    await t.test(`${oldSetting} -> ${newSetting}`, () => {
      for (const operation of VERSIONED_OPERATIONS) {
        const prefix = `new-member ${oldSetting}->${newSetting} ${operation}`;
        const staleEvidence = makeMemberEvidence({
          setting: oldSetting,
          operations: [operation],
          itemId: MEMBER_ID,
          version: V1,
        });
        const newScopeEvidence = makeEvidence({
          scope: "belt",
          scopeId: BELT_ID,
          setting: newSetting,
          operations: [operation],
          ...(newSetting === "never-ask"
            ? { observedVersions: [{ itemId: MEMBER_ID, version: V1 }] }
            : { itemId: MEMBER_ID, approvedVersion: V2 }),
        });

        // Stale old evidence cannot cover the new member under the new setting.
        assertDecision(
          makeFacts({
            operation,
            setting: newSetting,
            itemId: NEW_MEMBER_ID,
            currentVersion: V2,
            isNewItem: true,
            evidence: staleEvidence,
          }),
          "approval-required",
          REASON.noMatch,
          true,
          `${prefix}: stale evidence`,
        );

        // With new setting evidence that does not explicitly name the new member:
        // never-ask covers it; the other two settings require approval.
        if (newSetting === "never-ask") {
          assertDecision(
            makeFacts({
              operation,
              setting: newSetting,
              itemId: NEW_MEMBER_ID,
              currentVersion: V2,
              isNewItem: true,
              evidence: newScopeEvidence,
            }),
            "allowed",
            REASON.newAllowedScope,
            false,
            `${prefix}: never-ask scope covers new member`,
          );
        } else {
          assertDecision(
            makeFacts({
              operation,
              setting: newSetting,
              itemId: NEW_MEMBER_ID,
              currentVersion: V2,
              isNewItem: true,
              evidence: newScopeEvidence,
            }),
            "approval-required",
            REASON.noMatch,
            true,
            `${prefix}: ${newSetting} does not cover unnamed new member`,
          );

          // Naming the new member with a stale version still requires approval.
          const newMemberStaleVersion = makeMemberEvidence({
            setting: newSetting,
            operations: [operation],
            itemId: NEW_MEMBER_ID,
            version: V1,
          });
          assertDecision(
            makeFacts({
              operation,
              setting: newSetting,
              itemId: NEW_MEMBER_ID,
              currentVersion: V2,
              isNewItem: true,
              evidence: newMemberStaleVersion,
            }),
            "approval-required",
            REASON.newNeedsApproval,
            true,
            `${prefix}: ${newSetting} new member stale version`,
          );

          // Naming the new member with exact v2 allows it.
          const newMemberExact = makeMemberEvidence({
            setting: newSetting,
            operations: [operation],
            itemId: NEW_MEMBER_ID,
            version: V2,
          });
          assertDecision(
            makeFacts({
              operation,
              setting: newSetting,
              itemId: NEW_MEMBER_ID,
              currentVersion: V2,
              isNewItem: true,
              evidence: newMemberExact,
            }),
            "allowed",
            REASON.newAllowedExact,
            false,
            `${prefix}: ${newSetting} new member exact v2`,
          );
        }

        // Failed scan always pauses the new member.
        assertDecision(
          makeFacts({
            operation,
            setting: newSetting,
            itemId: NEW_MEMBER_ID,
            currentVersion: V2,
            isNewItem: true,
            scan: "failed",
            evidence: newScopeEvidence,
          }),
          "paused",
          REASON.paused,
          true,
          `${prefix}: failed scan`,
        );
      }
    });
  }
});

test("single skill transitions cover its narrower choices and reject never-ask", async (t) => {
  for (const [oldSetting, newSetting] of orderedPairs(SKILL_SETTINGS)) {
    await t.test(`${oldSetting} -> ${newSetting}`, () => {
      for (const operation of VERSIONED_OPERATIONS) {
        const prefix = `skill ${oldSetting}->${newSetting} ${operation}`;
        const oldEvidence = makeMemberEvidence({
          scope: "skill",
          scopeId: SINGLE_SKILL_ID,
          setting: oldSetting,
          operations: [operation],
          itemId: SINGLE_SKILL_ID,
          version: V1,
        });
        const newEvidenceAtV1 = makeMemberEvidence({
          scope: "skill",
          scopeId: SINGLE_SKILL_ID,
          setting: newSetting,
          operations: [operation],
          itemId: SINGLE_SKILL_ID,
          version: V1,
        });
        const newEvidenceAtV2 = makeMemberEvidence({
          scope: "skill",
          scopeId: SINGLE_SKILL_ID,
          setting: newSetting,
          operations: [operation],
          itemId: SINGLE_SKILL_ID,
          version: V2,
        });

        assertDecision(
          makeFacts({
            operation,
            scope: "skill",
            scopeId: SINGLE_SKILL_ID,
            setting: oldSetting,
            itemId: SINGLE_SKILL_ID,
            currentVersion: V1,
            evidence: oldEvidence,
          }),
          "allowed",
          REASON.exact,
          false,
          `${prefix}: baseline v1`,
        );

        assertDecision(
          makeFacts({
            operation,
            scope: "skill",
            scopeId: SINGLE_SKILL_ID,
            setting: newSetting,
            itemId: SINGLE_SKILL_ID,
            currentVersion: V2,
            evidence: oldEvidence,
          }),
          "approval-required",
          REASON.noMatch,
          true,
          `${prefix}: stale old evidence`,
        );

        if (newSetting === "one-time") {
          assertDecision(
            makeFacts({
              operation,
              scope: "skill",
              scopeId: SINGLE_SKILL_ID,
              setting: newSetting,
              itemId: SINGLE_SKILL_ID,
              currentVersion: V2,
              evidence: newEvidenceAtV1,
            }),
            "approval-required",
            REASON.differs,
            true,
            `${prefix}: updated version under one-time`,
          );
        } else {
          assertDecision(
            makeFacts({
              operation,
              scope: "skill",
              scopeId: SINGLE_SKILL_ID,
              setting: newSetting,
              itemId: SINGLE_SKILL_ID,
              currentVersion: V2,
              evidence: newEvidenceAtV1,
            }),
            "soft-warning",
            REASON.updated,
            false,
            `${prefix}: updated version under one-time-plus-updates`,
          );
        }

        assertDecision(
          makeFacts({
            operation,
            scope: "skill",
            scopeId: SINGLE_SKILL_ID,
            setting: newSetting,
            itemId: SINGLE_SKILL_ID,
            currentVersion: V2,
            evidence: newEvidenceAtV2,
          }),
          "allowed",
          REASON.exact,
          false,
          `${prefix}: explicit v2 evidence`,
        );

        // Switch back with only intervening v2 evidence cannot authorize v3.
        assertDecision(
          makeFacts({
            operation,
            scope: "skill",
            scopeId: SINGLE_SKILL_ID,
            setting: oldSetting,
            itemId: SINGLE_SKILL_ID,
            currentVersion: V3,
            evidence: newEvidenceAtV2,
          }),
          "approval-required",
          REASON.noMatch,
          true,
          `${prefix}: switch back with intervening evidence only`,
        );

        assertDecision(
          makeFacts({
            operation,
            scope: "skill",
            scopeId: SINGLE_SKILL_ID,
            setting: newSetting,
            itemId: SINGLE_SKILL_ID,
            currentVersion: V2,
            scan: "failed",
            evidence: newEvidenceAtV2,
          }),
          "paused",
          REASON.paused,
          true,
          `${prefix}: failed scan`,
        );
      }
    });
  }

  await t.test("single skill rejects never-ask and pauses failed scans", () => {
    for (const operation of VERSIONED_OPERATIONS) {
      const neverAskEvidence = makeMemberEvidence({
        scope: "skill",
        scopeId: SINGLE_SKILL_ID,
        setting: "never-ask",
        operations: [operation],
        itemId: SINGLE_SKILL_ID,
        version: V1,
      });

      assertDecision(
        makeFacts({
          operation,
          scope: "skill",
          scopeId: SINGLE_SKILL_ID,
          setting: "never-ask",
          itemId: SINGLE_SKILL_ID,
          currentVersion: V2,
          evidence: neverAskEvidence,
        }),
        "unverified",
        REASON.skillNeverAsk,
        true,
        `skill never-ask ${operation}: unverified`,
      );

      assertDecision(
        makeFacts({
          operation,
          scope: "skill",
          scopeId: SINGLE_SKILL_ID,
          setting: "never-ask",
          itemId: SINGLE_SKILL_ID,
          currentVersion: V2,
          scan: "failed",
          evidence: neverAskEvidence,
        }),
        "paused",
        REASON.paused,
        true,
        `skill never-ask ${operation}: failed scan pauses`,
      );
    }
  });
});
