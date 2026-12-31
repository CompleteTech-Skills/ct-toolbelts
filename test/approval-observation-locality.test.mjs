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

const SCOPE_ID = "belt:observation-locality";
const PINNED = "github.com/example-org/synthetic/skills/pinned";
const UPDATED = "github.com/example-org/synthetic/skills/updated";
const MISSING = "github.com/example-org/synthetic/skills/missing";
const AMBIGUOUS = "github.com/example-org/synthetic/skills/ambiguous";
const UNRELATED_1 = "github.com/example-org/synthetic/skills/unrelated-one";
const UNRELATED_2 = "github.com/example-org/synthetic/skills/unrelated-two";

const V1 = "1".repeat(40);
const V2 = "2".repeat(40);
const V3 = "3".repeat(40);

const MEMBERS = deepFreeze([
  { id: PINNED, currentVersion: V1 },
  { id: UPDATED, currentVersion: V2 },
  { id: MISSING, currentVersion: V1 },
  { id: AMBIGUOUS, currentVersion: V1 },
]);

const REASON_ALLOWED = "The exact approved version matches.";
const REASON_SOFT_WARNING =
  "The approved item changed; updates remain covered with a soft warning.";
const REASON_MISSING = "The current or approved version is missing or blank.";
const REASON_AMBIGUOUS = "Observed item versions are ambiguous.";
const REASON_INVALID = "Observed item versions are invalid.";
const REASON_PAUSED = "The security scan failed; the item is paused.";
const REASON_NO_EVIDENCE =
  "No valid approval evidence matches this operation and scope.";
const REASON_SKILL_NEVER_ASK =
  "Never ask is not an available setting for an individual skill.";

function expectDecision(outcome, requiresHumanApproval, reason) {
  return { outcome, requiresHumanApproval, reason };
}

function makeEvidence({
  operation,
  operations = [operation],
  scope = "belt",
  scopeId = SCOPE_ID,
  setting = "never-ask",
  observedVersions,
  itemId,
  approvedVersion,
}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(approvedVersion !== undefined ? { approvedVersion } : {}),
    ...(observedVersions !== undefined ? { observedVersions } : {}),
  });
}

function evaluateMembers({ operation, evidence, scans = {} }) {
  return Object.fromEntries(
    MEMBERS.map((member) => {
      const result = decideApproval(
        deepFreeze({
          operation,
          scope: "belt",
          scopeId: SCOPE_ID,
          setting: "never-ask",
          itemId: member.id,
          currentVersion: member.currentVersion,
          isNewItem: false,
          scan: scans[member.id] ?? "passed",
          evidence,
        }),
      );
      return [
        member.id,
        {
          outcome: result.outcome,
          requiresHumanApproval: result.requiresHumanApproval,
          reason: result.reason,
        },
      ];
    }),
  );
}

const BASELINE_OBSERVATIONS = deepFreeze([
  { itemId: PINNED, version: V1 },
  { itemId: UPDATED, version: V1 },
  { itemId: AMBIGUOUS, version: V1 },
  { itemId: AMBIGUOUS, version: V2 },
  { itemId: UNRELATED_1, version: V1 },
  { itemId: UNRELATED_2, version: V3 },
]);

const BASELINE_EXPECTED = {
  [PINNED]: expectDecision("allowed", false, REASON_ALLOWED),
  [UPDATED]: expectDecision("soft-warning", false, REASON_SOFT_WARNING),
  [MISSING]: expectDecision("unverified", true, REASON_MISSING),
  [AMBIGUOUS]: expectDecision("unverified", true, REASON_AMBIGUOUS),
};

test("changing one observedVersions entry affects only that member", async (t) => {
  for (const operation of ["download", "load"]) {
    await t.test(operation, () => {
      const baselineEvidence = makeEvidence({
        operation,
        observedVersions: BASELINE_OBSERVATIONS,
      });
      const baselineResult = evaluateMembers({
        operation,
        evidence: baselineEvidence,
      });
      assert.deepStrictEqual(baselineResult, BASELINE_EXPECTED);

      const singleChanges = [
        {
          label: "pin shifts to a different version",
          observedVersions: [
            { itemId: PINNED, version: V2 },
            { itemId: UPDATED, version: V1 },
            { itemId: AMBIGUOUS, version: V1 },
            { itemId: AMBIGUOUS, version: V2 },
            { itemId: UNRELATED_1, version: V1 },
            { itemId: UNRELATED_2, version: V3 },
          ],
          expected: {
            ...BASELINE_EXPECTED,
            [PINNED]: expectDecision(
              "soft-warning",
              false,
              REASON_SOFT_WARNING,
            ),
          },
        },
        {
          label: "pinned member loses its observation",
          observedVersions: [
            { itemId: UPDATED, version: V1 },
            { itemId: AMBIGUOUS, version: V1 },
            { itemId: AMBIGUOUS, version: V2 },
            { itemId: UNRELATED_1, version: V1 },
            { itemId: UNRELATED_2, version: V3 },
          ],
          expected: {
            ...BASELINE_EXPECTED,
            [PINNED]: expectDecision("unverified", true, REASON_MISSING),
          },
        },
        {
          label: "updated member matches its current version",
          observedVersions: [
            { itemId: PINNED, version: V1 },
            { itemId: UPDATED, version: V2 },
            { itemId: AMBIGUOUS, version: V1 },
            { itemId: AMBIGUOUS, version: V2 },
            { itemId: UNRELATED_1, version: V1 },
            { itemId: UNRELATED_2, version: V3 },
          ],
          expected: {
            ...BASELINE_EXPECTED,
            [UPDATED]: expectDecision("allowed", false, REASON_ALLOWED),
          },
        },
        {
          label: "missing member gains an exact observation",
          observedVersions: [
            ...BASELINE_OBSERVATIONS,
            { itemId: MISSING, version: V1 },
          ],
          expected: {
            ...BASELINE_EXPECTED,
            [MISSING]: expectDecision("allowed", false, REASON_ALLOWED),
          },
        },
        {
          label: "pinned member gains a duplicate observation",
          observedVersions: [
            ...BASELINE_OBSERVATIONS,
            { itemId: PINNED, version: V2 },
          ],
          expected: {
            ...BASELINE_EXPECTED,
            [PINNED]: expectDecision("unverified", true, REASON_AMBIGUOUS),
          },
        },
        {
          label: "ambiguous member is reduced to one observation",
          observedVersions: [
            { itemId: PINNED, version: V1 },
            { itemId: UPDATED, version: V1 },
            { itemId: AMBIGUOUS, version: V1 },
            { itemId: UNRELATED_1, version: V1 },
            { itemId: UNRELATED_2, version: V3 },
          ],
          expected: {
            ...BASELINE_EXPECTED,
            [AMBIGUOUS]: expectDecision("allowed", false, REASON_ALLOWED),
          },
        },
        {
          label: "unrelated valid entry is replaced",
          observedVersions: [
            { itemId: PINNED, version: V1 },
            { itemId: UPDATED, version: V1 },
            { itemId: AMBIGUOUS, version: V1 },
            { itemId: AMBIGUOUS, version: V2 },
            { itemId: UNRELATED_1, version: V2 },
            { itemId: UNRELATED_2, version: V3 },
          ],
          expected: BASELINE_EXPECTED,
        },
        {
          label: "all records are reversed",
          observedVersions: [...BASELINE_OBSERVATIONS].reverse(),
          expected: BASELINE_EXPECTED,
        },
        {
          label: "all records are rotated",
          observedVersions: [
            ...BASELINE_OBSERVATIONS.slice(3),
            ...BASELINE_OBSERVATIONS.slice(0, 3),
          ],
          expected: BASELINE_EXPECTED,
        },
      ];

      for (const variant of singleChanges) {
        const result = evaluateMembers({
          operation,
          evidence: makeEvidence({
            operation,
            observedVersions: variant.observedVersions,
          }),
        });
        assert.deepStrictEqual(result, variant.expected, variant.label);
      }

      assert.deepStrictEqual(
        evaluateMembers({ operation, evidence: baselineEvidence }),
        BASELINE_EXPECTED,
        "replaying the baseline record yields identical results",
      );
    });
  }
});

test("duplicate observations remain ambiguous and fail closed even with identical versions", async (t) => {
  for (const operation of ["download", "load"]) {
    await t.test(operation, () => {
      const evidence = makeEvidence({
        operation,
        observedVersions: [
          { itemId: PINNED, version: V1 },
          { itemId: UPDATED, version: V1 },
          { itemId: AMBIGUOUS, version: V1 },
          { itemId: AMBIGUOUS, version: V1 },
          { itemId: UNRELATED_1, version: V2 },
        ],
      });
      assert.deepStrictEqual(
        evaluateMembers({ operation, evidence }),
        BASELINE_EXPECTED,
      );
    });
  }
});

test("malformed observedVersions fails every member with invalid reason, distinct from ambiguity", async (t) => {
  const sparse = new Array(2);
  sparse[1] = { itemId: PINNED, version: V1 };

  const malformedCases = [
    { label: "non-array string", value: "not-an-array" },
    { label: "non-array object", value: { [PINNED]: V1 } },
    { label: "sparse array hole", value: sparse },
    {
      label: "null entry",
      value: [{ itemId: PINNED, version: V1 }, null],
    },
    {
      label: "blank itemId",
      value: [
        { itemId: PINNED, version: V1 },
        { itemId: "   ", version: V1 },
      ],
    },
    {
      label: "non-string itemId",
      value: [
        { itemId: PINNED, version: V1 },
        { itemId: 42, version: V1 },
      ],
    },
    {
      label: "blank version",
      value: [
        { itemId: PINNED, version: V1 },
        { itemId: UNRELATED_1, version: "" },
      ],
    },
    {
      label: "non-string version",
      value: [
        { itemId: PINNED, version: V1 },
        { itemId: UNRELATED_1, version: 123 },
      ],
    },
  ];

  const allInvalid = Object.fromEntries(
    MEMBERS.map((member) => [
      member.id,
      expectDecision("unverified", true, REASON_INVALID),
    ]),
  );

  for (const operation of ["download", "load"]) {
    await t.test(operation, () => {
      assert.deepStrictEqual(
        evaluateMembers({
          operation,
          evidence: makeEvidence({
            operation,
            observedVersions: BASELINE_OBSERVATIONS,
          }),
        }),
        BASELINE_EXPECTED,
        "valid array with one duplicate keeps ambiguity local",
      );

      for (const malformed of malformedCases) {
        const result = evaluateMembers({
          operation,
          evidence: makeEvidence({
            operation,
            observedVersions: malformed.value,
          }),
        });
        assert.deepStrictEqual(result, allInvalid, malformed.label);
      }
    });
  }
});

test("download and load operations are evaluated independently against scope grants", () => {
  const downloadOnly = makeEvidence({
    operation: "download",
    operations: ["download"],
    observedVersions: BASELINE_OBSERVATIONS,
  });
  assert.deepStrictEqual(
    evaluateMembers({ operation: "download", evidence: downloadOnly }),
    BASELINE_EXPECTED,
  );
  const allApprovalRequired = Object.fromEntries(
    MEMBERS.map((member) => [
      member.id,
      expectDecision("approval-required", true, REASON_NO_EVIDENCE),
    ]),
  );
  assert.deepStrictEqual(
    evaluateMembers({ operation: "load", evidence: downloadOnly }),
    allApprovalRequired,
    "download-only grant does not authorize load",
  );

  const loadOnly = makeEvidence({
    operation: "load",
    operations: ["load"],
    observedVersions: BASELINE_OBSERVATIONS,
  });
  assert.deepStrictEqual(
    evaluateMembers({ operation: "load", evidence: loadOnly }),
    BASELINE_EXPECTED,
  );
  assert.deepStrictEqual(
    evaluateMembers({ operation: "download", evidence: loadOnly }),
    BASELINE_EXPECTED,
    "never-ask load grant also covers download while preserving per-member observation outcomes",
  );

  const unloadOnly = makeEvidence({
    operation: "unload",
    operations: ["unload"],
    observedVersions: BASELINE_OBSERVATIONS,
  });
  assert.deepStrictEqual(
    evaluateMembers({ operation: "download", evidence: unloadOnly }),
    allApprovalRequired,
  );
  assert.deepStrictEqual(
    evaluateMembers({ operation: "load", evidence: unloadOnly }),
    allApprovalRequired,
  );
});

test("a failed scan pauses only the affected member across valid and malformed evidence", async (t) => {
  for (const operation of ["download", "load"]) {
    await t.test(operation, () => {
      const result = evaluateMembers({
        operation,
        evidence: makeEvidence({
          operation,
          observedVersions: BASELINE_OBSERVATIONS,
        }),
        scans: { [PINNED]: "failed" },
      });
      assert.deepStrictEqual(result, {
        ...BASELINE_EXPECTED,
        [PINNED]: expectDecision("paused", true, REASON_PAUSED),
      });

      const malformedWithFailure = decideApproval(
        deepFreeze({
          operation,
          scope: "belt",
          scopeId: SCOPE_ID,
          setting: "never-ask",
          itemId: AMBIGUOUS,
          currentVersion: V1,
          isNewItem: false,
          scan: "failed",
          evidence: makeEvidence({
            operation,
            observedVersions: "malformed",
          }),
        }),
      );
      assert.deepStrictEqual(
        {
          outcome: malformedWithFailure.outcome,
          requiresHumanApproval: malformedWithFailure.requiresHumanApproval,
          reason: malformedWithFailure.reason,
        },
        expectDecision("paused", true, REASON_PAUSED),
      );
    });
  }
});

test("single skill rejects never-ask even when observedVersions is supplied", async (t) => {
  const skillId = "skill:synthetic-single";
  for (const operation of ["download", "load"]) {
    await t.test(operation, () => {
      const neverAsk = decideApproval(
        deepFreeze({
          operation,
          scope: "skill",
          scopeId: skillId,
          setting: "never-ask",
          itemId: skillId,
          currentVersion: V1,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            operation,
            scope: "skill",
            scopeId: skillId,
            setting: "never-ask",
            itemId: skillId,
            approvedVersion: V1,
            observedVersions: [{ itemId: skillId, version: V1 }],
          }),
        }),
      );
      assert.deepStrictEqual(
        {
          outcome: neverAsk.outcome,
          requiresHumanApproval: neverAsk.requiresHumanApproval,
          reason: neverAsk.reason,
        },
        expectDecision("unverified", true, REASON_SKILL_NEVER_ASK),
      );

      for (const setting of ["one-time", "one-time-plus-updates"]) {
        const evidence = makeEvidence({
          operation,
          scope: "skill",
          scopeId: skillId,
          setting,
          itemId: skillId,
          approvedVersion: V1,
          observedVersions: [{ itemId: skillId, version: V2 }],
        });
        const exact = decideApproval(
          deepFreeze({
            operation,
            scope: "skill",
            scopeId: skillId,
            setting,
            itemId: skillId,
            currentVersion: V1,
            isNewItem: false,
            scan: "passed",
            evidence,
          }),
        );
        assert.deepStrictEqual(
          {
            outcome: exact.outcome,
            requiresHumanApproval: exact.requiresHumanApproval,
            reason: exact.reason,
          },
          expectDecision("allowed", false, REASON_ALLOWED),
          `${setting}: exact approvedVersion ignores observedVersions`,
        );

        const changed = decideApproval(
          deepFreeze({
            operation,
            scope: "skill",
            scopeId: skillId,
            setting,
            itemId: skillId,
            currentVersion: V2,
            isNewItem: false,
            scan: "passed",
            evidence,
          }),
        );
        assert.deepStrictEqual(
          {
            outcome: changed.outcome,
            requiresHumanApproval: changed.requiresHumanApproval,
            reason: changed.reason,
          },
          setting === "one-time"
            ? expectDecision(
                "approval-required",
                true,
                "This version differs from the exact approved version.",
              )
            : expectDecision("soft-warning", false, REASON_SOFT_WARNING),
          `${setting}: version change follows skill setting`,
        );
      }
    });
  }
});
