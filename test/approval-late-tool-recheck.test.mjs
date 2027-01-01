import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_A1 = `sha256:${"1".repeat(64)}`;
const FP_A2 = `sha256:${"2".repeat(64)}`;
const FP_OTHER = `sha256:${"3".repeat(64)}`;
const FP_SIBLING = `sha256:${"4".repeat(64)}`;
const FP_B1 = `sha256:${"5".repeat(64)}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:late-recheck";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const ALL_OPERATIONS = ["search", "download", "load", "unload"];

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function snapshot(decisions) {
  return decisions.map((entry) => ({ ...entry }));
}

function makeEvidence(setting, itemId, approvedVersion, overrides = {}) {
  if (setting === "never-ask") {
    return deepFreeze({
      valid: true,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      operations: ALL_OPERATIONS,
      observedVersions: [{ itemId, version: approvedVersion }],
      ...overrides,
    });
  }
  return deepFreeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: ALL_OPERATIONS,
    itemId,
    approvedVersion,
    ...overrides,
  });
}

function makeInitialMixedBelt() {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: "github.com/example-org/skills",
        path: "skills/alpha",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "server-a",
        package: "npm:@example-org/server-a@1.0.0",
        tools: [
          { name: "fetch", fingerprint: FP_A1 },
          { name: "other", fingerprint: FP_OTHER },
        ],
      },
      {
        kind: "tool",
        server: "server-b",
        package: "npm:@example-org/server-b@1.0.0",
        tools: [{ name: "fetch", fingerprint: FP_B1 }],
      },
    ],
  });
}

function makeSingleToolBelt(server, name, fingerprint) {
  return deepFreeze({
    items: [
      {
        kind: "tool",
        server,
        tools: [{ name, fingerprint }],
      },
    ],
  });
}

function runInitialMixedDecision(setting) {
  const belt = makeInitialMixedBelt();
  const scopeEvidence =
    setting === "never-ask"
      ? deepFreeze({
          valid: true,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          operations: ALL_OPERATIONS,
          observedVersions: [
            {
              itemId: "github.com/example-org/skills/skills/alpha",
              version: COMMIT_A,
            },
            { itemId: "server-a/fetch", version: FP_A1 },
            { itemId: "server-a/other", version: FP_OTHER },
            { itemId: "server-b/fetch", version: FP_B1 },
          ],
        })
      : undefined;

  const initial = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    ...(scopeEvidence === undefined ? {} : { evidence: scopeEvidence }),
    skillFacts: deepFreeze([
      {
        repo: "github.com/example-org/skills",
        path: "skills/alpha",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
        ...(setting === "never-ask"
          ? {}
          : {
              evidence: makeEvidence(
                setting,
                "github.com/example-org/skills/skills/alpha",
                COMMIT_A,
              ),
            }),
      },
    ]),
    toolFacts: deepFreeze([
      {
        server: "server-a",
        name: "fetch",
        fingerprint: FP_A1,
        isNewItem: false,
        scan: "passed",
        ...(setting === "never-ask"
          ? {}
          : { evidence: makeEvidence(setting, "server-a/fetch", FP_A1) }),
      },
      {
        server: "server-a",
        name: "other",
        fingerprint: FP_OTHER,
        isNewItem: false,
        scan: "passed",
        ...(setting === "never-ask"
          ? {}
          : { evidence: makeEvidence(setting, "server-a/other", FP_OTHER) }),
      },
      {
        server: "server-b",
        name: "fetch",
        fingerprint: FP_B1,
        isNewItem: false,
        scan: "passed",
        ...(setting === "never-ask"
          ? {}
          : { evidence: makeEvidence(setting, "server-b/fetch", FP_B1) }),
      },
    ]),
  });

  assert.equal(Object.isFrozen(initial), true);
  assert.ok(initial.every(Object.isFrozen));

  const target = initial.find((entry) => entry.itemId === "server-a/fetch");
  assert.equal(target?.outcome, "allowed", `${setting} initial mixed result`);
  assert.equal(target?.requiresHumanApproval, false);

  return { initial, initialSnapshot: snapshot(initial) };
}

function assertMatchesDirect(namedDecision, directDecision, label) {
  assert.equal(Object.isFrozen(namedDecision), true, `${label} frozen`);
  assert.equal(
    namedDecision.outcome,
    directDecision.outcome,
    `${label} outcome`,
  );
  assert.equal(namedDecision.reason, directDecision.reason, `${label} reason`);
  assert.equal(
    namedDecision.requiresHumanApproval,
    directDecision.requiresHumanApproval,
    `${label} requiresHumanApproval`,
  );
}

test("withdrawn operation on first use overrides earlier mixed belt approval", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const { initial, initialSnapshot } = runInitialMixedDecision(setting);
      const withdrawnEvidence = makeEvidence(setting, "server-a/fetch", FP_A1, {
        operations: ["search", "download", "unload"],
      });

      const [rechecked] = decideNamedTools({
        belt: makeSingleToolBelt("server-a", "fetch", FP_A1),
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence: withdrawnEvidence,
        toolFacts: deepFreeze([
          {
            server: "server-a",
            name: "fetch",
            isNewItem: false,
            scan: "passed",
          },
        ]),
      });

      const direct = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-a/fetch",
        currentVersion: FP_A1,
        isNewItem: false,
        scan: "passed",
        evidence: withdrawnEvidence,
      });

      assertMatchesDirect(rechecked, direct, `${setting} withdrawn`);
      assert.equal(rechecked.outcome, "approval-required");
      assert.equal(rechecked.requiresHumanApproval, true);
      assert.deepEqual(initial, initialSnapshot);
    });
  }
});

test("changed tool fingerprint on first use is rechecked under every belt setting", async (t) => {
  const expectedOutcomes = {
    "one-time": { outcome: "approval-required", requiresHumanApproval: true },
    "one-time-plus-updates": {
      outcome: "soft-warning",
      requiresHumanApproval: false,
    },
    "never-ask": { outcome: "soft-warning", requiresHumanApproval: false },
  };

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const { initial, initialSnapshot } = runInitialMixedDecision(setting);
      const evidence = makeEvidence(setting, "server-a/fetch", FP_A1);

      const [rechecked] = decideNamedTools({
        belt: makeSingleToolBelt("server-a", "fetch", FP_A2),
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence,
        toolFacts: deepFreeze([
          {
            server: "server-a",
            name: "fetch",
            isNewItem: false,
            scan: "passed",
          },
        ]),
      });

      const direct = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-a/fetch",
        currentVersion: FP_A2,
        isNewItem: false,
        scan: "passed",
        evidence,
      });

      assertMatchesDirect(rechecked, direct, `${setting} changed fingerprint`);
      assert.equal(rechecked.fingerprint, FP_A2);
      assert.equal(rechecked.outcome, expectedOutcomes[setting].outcome);
      assert.equal(
        rechecked.requiresHumanApproval,
        expectedOutcomes[setting].requiresHumanApproval,
      );
      assert.deepEqual(initial, initialSnapshot);
    });
  }
});

test("newly observed sibling tool is evaluated independently under every belt setting", async (t) => {
  const expectedOutcomes = {
    "one-time": { outcome: "approval-required", requiresHumanApproval: true },
    "one-time-plus-updates": {
      outcome: "approval-required",
      requiresHumanApproval: true,
    },
    "never-ask": { outcome: "allowed", requiresHumanApproval: false },
  };

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const { initial, initialSnapshot } = runInitialMixedDecision(setting);
      const evidence = makeEvidence(setting, "server-a/fetch", FP_A1);

      const [rechecked] = decideNamedTools({
        belt: makeSingleToolBelt("server-a", "sibling", FP_SIBLING),
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence,
        toolFacts: deepFreeze([
          {
            server: "server-a",
            name: "sibling",
            isNewItem: true,
            scan: "passed",
          },
        ]),
      });

      const direct = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-a/sibling",
        currentVersion: FP_SIBLING,
        isNewItem: true,
        scan: "passed",
        evidence,
      });

      assertMatchesDirect(rechecked, direct, `${setting} sibling`);
      assert.equal(rechecked.itemId, "server-a/sibling");
      assert.equal(rechecked.outcome, expectedOutcomes[setting].outcome);
      assert.equal(
        rechecked.requiresHumanApproval,
        expectedOutcomes[setting].requiresHumanApproval,
      );
      assert.deepEqual(initial, initialSnapshot);
    });
  }
});

test("same tool name on another server cannot reuse the approved tool decision", async (t) => {
  const expectedOutcomes = {
    "one-time": "approval-required",
    "one-time-plus-updates": "approval-required",
    "never-ask": "unverified",
  };

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const { initial, initialSnapshot } = runInitialMixedDecision(setting);
      const serverAEvidence = makeEvidence(setting, "server-a/fetch", FP_A1);

      const [rechecked] = decideNamedTools({
        belt: makeSingleToolBelt("server-b", "fetch", FP_B1),
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence: serverAEvidence,
        toolFacts: deepFreeze([
          {
            server: "server-b",
            name: "fetch",
            isNewItem: false,
            scan: "passed",
          },
        ]),
      });

      const direct = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-b/fetch",
        currentVersion: FP_B1,
        isNewItem: false,
        scan: "passed",
        evidence: serverAEvidence,
      });

      assertMatchesDirect(rechecked, direct, `${setting} other server`);
      assert.equal(rechecked.itemId, "server-b/fetch");
      assert.equal(rechecked.outcome, expectedOutcomes[setting]);
      assert.equal(rechecked.requiresHumanApproval, true);
      assert.deepEqual(initial, initialSnapshot);
    });
  }
});

test("failed check after an earlier favorable mixed belt result pauses under every setting", async (t) => {
  for (const setting of SETTINGS) {
    for (const operation of ["download", "load"]) {
      await t.test(`${setting}/${operation}`, () => {
        const { initial, initialSnapshot } = runInitialMixedDecision(setting);
        const evidence = makeEvidence(setting, "server-a/fetch", FP_A1);

        const [rechecked] = decideNamedTools({
          belt: makeSingleToolBelt("server-a", "fetch", FP_A1),
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          evidence,
          toolFacts: deepFreeze([
            {
              server: "server-a",
              name: "fetch",
              isNewItem: false,
              scan: "failed",
            },
          ]),
        });

        const direct = decideApproval({
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          itemId: "server-a/fetch",
          currentVersion: FP_A1,
          isNewItem: false,
          scan: "failed",
          evidence,
        });

        assertMatchesDirect(
          rechecked,
          direct,
          `${setting}/${operation} failed`,
        );
        assert.equal(rechecked.outcome, "paused");
        assert.equal(rechecked.requiresHumanApproval, true);
        assert.deepEqual(initial, initialSnapshot);
      });
    }
  }
});

test("missing facts require human review on late tool recheck", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const { initial, initialSnapshot } = runInitialMixedDecision(setting);
      const evidence = makeEvidence(setting, "server-a/fetch", FP_A1);
      const belt = makeSingleToolBelt("server-a", "fetch", FP_A1);

      const [missingFact] = decideNamedTools({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence,
        toolFacts: deepFreeze([]),
      });
      assert.equal(missingFact.outcome, "unverified");
      assert.equal(missingFact.requiresHumanApproval, true);

      const [missingScan] = decideNamedTools({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence,
        toolFacts: deepFreeze([
          {
            server: "server-a",
            name: "fetch",
            isNewItem: false,
          },
        ]),
      });
      assert.equal(missingScan.outcome, "unverified");
      assert.equal(missingScan.requiresHumanApproval, true);

      const directMissingScan = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-a/fetch",
        currentVersion: FP_A1,
        isNewItem: false,
        scan: undefined,
        evidence,
      });
      assert.equal(directMissingScan.outcome, "unverified");
      assert.equal(directMissingScan.requiresHumanApproval, true);

      const [missingStatus] = decideNamedTools({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence,
        toolFacts: deepFreeze([
          {
            server: "server-a",
            name: "fetch",
            scan: "passed",
          },
        ]),
      });
      assert.equal(missingStatus.outcome, "unverified");
      assert.equal(missingStatus.requiresHumanApproval, true);

      const directMissingStatus = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-a/fetch",
        currentVersion: FP_A1,
        isNewItem: undefined,
        scan: "passed",
        evidence,
      });
      assert.equal(directMissingStatus.outcome, "unverified");
      assert.equal(directMissingStatus.requiresHumanApproval, true);

      assert.deepEqual(initial, initialSnapshot);
    });
  }
});

test("unrelated favorable tools cannot supply a decision for the requested tool", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const { initial, initialSnapshot } = runInitialMixedDecision(setting);
      const belt = makeSingleToolBelt("server-a", "fetch", FP_A1);

      const unrelatedFacts = deepFreeze([
        {
          server: "server-a",
          name: "other",
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence(setting, "server-a/other", FP_OTHER),
        },
        {
          server: "server-b",
          name: "fetch",
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence(setting, "server-b/fetch", FP_B1),
        },
      ]);

      const [withoutTargetFact] = decideNamedTools({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        toolFacts: unrelatedFacts,
      });
      assert.equal(withoutTargetFact.outcome, "unverified");
      assert.equal(withoutTargetFact.requiresHumanApproval, true);

      const [withUnrelatedScopeEvidence] = decideNamedTools({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        evidence: makeEvidence(setting, "server-a/other", FP_OTHER),
        toolFacts: deepFreeze([
          ...unrelatedFacts,
          {
            server: "server-a",
            name: "fetch",
            isNewItem: false,
            scan: "passed",
          },
        ]),
      });

      const direct = decideApproval({
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: "server-a/fetch",
        currentVersion: FP_A1,
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence(setting, "server-a/other", FP_OTHER),
      });

      assertMatchesDirect(
        withUnrelatedScopeEvidence,
        direct,
        `${setting} unrelated evidence`,
      );
      assert.equal(
        withUnrelatedScopeEvidence.outcome,
        setting === "never-ask" ? "unverified" : "approval-required",
      );
      assert.equal(withUnrelatedScopeEvidence.requiresHumanApproval, true);
      assert.deepEqual(initial, initialSnapshot);
    });
  }
});
