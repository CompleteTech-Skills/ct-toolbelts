import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const VERSIONED_OPERATIONS = Object.freeze(["download", "load"]);

const SCOPE = "belt";
const SCOPE_ID = "belt:dual-expansion-matrix";

const SERVER_ALPHA = "server-alpha";
const SERVER_BETA = "server-beta";

const TOOL_FETCH = "fetch_item";
const TOOL_CHECK = "check_item";
const TOOL_EXPORT = "export_item";

const ID_ALPHA_FETCH = `${SERVER_ALPHA}/${TOOL_FETCH}`;
const ID_ALPHA_CHECK = `${SERVER_ALPHA}/${TOOL_CHECK}`;
const ID_ALPHA_EXPORT = `${SERVER_ALPHA}/${TOOL_EXPORT}`;
const ID_BETA_FETCH = `${SERVER_BETA}/${TOOL_FETCH}`;

const FP_ALPHA_FETCH_V1 = `sha256:${"1".repeat(64)}`;
const FP_ALPHA_CHECK_V1 = `sha256:${"2".repeat(64)}`;
const FP_ALPHA_CHECK_V2 = `sha256:${"3".repeat(64)}`;
const FP_ALPHA_EXPORT_V1 = `sha256:${"4".repeat(64)}`;
const FP_BETA_FETCH_V1 = `sha256:${"5".repeat(64)}`;

const SKILL_NAME = "notes-summary";
const SKILL_REPO = "github.com/example-org/synthetic-skills";
const SKILL_PATH = "skills/notes-summary";
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;
const SKILL_COMMIT_V1 = "a".repeat(40);
const SKILL_COMMIT_V2 = "b".repeat(40);

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

function makeExpandedBelt({
  alphaFetchFp = FP_ALPHA_FETCH_V1,
  alphaCheckFp = FP_ALPHA_CHECK_V2,
  alphaExportFp = FP_ALPHA_EXPORT_V1,
  betaFetchFp = FP_BETA_FETCH_V1,
  skillCommit = SKILL_COMMIT_V1,
} = {}) {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: SKILL_NAME,
        repo: SKILL_REPO,
        path: SKILL_PATH,
        commit: skillCommit,
      },
      {
        kind: "tool",
        server: SERVER_ALPHA,
        package: "npm:@example-org/server-alpha@1.1.0",
        tools: [
          { name: TOOL_FETCH, fingerprint: alphaFetchFp },
          { name: TOOL_CHECK, fingerprint: alphaCheckFp },
          { name: TOOL_EXPORT, fingerprint: alphaExportFp },
        ],
      },
      {
        kind: "tool",
        server: SERVER_BETA,
        package: "npm:@example-org/server-beta@1.0.0",
        tools: [{ name: TOOL_FETCH, fingerprint: betaFetchFp }],
      },
    ],
  });
}

function makeItemEvidence({
  setting,
  operations,
  itemId,
  approvedVersion,
  valid = true,
  scope = SCOPE,
  scopeId = SCOPE_ID,
}) {
  return deepFreeze({
    valid,
    scope,
    scopeId,
    setting,
    operations,
    itemId,
    approvedVersion,
  });
}

function makeNeverAskEvidence({
  operations,
  observedVersions,
  valid = true,
  scope = SCOPE,
  scopeId = SCOPE_ID,
}) {
  return deepFreeze({
    valid,
    scope,
    scopeId,
    setting: "never-ask",
    operations,
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function makeEquivalentInputs({
  setting,
  operation,
  grantOperations = [operation],
  includeSkillFact = true,
  includeAllEvidence = true,
  observedVersions = [
    { itemId: SKILL_ID, version: SKILL_COMMIT_V1 },
    { itemId: ID_ALPHA_FETCH, version: FP_ALPHA_FETCH_V1 },
    { itemId: ID_ALPHA_CHECK, version: FP_ALPHA_CHECK_V1 },
  ],
  scanById = {},
} = {}) {
  const belt = makeExpandedBelt();
  const isNeverAsk = setting === "never-ask";
  const neverAskGrant = includeAllEvidence
    ? makeNeverAskEvidence({ operations: grantOperations, observedVersions })
    : undefined;

  const toolEvidence = (itemId, approvedVersion, isNewItem) => {
    if (!includeAllEvidence) return undefined;
    if (isNeverAsk) return neverAskGrant;
    if (isNewItem) return undefined;
    return makeItemEvidence({
      setting,
      operations: grantOperations,
      itemId,
      approvedVersion,
    });
  };

  const skillEvidence = () => {
    if (!includeAllEvidence) return undefined;
    if (isNeverAsk) return neverAskGrant;
    return makeItemEvidence({
      setting,
      operations: grantOperations,
      itemId: SKILL_ID,
      approvedVersion: SKILL_COMMIT_V1,
    });
  };

  const toolFactsMixed = deepFreeze([
    {
      server: SERVER_ALPHA,
      name: TOOL_FETCH,
      fingerprint: FP_ALPHA_FETCH_V1,
      isNewItem: false,
      scan: scanById[ID_ALPHA_FETCH] ?? "passed",
      ...(toolEvidence(ID_ALPHA_FETCH, FP_ALPHA_FETCH_V1, false)
        ? { evidence: toolEvidence(ID_ALPHA_FETCH, FP_ALPHA_FETCH_V1, false) }
        : {}),
    },
    {
      server: SERVER_ALPHA,
      name: TOOL_CHECK,
      fingerprint: FP_ALPHA_CHECK_V2,
      isNewItem: false,
      scan: scanById[ID_ALPHA_CHECK] ?? "passed",
      ...(toolEvidence(ID_ALPHA_CHECK, FP_ALPHA_CHECK_V1, false)
        ? { evidence: toolEvidence(ID_ALPHA_CHECK, FP_ALPHA_CHECK_V1, false) }
        : {}),
    },
    {
      server: SERVER_ALPHA,
      name: TOOL_EXPORT,
      fingerprint: FP_ALPHA_EXPORT_V1,
      isNewItem: true,
      scan: scanById[ID_ALPHA_EXPORT] ?? "passed",
      ...(toolEvidence(ID_ALPHA_EXPORT, FP_ALPHA_EXPORT_V1, true)
        ? { evidence: toolEvidence(ID_ALPHA_EXPORT, FP_ALPHA_EXPORT_V1, true) }
        : {}),
    },
    {
      server: SERVER_BETA,
      name: TOOL_FETCH,
      fingerprint: FP_BETA_FETCH_V1,
      isNewItem: true,
      scan: scanById[ID_BETA_FETCH] ?? "passed",
      ...(toolEvidence(ID_BETA_FETCH, FP_BETA_FETCH_V1, true)
        ? { evidence: toolEvidence(ID_BETA_FETCH, FP_BETA_FETCH_V1, true) }
        : {}),
    },
  ]);

  const toolFactsNamed = deepFreeze(
    toolFactsMixed.map((fact) => ({
      server: fact.server,
      name: fact.name,
      isNewItem: fact.isNewItem,
      scan: fact.scan,
      ...(Object.hasOwn(fact, "evidence") ? { evidence: fact.evidence } : {}),
    })),
  );

  const skillFacts = deepFreeze(
    includeSkillFact
      ? [
          {
            repo: SKILL_REPO,
            path: SKILL_PATH,
            commit: SKILL_COMMIT_V1,
            isNewItem: false,
            scan: scanById[SKILL_ID] ?? "passed",
            ...(skillEvidence() ? { evidence: skillEvidence() } : {}),
          },
        ]
      : [],
  );

  return deepFreeze({
    namedInput: {
      belt,
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      toolFacts: toolFactsNamed,
    },
    mixedInput: {
      belt,
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      skillFacts,
      toolFacts: toolFactsMixed,
    },
  });
}

function projectDecision(decision) {
  return {
    itemId: decision.itemId,
    name: decision.name,
    server: decision.server,
    version: decision.version ?? decision.fingerprint,
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  };
}

function assertToolDecisionParity(namedDecisions, mixedDecisions) {
  assert.equal(Object.isFrozen(namedDecisions), true);
  assert.equal(Object.isFrozen(mixedDecisions), true);

  const mixedTools = mixedDecisions.filter((entry) => entry.kind === "tool");
  assert.equal(namedDecisions.length, mixedTools.length);
  for (const entry of namedDecisions) {
    assert.equal(Object.isFrozen(entry), true);
  }
  for (const entry of mixedDecisions) {
    assert.equal(Object.isFrozen(entry), true);
  }

  assert.deepEqual(
    mixedTools.map(projectDecision),
    namedDecisions.map(projectDecision),
  );
}

function byItemId(decisions) {
  return new Map(decisions.map((entry) => [entry.itemId, entry]));
}

const EXPECTED_OUTCOMES = deepFreeze({
  "one-time": {
    [SKILL_ID]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_ALPHA_FETCH]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_ALPHA_CHECK]: {
      outcome: "approval-required",
      requiresHumanApproval: true,
    },
    [ID_ALPHA_EXPORT]: {
      outcome: "approval-required",
      requiresHumanApproval: true,
    },
    [ID_BETA_FETCH]: {
      outcome: "approval-required",
      requiresHumanApproval: true,
    },
  },
  "one-time-plus-updates": {
    [SKILL_ID]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_ALPHA_FETCH]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_ALPHA_CHECK]: { outcome: "soft-warning", requiresHumanApproval: false },
    [ID_ALPHA_EXPORT]: {
      outcome: "approval-required",
      requiresHumanApproval: true,
    },
    [ID_BETA_FETCH]: {
      outcome: "approval-required",
      requiresHumanApproval: true,
    },
  },
  "never-ask": {
    [SKILL_ID]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_ALPHA_FETCH]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_ALPHA_CHECK]: { outcome: "soft-warning", requiresHumanApproval: false },
    [ID_ALPHA_EXPORT]: { outcome: "allowed", requiresHumanApproval: false },
    [ID_BETA_FETCH]: { outcome: "allowed", requiresHumanApproval: false },
  },
});

test("dual belt expansion matrix matches between decideNamedTools and decideMixedBelt", async (t) => {
  for (const setting of SETTINGS) {
    for (const operation of VERSIONED_OPERATIONS) {
      await t.test(`${setting} / ${operation}`, () => {
        const { namedInput, mixedInput } = makeEquivalentInputs({
          setting,
          operation,
        });

        const namedDecisions = decideNamedTools(namedInput);
        const mixedDecisions = decideMixedBelt(mixedInput);

        assertToolDecisionParity(namedDecisions, mixedDecisions);
        assert.deepEqual(
          mixedDecisions.map((entry) => entry.itemId),
          [
            SKILL_ID,
            ID_ALPHA_FETCH,
            ID_ALPHA_CHECK,
            ID_ALPHA_EXPORT,
            ID_BETA_FETCH,
          ],
        );

        const expected = EXPECTED_OUTCOMES[setting];
        const mixedMap = byItemId(mixedDecisions);
        for (const [itemId, exp] of Object.entries(expected)) {
          const actual = mixedMap.get(itemId);
          assert.ok(actual, `missing decision for ${itemId}`);
          assert.equal(actual.outcome, exp.outcome, `${itemId} outcome`);
          assert.equal(
            actual.requiresHumanApproval,
            exp.requiresHumanApproval,
            `${itemId} requiresHumanApproval`,
          );
          assert.equal(typeof actual.reason, "string");
          assert.ok(actual.reason.length > 0);
        }

        const skillControl = mixedMap.get(SKILL_ID);
        assert.equal(skillControl.kind, "skill");
        assert.equal(skillControl.version, SKILL_COMMIT_V1);
        assert.equal(skillControl.repo, SKILL_REPO);
        assert.equal(skillControl.path, SKILL_PATH);
        assert.equal(skillControl.server, null);

        // Existing server-alpha/fetch_item and added server-beta/fetch_item
        // share the same tool name but remain separate identities and outcomes.
        const alphaFetch = mixedMap.get(ID_ALPHA_FETCH);
        const betaFetch = mixedMap.get(ID_BETA_FETCH);
        assert.equal(alphaFetch.name, TOOL_FETCH);
        assert.equal(betaFetch.name, TOOL_FETCH);
        assert.notEqual(alphaFetch.itemId, betaFetch.itemId);
        assert.notEqual(alphaFetch.version, betaFetch.version);
      });
    }
  }
});

test("decisions.md distinction: one-time-plus-updates asks for both additions while never-ask allows them", () => {
  for (const operation of VERSIONED_OPERATIONS) {
    const withUpdates = byItemId(
      decideMixedBelt(
        makeEquivalentInputs({ setting: "one-time-plus-updates", operation })
          .mixedInput,
      ),
    );
    const neverAsk = byItemId(
      decideMixedBelt(
        makeEquivalentInputs({ setting: "never-ask", operation }).mixedInput,
      ),
    );

    // Unchanged existing items and the unrelated skill stay allowed under both.
    assert.equal(withUpdates.get(SKILL_ID).outcome, "allowed");
    assert.equal(neverAsk.get(SKILL_ID).outcome, "allowed");
    assert.equal(withUpdates.get(ID_ALPHA_FETCH).outcome, "allowed");
    assert.equal(neverAsk.get(ID_ALPHA_FETCH).outcome, "allowed");

    // Updated previously reviewed definition gets a soft warning under both.
    assert.equal(withUpdates.get(ID_ALPHA_CHECK).outcome, "soft-warning");
    assert.equal(neverAsk.get(ID_ALPHA_CHECK).outcome, "soft-warning");

    // Both additions ask first under one-time-plus-updates and pass under never-ask.
    assert.equal(withUpdates.get(ID_ALPHA_EXPORT).outcome, "approval-required");
    assert.equal(withUpdates.get(ID_BETA_FETCH).outcome, "approval-required");
    assert.equal(neverAsk.get(ID_ALPHA_EXPORT).outcome, "allowed");
    assert.equal(neverAsk.get(ID_BETA_FETCH).outcome, "allowed");
  }
});

test("never-ask load grant covers download for new items, but not for one-time or one-time-plus-updates", () => {
  for (const setting of SETTINGS) {
    const { namedInput, mixedInput } = makeEquivalentInputs({
      setting,
      operation: "download",
      grantOperations: ["load"],
    });

    const namedDecisions = decideNamedTools(namedInput);
    const mixedDecisions = decideMixedBelt(mixedInput);
    assertToolDecisionParity(namedDecisions, mixedDecisions);

    const mixedMap = byItemId(mixedDecisions);
    if (setting === "never-ask") {
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "allowed");
      assert.equal(mixedMap.get(ID_ALPHA_CHECK).outcome, "soft-warning");
      assert.equal(mixedMap.get(ID_ALPHA_EXPORT).outcome, "allowed");
      assert.equal(mixedMap.get(ID_BETA_FETCH).outcome, "allowed");
      assert.equal(mixedMap.get(SKILL_ID).outcome, "allowed");
    } else {
      for (const id of [
        SKILL_ID,
        ID_ALPHA_FETCH,
        ID_ALPHA_CHECK,
        ID_ALPHA_EXPORT,
        ID_BETA_FETCH,
      ]) {
        assert.equal(mixedMap.get(id).outcome, "approval-required", id);
        assert.equal(mixedMap.get(id).requiresHumanApproval, true, id);
      }
    }
  }
});

test("missing evidence never supplies consent under any setting or operation", async (t) => {
  for (const setting of SETTINGS) {
    for (const operation of VERSIONED_OPERATIONS) {
      await t.test(`no approval evidence: ${setting} / ${operation}`, () => {
        const { namedInput, mixedInput } = makeEquivalentInputs({
          setting,
          operation,
          includeAllEvidence: false,
        });

        const namedDecisions = decideNamedTools(namedInput);
        const mixedDecisions = decideMixedBelt(mixedInput);
        assertToolDecisionParity(namedDecisions, mixedDecisions);

        for (const decision of mixedDecisions) {
          assert.equal(decision.outcome, "approval-required");
          assert.equal(decision.requiresHumanApproval, true);
        }
      });
    }
  }

  await t.test(
    "missing tool facts for both additions fail closed without affecting existing items",
    () => {
      const { namedInput, mixedInput } = makeEquivalentInputs({
        setting: "never-ask",
        operation: "load",
      });

      const filteredNamedFacts = deepFreeze(
        namedInput.toolFacts.filter(
          (fact) =>
            !(fact.server === SERVER_ALPHA && fact.name === TOOL_EXPORT) &&
            !(fact.server === SERVER_BETA && fact.name === TOOL_FETCH),
        ),
      );
      const filteredMixedFacts = deepFreeze(
        mixedInput.toolFacts.filter(
          (fact) =>
            !(fact.server === SERVER_ALPHA && fact.name === TOOL_EXPORT) &&
            !(fact.server === SERVER_BETA && fact.name === TOOL_FETCH),
        ),
      );

      const namedDecisions = decideNamedTools({
        ...namedInput,
        toolFacts: filteredNamedFacts,
      });
      const mixedDecisions = decideMixedBelt({
        ...mixedInput,
        toolFacts: filteredMixedFacts,
      });
      assert.equal(Object.isFrozen(namedDecisions), true);
      assert.equal(Object.isFrozen(mixedDecisions), true);
      const mixedTools = mixedDecisions.filter(
        (entry) => entry.kind === "tool",
      );
      assert.deepEqual(
        mixedTools.map((entry) => ({
          itemId: entry.itemId,
          name: entry.name,
          server: entry.server,
          version: entry.version,
          outcome: entry.outcome,
          requiresHumanApproval: entry.requiresHumanApproval,
        })),
        namedDecisions.map((entry) => ({
          itemId: entry.itemId,
          name: entry.name,
          server: entry.server,
          version: entry.fingerprint,
          outcome: entry.outcome,
          requiresHumanApproval: entry.requiresHumanApproval,
        })),
      );
      const namedMap = byItemId(namedDecisions);
      const mixedMap = byItemId(mixedDecisions);
      assert.equal(mixedMap.get(SKILL_ID).outcome, "allowed");
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "allowed");
      assert.equal(mixedMap.get(ID_ALPHA_CHECK).outcome, "soft-warning");
      for (const id of [ID_ALPHA_EXPORT, ID_BETA_FETCH]) {
        assert.equal(namedMap.get(id).outcome, "unverified");
        assert.equal(mixedMap.get(id).outcome, "unverified");
        assert.equal(namedMap.get(id).requiresHumanApproval, true);
        assert.equal(mixedMap.get(id).requiresHumanApproval, true);
        assert.equal(
          namedMap.get(id).reason,
          "Item evidence is missing for this named tool.",
        );
        assert.equal(
          mixedMap.get(id).reason,
          "Tool fingerprint evidence is missing for this server and tool.",
        );
      }
    },
  );

  await t.test(
    "missing observedVersions under never-ask leaves existing items unverified",
    () => {
      const { namedInput, mixedInput } = makeEquivalentInputs({
        setting: "never-ask",
        operation: "load",
        observedVersions: [],
      });

      const namedDecisions = decideNamedTools(namedInput);
      const mixedDecisions = decideMixedBelt(mixedInput);
      assertToolDecisionParity(namedDecisions, mixedDecisions);

      const mixedMap = byItemId(mixedDecisions);
      assert.equal(mixedMap.get(SKILL_ID).outcome, "unverified");
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "unverified");
      assert.equal(mixedMap.get(ID_ALPHA_CHECK).outcome, "unverified");
      // New items are still explicitly flagged isNewItem: true and covered by never-ask.
      assert.equal(mixedMap.get(ID_ALPHA_EXPORT).outcome, "allowed");
      assert.equal(mixedMap.get(ID_BETA_FETCH).outcome, "allowed");
    },
  );

  await t.test(
    "missing scan evidence on load fails closed even under never-ask",
    () => {
      const { namedInput, mixedInput } = makeEquivalentInputs({
        setting: "never-ask",
        operation: "load",
      });

      const stripScan = (facts) =>
        deepFreeze(
          facts.map((fact) => {
            const copy = { ...fact };
            if (fact.server === SERVER_BETA && fact.name === TOOL_FETCH) {
              delete copy.scan;
            }
            return copy;
          }),
        );

      const namedDecisions = decideNamedTools({
        ...namedInput,
        toolFacts: stripScan(namedInput.toolFacts),
      });
      const mixedDecisions = decideMixedBelt({
        ...mixedInput,
        toolFacts: stripScan(mixedInput.toolFacts),
      });
      assertToolDecisionParity(namedDecisions, mixedDecisions);

      const mixedMap = byItemId(mixedDecisions);
      assert.equal(mixedMap.get(ID_BETA_FETCH).outcome, "unverified");
      assert.equal(mixedMap.get(ID_BETA_FETCH).requiresHumanApproval, true);
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "allowed");
    },
  );

  await t.test(
    "missing skill fact leaves the skill unverified while tool decisions remain valid",
    () => {
      const { mixedInput } = makeEquivalentInputs({
        setting: "one-time-plus-updates",
        operation: "load",
        includeSkillFact: false,
      });

      const mixedDecisions = decideMixedBelt(mixedInput);
      const mixedMap = byItemId(mixedDecisions);

      assert.equal(mixedMap.get(SKILL_ID).outcome, "unverified");
      assert.equal(mixedMap.get(SKILL_ID).requiresHumanApproval, true);
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "allowed");
      assert.equal(mixedMap.get(ID_ALPHA_CHECK).outcome, "soft-warning");
      assert.equal(mixedMap.get(ID_ALPHA_EXPORT).outcome, "approval-required");
      assert.equal(mixedMap.get(ID_BETA_FETCH).outcome, "approval-required");
    },
  );

  await t.test(
    "mismatched tool fingerprint in decideMixedBelt yields unverified",
    () => {
      const { mixedInput } = makeEquivalentInputs({
        setting: "never-ask",
        operation: "load",
      });

      const mismatchedFacts = deepFreeze(
        mixedInput.toolFacts.map((fact) =>
          fact.server === SERVER_ALPHA && fact.name === TOOL_FETCH
            ? { ...fact, fingerprint: FP_BETA_FETCH_V1 }
            : fact,
        ),
      );

      const mixedDecisions = decideMixedBelt({
        ...mixedInput,
        toolFacts: mismatchedFacts,
      });
      const mixedMap = byItemId(mixedDecisions);

      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "unverified");
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).requiresHumanApproval, true);
      assert.equal(mixedMap.get(ID_BETA_FETCH).outcome, "allowed");
    },
  );
});

test("failed scan pauses only the failing same-named tool under every setting", () => {
  for (const setting of SETTINGS) {
    for (const operation of VERSIONED_OPERATIONS) {
      const { namedInput, mixedInput } = makeEquivalentInputs({
        setting,
        operation,
        scanById: { [ID_BETA_FETCH]: "failed" },
      });

      const namedDecisions = decideNamedTools(namedInput);
      const mixedDecisions = decideMixedBelt(mixedInput);
      assertToolDecisionParity(namedDecisions, mixedDecisions);

      const mixedMap = byItemId(mixedDecisions);
      assert.equal(mixedMap.get(ID_BETA_FETCH).outcome, "paused");
      assert.equal(mixedMap.get(ID_BETA_FETCH).requiresHumanApproval, true);
      assert.equal(mixedMap.get(ID_ALPHA_FETCH).outcome, "allowed");
      assert.equal(mixedMap.get(SKILL_ID).outcome, "allowed");
    }
  }
});

test("single skill control rejects never-ask as unverified", () => {
  const decision = decideApproval({
    operation: "load",
    scope: "skill",
    scopeId: SKILL_ID,
    setting: "never-ask",
    itemId: SKILL_ID,
    currentVersion: SKILL_COMMIT_V2,
    isNewItem: false,
    scan: "passed",
    evidence: makeNeverAskEvidence({
      scope: "skill",
      scopeId: SKILL_ID,
      operations: ["load"],
      observedVersions: [{ itemId: SKILL_ID, version: SKILL_COMMIT_V1 }],
    }),
  });

  assert.equal(Object.isFrozen(decision), true);
  assert.equal(decision.outcome, "unverified");
  assert.equal(decision.requiresHumanApproval, true);
});
