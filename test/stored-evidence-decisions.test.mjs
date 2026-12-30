import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { checkTrustState } from "../packages/core/src/trust-settings.ts";

const OPERATIONS = ["search", "download", "load", "unload"];
const SAVED_AT = "2026-12-30T00:00:00Z";
const BELT_SCOPE_ID = "belt:synthetic-mixed";
const SKILL_REPO = "github.com/example-org/synthetic-skills";
const SKILL_ALPHA_PATH = "skills/alpha";
const SKILL_BETA_PATH = "skills/beta";
const SKILL_ALPHA_ID = `${SKILL_REPO}/${SKILL_ALPHA_PATH}`;
const SKILL_BETA_ID = `${SKILL_REPO}/${SKILL_BETA_PATH}`;
const TOOL_SERVER = "synthetic-tools";
const TOOL_RUN_NAME = "run_check";
const TOOL_READ_NAME = "read_item";
const TOOL_RUN_ID = `${TOOL_SERVER}/${TOOL_RUN_NAME}`;
const TOOL_READ_ID = `${TOOL_SERVER}/${TOOL_READ_NAME}`;

const COMMIT_ALPHA_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_ALPHA_V2 = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA_V1 = "2123456789abcdef0123456789abcdef01234567";
const FP_RUN_V1 = `sha256:${"a".repeat(64)}`;
const FP_RUN_V2 = `sha256:${"b".repeat(64)}`;
const FP_READ_V1 = `sha256:${"c".repeat(64)}`;

function roundTripTrustState(state) {
  const serialized = JSON.stringify(state);
  return checkTrustState(JSON.parse(serialized));
}

function pickGrantByLabel(state, label) {
  const matches = state.grants.filter((entry) => entry.label === label);
  assert.equal(
    matches.length,
    1,
    `Expected exactly one fixture grant for label "${label}", found ${matches.length}.`,
  );
  return matches[0].grant;
}

function saved(label, grant) {
  return {
    grant,
    label,
    savedAt: SAVED_AT,
  };
}

function makeMixedBelt({
  alphaCommit = COMMIT_ALPHA_V1,
  betaCommit = COMMIT_BETA_V1,
  runFingerprint = FP_RUN_V1,
  readFingerprint = FP_READ_V1,
} = {}) {
  return {
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: SKILL_REPO,
        path: SKILL_ALPHA_PATH,
        commit: alphaCommit,
      },
      {
        kind: "tool",
        server: TOOL_SERVER,
        tools: [
          { name: TOOL_RUN_NAME, fingerprint: runFingerprint },
          { name: TOOL_READ_NAME, fingerprint: readFingerprint },
        ],
      },
      {
        kind: "skill",
        name: "beta",
        repo: SKILL_REPO,
        path: SKILL_BETA_PATH,
        commit: betaCommit,
      },
    ],
  };
}

function makeFixtureState({
  operations = OPERATIONS,
  observedVersions = [
    { itemId: SKILL_ALPHA_ID, version: COMMIT_ALPHA_V1 },
    { itemId: TOOL_RUN_ID, version: FP_RUN_V1 },
    { itemId: TOOL_READ_ID, version: FP_READ_V1 },
  ],
} = {}) {
  return {
    grants: [
      saved("belt:never-ask", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "never-ask",
        operations: [...operations],
        observedVersions: observedVersions.map((entry) => ({ ...entry })),
      }),
      saved("belt:never-ask-no-history", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "never-ask",
        operations: [...operations],
      }),
      saved("belt:never-ask-invalid", {
        valid: false,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "never-ask",
        operations: [...operations],
        observedVersions: observedVersions.map((entry) => ({ ...entry })),
      }),
      saved("belt:one-time:alpha", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time",
        operations: [...operations],
        itemId: SKILL_ALPHA_ID,
        approvedVersion: COMMIT_ALPHA_V1,
      }),
      saved("belt:one-time:run", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time",
        operations: [...operations],
        itemId: TOOL_RUN_ID,
        approvedVersion: FP_RUN_V1,
      }),
      saved("belt:one-time:read", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time",
        operations: [...operations],
        itemId: TOOL_READ_ID,
        approvedVersion: FP_READ_V1,
      }),
      saved("belt:updates:alpha", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time-plus-updates",
        operations: [...operations],
        itemId: SKILL_ALPHA_ID,
        approvedVersion: COMMIT_ALPHA_V1,
      }),
      saved("belt:updates:run", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time-plus-updates",
        operations: [...operations],
        itemId: TOOL_RUN_ID,
        approvedVersion: FP_RUN_V1,
      }),
      saved("belt:updates:read", {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time-plus-updates",
        operations: [...operations],
        itemId: TOOL_READ_ID,
        approvedVersion: FP_READ_V1,
      }),
      saved("belt:updates:alpha-invalid", {
        valid: false,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: "one-time-plus-updates",
        operations: [...operations],
        itemId: SKILL_ALPHA_ID,
        approvedVersion: COMMIT_ALPHA_V1,
      }),
    ],
    organizations: [],
  };
}

function decisionSummary(decision) {
  return {
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  };
}

function namedToolSummary(decisions) {
  return decisions.map((decision) => ({
    itemId: decision.itemId,
    server: decision.server,
    name: decision.name,
    fingerprint: decision.fingerprint,
    ...decisionSummary(decision),
  }));
}

function mixedBeltSummary(decisions) {
  return decisions.map((decision) => ({
    kind: decision.kind,
    itemId: decision.itemId,
    name: decision.name,
    version: decision.version,
    ...decisionSummary(decision),
  }));
}

function evaluateMixedBeltScenario(
  state,
  {
    operation,
    setting,
    belt,
    alphaEvidenceLabel,
    runEvidenceLabel,
    readEvidenceLabel,
    betaEvidenceLabel,
    sharedEvidenceLabel,
    alphaScan = "passed",
    betaScan = "passed",
    runScan = "passed",
    readScan = "passed",
    betaIsNewItem = false,
  },
) {
  const shared = sharedEvidenceLabel
    ? pickGrantByLabel(state, sharedEvidenceLabel)
    : undefined;
  const skillFacts = [
    {
      repo: SKILL_REPO,
      path: SKILL_ALPHA_PATH,
      commit: belt.items[0].commit,
      isNewItem: false,
      scan: alphaScan,
      ...(alphaEvidenceLabel
        ? { evidence: pickGrantByLabel(state, alphaEvidenceLabel) }
        : {}),
    },
    {
      repo: SKILL_REPO,
      path: SKILL_BETA_PATH,
      commit: belt.items[2].commit,
      isNewItem: betaIsNewItem,
      scan: betaScan,
      ...(betaEvidenceLabel
        ? { evidence: pickGrantByLabel(state, betaEvidenceLabel) }
        : {}),
    },
  ];
  const toolFacts = [
    {
      server: TOOL_SERVER,
      name: TOOL_RUN_NAME,
      fingerprint: belt.items[1].tools[0].fingerprint,
      isNewItem: false,
      scan: runScan,
      ...(runEvidenceLabel
        ? { evidence: pickGrantByLabel(state, runEvidenceLabel) }
        : {}),
    },
    {
      server: TOOL_SERVER,
      name: TOOL_READ_NAME,
      fingerprint: belt.items[1].tools[1].fingerprint,
      isNewItem: false,
      scan: readScan,
      ...(readEvidenceLabel
        ? { evidence: pickGrantByLabel(state, readEvidenceLabel) }
        : {}),
    },
  ];
  return mixedBeltSummary(
    decideMixedBelt({
      belt,
      operation,
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting,
      ...(shared === undefined ? {} : { evidence: shared }),
      skillFacts,
      toolFacts,
    }),
  );
}

test("decision engines match before and after serialization and checkTrustState across all operations and version changes", () => {
  const rawState = makeFixtureState();
  const validatedState = roundTripTrustState(rawState);

  assert.ok(Object.isFrozen(validatedState));
  assert.ok(Object.isFrozen(validatedState.grants));

  const updatedBelt = makeMixedBelt({
    alphaCommit: COMMIT_ALPHA_V2,
    runFingerprint: FP_RUN_V2,
  });

  const settingConfigs = [
    {
      setting: "one-time",
      alphaEvidenceLabel: "belt:one-time:alpha",
      runEvidenceLabel: "belt:one-time:run",
      readEvidenceLabel: "belt:one-time:read",
      expectedChangedOutcome: "approval-required",
      expectedChangedHuman: true,
    },
    {
      setting: "one-time-plus-updates",
      alphaEvidenceLabel: "belt:updates:alpha",
      runEvidenceLabel: "belt:updates:run",
      readEvidenceLabel: "belt:updates:read",
      expectedChangedOutcome: "soft-warning",
      expectedChangedHuman: false,
    },
    {
      setting: "never-ask",
      sharedEvidenceLabel: "belt:never-ask",
      expectedChangedOutcome: "soft-warning",
      expectedChangedHuman: false,
    },
  ];

  for (const config of settingConfigs) {
    for (const operation of OPERATIONS) {
      const scenario = {
        operation,
        setting: config.setting,
        belt: updatedBelt,
        ...(config.sharedEvidenceLabel
          ? { sharedEvidenceLabel: config.sharedEvidenceLabel }
          : {
              alphaEvidenceLabel: config.alphaEvidenceLabel,
              runEvidenceLabel: config.runEvidenceLabel,
              readEvidenceLabel: config.readEvidenceLabel,
            }),
      };

      const beforeMixed = evaluateMixedBeltScenario(rawState, scenario);
      const afterMixed = evaluateMixedBeltScenario(validatedState, scenario);
      assert.deepEqual(afterMixed, beforeMixed);

      const alphaDecision = afterMixed.find(
        (entry) => entry.itemId === SKILL_ALPHA_ID,
      );
      const runDecision = afterMixed.find(
        (entry) => entry.itemId === TOOL_RUN_ID,
      );
      const readDecision = afterMixed.find(
        (entry) => entry.itemId === TOOL_READ_ID,
      );
      const betaDecision = afterMixed.find(
        (entry) => entry.itemId === SKILL_BETA_ID,
      );

      if (operation === "download" || operation === "load") {
        assert.equal(alphaDecision.outcome, config.expectedChangedOutcome);
        assert.equal(
          alphaDecision.requiresHumanApproval,
          config.expectedChangedHuman,
        );
        assert.equal(runDecision.outcome, config.expectedChangedOutcome);
        assert.equal(
          runDecision.requiresHumanApproval,
          config.expectedChangedHuman,
        );
        assert.equal(readDecision.outcome, "allowed");
        assert.equal(readDecision.requiresHumanApproval, false);

        if (config.setting === "never-ask") {
          assert.equal(betaDecision.outcome, "unverified");
          assert.equal(betaDecision.requiresHumanApproval, true);
        } else {
          assert.equal(betaDecision.outcome, "approval-required");
          assert.equal(betaDecision.requiresHumanApproval, true);
        }
      } else if (operation === "search") {
        if (config.setting === "never-ask") {
          assert.equal(alphaDecision.outcome, "allowed");
          assert.equal(runDecision.outcome, "allowed");
          assert.equal(readDecision.outcome, "allowed");
          assert.equal(betaDecision.outcome, "allowed");
        } else {
          // decideMixedBelt uses input.evidence for skill search, while
          // decideNamedTools forwards per-tool fact.evidence.
          assert.equal(alphaDecision.outcome, "approval-required");
          assert.equal(runDecision.outcome, "allowed");
          assert.equal(readDecision.outcome, "allowed");
          assert.equal(betaDecision.outcome, "approval-required");
        }
      } else {
        assert.equal(alphaDecision.outcome, "allowed");
        assert.equal(runDecision.outcome, "allowed");
        assert.equal(readDecision.outcome, "allowed");
        if (config.setting === "never-ask") {
          assert.equal(betaDecision.outcome, "allowed");
        } else {
          assert.equal(betaDecision.outcome, "approval-required");
          assert.equal(betaDecision.requiresHumanApproval, true);
        }
      }

      const namedInput = (state) => ({
        belt: updatedBelt,
        operation,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting: config.setting,
        ...(config.sharedEvidenceLabel
          ? { evidence: pickGrantByLabel(state, config.sharedEvidenceLabel) }
          : {}),
        toolFacts: [
          {
            server: TOOL_SERVER,
            name: TOOL_RUN_NAME,
            isNewItem: false,
            scan: "passed",
            ...(config.runEvidenceLabel
              ? { evidence: pickGrantByLabel(state, config.runEvidenceLabel) }
              : {}),
          },
          {
            server: TOOL_SERVER,
            name: TOOL_READ_NAME,
            isNewItem: false,
            scan: "passed",
            ...(config.readEvidenceLabel
              ? { evidence: pickGrantByLabel(state, config.readEvidenceLabel) }
              : {}),
          },
        ],
      });

      assert.deepEqual(
        namedToolSummary(decideNamedTools(namedInput(validatedState))),
        namedToolSummary(decideNamedTools(namedInput(rawState))),
      );

      const singleAlpha = (state) =>
        decisionSummary(
          decideApproval({
            operation,
            scope: "belt",
            scopeId: BELT_SCOPE_ID,
            setting: config.setting,
            itemId: SKILL_ALPHA_ID,
            currentVersion: COMMIT_ALPHA_V2,
            isNewItem: false,
            scan: "passed",
            evidence: pickGrantByLabel(
              state,
              config.sharedEvidenceLabel ?? config.alphaEvidenceLabel,
            ),
          }),
        );
      const singleRun = (state) =>
        decisionSummary(
          decideApproval({
            operation,
            scope: "belt",
            scopeId: BELT_SCOPE_ID,
            setting: config.setting,
            itemId: TOOL_RUN_ID,
            currentVersion: FP_RUN_V2,
            isNewItem: false,
            scan: "passed",
            evidence: pickGrantByLabel(
              state,
              config.sharedEvidenceLabel ?? config.runEvidenceLabel,
            ),
          }),
        );

      assert.deepEqual(singleAlpha(validatedState), singleAlpha(rawState));
      assert.deepEqual(singleRun(validatedState), singleRun(rawState));
      if (operation !== "search" || config.sharedEvidenceLabel) {
        assert.deepEqual(
          singleAlpha(validatedState),
          decisionSummary(alphaDecision),
        );
      }
      assert.deepEqual(singleRun(validatedState), decisionSummary(runDecision));
    }
  }
});

test("reordering saved operations and observed versions preserves identical decisions", () => {
  const baselineState = roundTripTrustState(
    makeFixtureState({
      operations: ["search", "download", "load", "unload"],
      observedVersions: [
        { itemId: SKILL_ALPHA_ID, version: COMMIT_ALPHA_V1 },
        { itemId: TOOL_RUN_ID, version: FP_RUN_V1 },
        { itemId: TOOL_READ_ID, version: FP_READ_V1 },
      ],
    }),
  );
  const reorderedRaw = makeFixtureState({
    operations: ["unload", "load", "search", "download"],
    observedVersions: [
      { itemId: TOOL_READ_ID, version: FP_READ_V1 },
      { itemId: SKILL_ALPHA_ID, version: COMMIT_ALPHA_V1 },
      { itemId: TOOL_RUN_ID, version: FP_RUN_V1 },
    ],
  });
  const reorderedValidated = roundTripTrustState(reorderedRaw);

  const belt = makeMixedBelt({
    alphaCommit: COMMIT_ALPHA_V2,
    runFingerprint: FP_RUN_V2,
  });

  for (const operation of OPERATIONS) {
    const scenario = {
      operation,
      setting: "never-ask",
      belt,
      sharedEvidenceLabel: "belt:never-ask",
    };
    const baseDecisions = evaluateMixedBeltScenario(baselineState, scenario);
    const reorderedBefore = evaluateMixedBeltScenario(reorderedRaw, scenario);
    const reorderedAfter = evaluateMixedBeltScenario(
      reorderedValidated,
      scenario,
    );

    assert.deepEqual(reorderedBefore, baseDecisions);
    assert.deepEqual(reorderedAfter, baseDecisions);

    const namedInput = (state) => ({
      belt,
      operation,
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting: "never-ask",
      evidence: pickGrantByLabel(state, "belt:never-ask"),
      toolFacts: [
        {
          server: TOOL_SERVER,
          name: TOOL_READ_NAME,
          isNewItem: false,
          scan: "passed",
        },
        {
          server: TOOL_SERVER,
          name: TOOL_RUN_NAME,
          isNewItem: false,
          scan: "passed",
        },
      ],
    });
    assert.deepEqual(
      namedToolSummary(decideNamedTools(namedInput(reorderedValidated))),
      namedToolSummary(decideNamedTools(namedInput(baselineState))),
    );
    assert.deepEqual(
      namedToolSummary(decideNamedTools(namedInput(reorderedRaw))),
      namedToolSummary(decideNamedTools(namedInput(baselineState))),
    );
  }
});

test("invalid records, missing history, and failed scans stay unresolved or paused after round-trip", () => {
  const rawState = makeFixtureState();
  const validatedState = roundTripTrustState(rawState);
  const belt = makeMixedBelt();

  for (const operation of OPERATIONS) {
    const invalidScenario = {
      operation,
      setting: "never-ask",
      belt,
      sharedEvidenceLabel: "belt:never-ask-invalid",
    };
    const invalidBefore = evaluateMixedBeltScenario(rawState, invalidScenario);
    const invalidAfter = evaluateMixedBeltScenario(
      validatedState,
      invalidScenario,
    );
    assert.deepEqual(invalidAfter, invalidBefore);
    for (const entry of invalidAfter) {
      assert.equal(entry.outcome, "approval-required");
      assert.equal(entry.requiresHumanApproval, true);
    }

    const invalidDirect = (state) =>
      decisionSummary(
        decideApproval({
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE_ID,
          setting: "one-time-plus-updates",
          itemId: SKILL_ALPHA_ID,
          currentVersion: COMMIT_ALPHA_V1,
          isNewItem: false,
          scan: "passed",
          evidence: pickGrantByLabel(state, "belt:updates:alpha-invalid"),
        }),
      );
    assert.deepEqual(invalidDirect(validatedState), invalidDirect(rawState));
    assert.equal(invalidDirect(validatedState).outcome, "approval-required");
    assert.equal(invalidDirect(validatedState).requiresHumanApproval, true);

    const missingHistoryScenario = {
      operation,
      setting: "never-ask",
      belt,
      sharedEvidenceLabel: "belt:never-ask-no-history",
    };
    const missingBefore = evaluateMixedBeltScenario(
      rawState,
      missingHistoryScenario,
    );
    const missingAfter = evaluateMixedBeltScenario(
      validatedState,
      missingHistoryScenario,
    );
    assert.deepEqual(missingAfter, missingBefore);

    if (operation === "download" || operation === "load") {
      for (const entry of missingAfter) {
        assert.equal(entry.outcome, "unverified");
        assert.equal(entry.requiresHumanApproval, true);
      }

      const failedScenario = {
        operation,
        setting: "never-ask",
        belt,
        sharedEvidenceLabel: "belt:never-ask",
        alphaScan: "failed",
        runScan: "failed",
      };
      const failedBefore = evaluateMixedBeltScenario(rawState, failedScenario);
      const failedAfter = evaluateMixedBeltScenario(
        validatedState,
        failedScenario,
      );
      assert.deepEqual(failedAfter, failedBefore);

      const failedAlpha = failedAfter.find(
        (entry) => entry.itemId === SKILL_ALPHA_ID,
      );
      const failedRun = failedAfter.find(
        (entry) => entry.itemId === TOOL_RUN_ID,
      );
      const passingRead = failedAfter.find(
        (entry) => entry.itemId === TOOL_READ_ID,
      );
      const missingBeta = failedAfter.find(
        (entry) => entry.itemId === SKILL_BETA_ID,
      );

      assert.equal(failedAlpha.outcome, "paused");
      assert.equal(failedAlpha.requiresHumanApproval, true);
      assert.equal(failedRun.outcome, "paused");
      assert.equal(failedRun.requiresHumanApproval, true);
      assert.equal(passingRead.outcome, "allowed");
      assert.equal(passingRead.requiresHumanApproval, false);
      assert.equal(missingBeta.outcome, "unverified");
      assert.equal(missingBeta.requiresHumanApproval, true);

      const failedNamed = (state) =>
        namedToolSummary(
          decideNamedTools({
            belt,
            operation,
            scope: "belt",
            scopeId: BELT_SCOPE_ID,
            setting: "never-ask",
            evidence: pickGrantByLabel(state, "belt:never-ask"),
            toolFacts: [
              {
                server: TOOL_SERVER,
                name: TOOL_RUN_NAME,
                isNewItem: false,
                scan: "failed",
              },
              {
                server: TOOL_SERVER,
                name: TOOL_READ_NAME,
                isNewItem: false,
                scan: "passed",
              },
            ],
          }),
        );
      assert.deepEqual(failedNamed(validatedState), failedNamed(rawState));
      assert.equal(failedNamed(validatedState)[0].outcome, "paused");
      assert.equal(failedNamed(validatedState)[0].requiresHumanApproval, true);

      const failedOneTime = (state) =>
        decisionSummary(
          decideApproval({
            operation,
            scope: "belt",
            scopeId: BELT_SCOPE_ID,
            setting: "one-time",
            itemId: SKILL_ALPHA_ID,
            currentVersion: COMMIT_ALPHA_V1,
            isNewItem: false,
            scan: "failed",
            evidence: pickGrantByLabel(state, "belt:one-time:alpha"),
          }),
        );
      assert.deepEqual(failedOneTime(validatedState), failedOneTime(rawState));
      assert.equal(failedOneTime(validatedState).outcome, "paused");
      assert.equal(failedOneTime(validatedState).requiresHumanApproval, true);
    }
  }
});
