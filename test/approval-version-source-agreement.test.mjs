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

const SCOPE_ID = "belt:source-agreement";
const TARGET = "skill:alpha";
const SIBLING_A = "skill:beta";
const SIBLING_B = "skill:gamma";

const V1 = "v1";
const V2 = "v2";
const V3 = "v3";

const NON_SKILL_SCOPES = Object.freeze([
  "belt",
  "provider",
  "source",
  "organization",
]);

const VERSIONED_CASES = Object.freeze([
  Object.freeze({
    label: "load (passed scan)",
    operation: "load",
    scan: "passed",
  }),
  Object.freeze({
    label: "download (passed scan)",
    operation: "download",
    scan: "passed",
  }),
  Object.freeze({
    label: "download (missing scan before retrieval)",
    operation: "download",
    scan: "missing",
  }),
]);

function makeFacts({
  operation,
  scan,
  scope = "belt",
  scopeId = SCOPE_ID,
  setting = "never-ask",
  itemId = TARGET,
  currentVersion = V1,
  isNewItem = false,
  evidence,
}) {
  return deepFreeze({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  });
}

function makeEvidence({
  scope = "belt",
  scopeId = SCOPE_ID,
  setting = "never-ask",
  operations = ["download", "load"],
  itemId,
  approvedVersion,
  observedVersions,
} = {}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId !== undefined ? { itemId } : {}),
    ...(approvedVersion !== undefined ? { approvedVersion } : {}),
    ...(observedVersions !== undefined ? { observedVersions } : {}),
  });
}

test("conflicting approvedVersion and observedVersions return unverified requiring review", async (t) => {
  for (const mode of VERSIONED_CASES) {
    for (const currentVersion of [V1, V2, V3]) {
      await t.test(`${mode.label}, current=${currentVersion}`, async () => {
        const evidence = makeEvidence({
          itemId: TARGET,
          approvedVersion: V1,
          observedVersions: [
            { itemId: SIBLING_A, version: V3 },
            { itemId: TARGET, version: V2 },
          ],
        });
        const result = decideApproval(
          makeFacts({
            operation: mode.operation,
            scan: mode.scan,
            currentVersion,
            evidence,
          }),
        );
        assert.equal(result.outcome, "unverified");
        assert.equal(result.requiresHumanApproval, true);
      });
    }
  }
});

test("blank item-specific approvedVersion conflicting with observedVersions returns unverified", async (t) => {
  for (const mode of VERSIONED_CASES) {
    for (const blank of ["", "   "]) {
      await t.test(
        `${mode.label}, approvedVersion=${JSON.stringify(blank)}`,
        async () => {
          const evidence = makeEvidence({
            itemId: TARGET,
            approvedVersion: blank,
            observedVersions: [{ itemId: TARGET, version: V1 }],
          });
          const result = decideApproval(
            makeFacts({
              operation: mode.operation,
              scan: mode.scan,
              currentVersion: V1,
              evidence,
            }),
          );
          assert.equal(result.outcome, "unverified");
          assert.equal(result.requiresHumanApproval, true);
        },
      );
    }
  }
});

test("failed scan stays paused even when approvedVersion and observedVersions conflict", async (t) => {
  for (const operation of ["download", "load"]) {
    await t.test(operation, async () => {
      const evidence = makeEvidence({
        itemId: TARGET,
        approvedVersion: V1,
        observedVersions: [{ itemId: TARGET, version: V2 }],
      });
      const result = decideApproval(
        makeFacts({
          operation,
          scan: "failed",
          currentVersion: V2,
          evidence,
        }),
      );
      assert.equal(result.outcome, "paused");
      assert.equal(result.requiresHumanApproval, true);
    });
  }
});

test("equal approvedVersion and observedVersions allow matching version and warn on change", async (t) => {
  for (const mode of VERSIONED_CASES) {
    await t.test(mode.label, async () => {
      const evidence = makeEvidence({
        itemId: TARGET,
        approvedVersion: V1,
        observedVersions: [
          { itemId: SIBLING_A, version: V3 },
          { itemId: TARGET, version: V1 },
        ],
      });
      const same = decideApproval(
        makeFacts({
          operation: mode.operation,
          scan: mode.scan,
          currentVersion: V1,
          evidence,
        }),
      );
      assert.equal(same.outcome, "allowed");
      assert.equal(same.requiresHumanApproval, false);

      const changed = decideApproval(
        makeFacts({
          operation: mode.operation,
          scan: mode.scan,
          currentVersion: V2,
          evidence,
        }),
      );
      assert.equal(changed.outcome, "soft-warning");
      assert.equal(changed.requiresHumanApproval, false);
    });
  }
});

test("either source alone works for matching and changed versions", async (t) => {
  for (const mode of VERSIONED_CASES) {
    const sources = [
      {
        name: "approvedVersion only (no observedVersions)",
        evidence: makeEvidence({
          itemId: TARGET,
          approvedVersion: V1,
        }),
      },
      {
        name: "approvedVersion only (empty observedVersions)",
        evidence: makeEvidence({
          itemId: TARGET,
          approvedVersion: V1,
          observedVersions: [],
        }),
      },
      {
        name: "approvedVersion only (unrelated siblings in observedVersions)",
        evidence: makeEvidence({
          itemId: TARGET,
          approvedVersion: V1,
          observedVersions: [
            { itemId: SIBLING_A, version: V2 },
            { itemId: SIBLING_B, version: V3 },
          ],
        }),
      },
      {
        name: "observedVersions only (scope-only record)",
        evidence: makeEvidence({
          observedVersions: [
            { itemId: TARGET, version: V1 },
            { itemId: SIBLING_A, version: V2 },
          ],
        }),
      },
      {
        name: "observedVersions only (itemId points to unrelated sibling)",
        evidence: makeEvidence({
          itemId: SIBLING_A,
          approvedVersion: V3,
          observedVersions: [{ itemId: TARGET, version: V1 }],
        }),
      },
    ];

    for (const source of sources) {
      await t.test(`${mode.label}: ${source.name}`, async () => {
        const same = decideApproval(
          makeFacts({
            operation: mode.operation,
            scan: mode.scan,
            currentVersion: V1,
            evidence: source.evidence,
          }),
        );
        assert.equal(same.outcome, "allowed");
        assert.equal(same.requiresHumanApproval, false);

        const changed = decideApproval(
          makeFacts({
            operation: mode.operation,
            scan: mode.scan,
            currentVersion: V2,
            evidence: source.evidence,
          }),
        );
        assert.equal(changed.outcome, "soft-warning");
        assert.equal(changed.requiresHumanApproval, false);
      });
    }
  }
});

test("reversed observation order gives the same decision", async (t) => {
  const cases = [
    {
      name: "conflicting with target",
      itemId: TARGET,
      approvedVersion: V1,
      observedVersions: [
        { itemId: SIBLING_A, version: V3 },
        { itemId: TARGET, version: V2 },
        { itemId: SIBLING_B, version: V1 },
      ],
      expectedOutcome: "unverified",
      expectedApproval: true,
    },
    {
      name: "equal with target",
      itemId: TARGET,
      approvedVersion: V1,
      observedVersions: [
        { itemId: SIBLING_A, version: V3 },
        { itemId: TARGET, version: V1 },
        { itemId: SIBLING_B, version: V2 },
      ],
      expectedOutcome: "allowed",
      expectedApproval: false,
    },
    {
      name: "unrelated siblings only",
      itemId: TARGET,
      approvedVersion: V1,
      observedVersions: [
        { itemId: SIBLING_A, version: V2 },
        { itemId: SIBLING_A, version: V3 },
        { itemId: SIBLING_B, version: V2 },
      ],
      expectedOutcome: "allowed",
      expectedApproval: false,
    },
    {
      name: "ambiguous target observations",
      itemId: TARGET,
      approvedVersion: V1,
      observedVersions: [
        { itemId: TARGET, version: V1 },
        { itemId: SIBLING_A, version: V3 },
        { itemId: TARGET, version: V2 },
      ],
      expectedOutcome: "unverified",
      expectedApproval: true,
    },
  ];

  for (const mode of VERSIONED_CASES) {
    for (const entry of cases) {
      await t.test(`${mode.label}: ${entry.name}`, async () => {
        const forward = decideApproval(
          makeFacts({
            operation: mode.operation,
            scan: mode.scan,
            currentVersion: V1,
            evidence: makeEvidence({
              itemId: entry.itemId,
              approvedVersion: entry.approvedVersion,
              observedVersions: entry.observedVersions,
            }),
          }),
        );
        const reversed = decideApproval(
          makeFacts({
            operation: mode.operation,
            scan: mode.scan,
            currentVersion: V1,
            evidence: makeEvidence({
              itemId: entry.itemId,
              approvedVersion: entry.approvedVersion,
              observedVersions: [...entry.observedVersions].reverse(),
            }),
          }),
        );
        assert.deepEqual(forward, reversed);
        assert.equal(forward.outcome, entry.expectedOutcome);
        assert.equal(forward.requiresHumanApproval, entry.expectedApproval);
      });
    }
  }
});

test("scope-only records keep existing never-ask semantics across non-skill scopes", async (t) => {
  for (const scope of NON_SKILL_SCOPES) {
    const scopeId = `${scope}:agreement-check`;
    await t.test(scope, async () => {
      const bareScope = makeEvidence({ scope, scopeId });
      assert.equal(
        decideApproval(
          makeFacts({
            operation: "download",
            scan: "missing",
            scope,
            scopeId,
            isNewItem: true,
            evidence: bareScope,
          }),
        ).outcome,
        "allowed",
      );
      assert.equal(
        decideApproval(
          makeFacts({
            operation: "load",
            scan: "passed",
            scope,
            scopeId,
            isNewItem: false,
            evidence: bareScope,
          }),
        ).outcome,
        "unverified",
      );

      const withObservation = makeEvidence({
        scope,
        scopeId,
        observedVersions: [{ itemId: TARGET, version: V1 }],
      });
      assert.equal(
        decideApproval(
          makeFacts({
            operation: "load",
            scan: "passed",
            scope,
            scopeId,
            currentVersion: V1,
            evidence: withObservation,
          }),
        ).outcome,
        "allowed",
      );
      assert.equal(
        decideApproval(
          makeFacts({
            operation: "load",
            scan: "passed",
            scope,
            scopeId,
            currentVersion: V2,
            evidence: withObservation,
          }),
        ).outcome,
        "soft-warning",
      );
      assert.equal(
        decideApproval(
          makeFacts({
            operation: "load",
            scan: "passed",
            scope,
            scopeId,
            itemId: SIBLING_A,
            currentVersion: V1,
            evidence: withObservation,
          }),
        ).outcome,
        "unverified",
      );
    });
  }
});

test("non-never-ask settings still ignore observedVersions", () => {
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const evidence = makeEvidence({
      setting,
      itemId: TARGET,
      approvedVersion: V1,
      observedVersions: [{ itemId: TARGET, version: V2 }],
    });
    const same = decideApproval(
      makeFacts({
        operation: "load",
        scan: "passed",
        setting,
        currentVersion: V1,
        evidence,
      }),
    );
    assert.equal(same.outcome, "allowed", setting);
  }
});
