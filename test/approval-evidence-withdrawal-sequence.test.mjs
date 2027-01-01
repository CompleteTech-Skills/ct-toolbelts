import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:evidence-withdrawal";
const REPO = "github.com/example-org/withdrawal-belt";
const SKILL_TARGET = `${REPO}/skills/alpha`;
const SKILL_SIBLING = `${REPO}/skills/beta`;
const SERVER_TARGET = "alpha-server";
const SERVER_SIBLING = "beta-server";
const TOOL_NAME = "run_task";
const TOOL_TARGET = `${SERVER_TARGET}/${TOOL_NAME}`;
const TOOL_SIBLING = `${SERVER_SIBLING}/${TOOL_NAME}`;
const COMMIT_OLD = "a".repeat(40);
const COMMIT_CURRENT = "b".repeat(40);
const FP_OLD = `sha256:${"1".repeat(64)}`;
const FP_CURRENT = `sha256:${"2".repeat(64)}`;

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const BELT_STEPS = [
  { name: "search", operation: "search" },
  { name: "download", operation: "download" },
  { name: "load", operation: "load" },
  { name: "first-named-tool-use", operation: "load" },
  { name: "unload", operation: "unload" },
];

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeBelt() {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: REPO,
        path: "skills/alpha",
        commit: COMMIT_CURRENT,
      },
      {
        kind: "skill",
        name: "beta",
        repo: REPO,
        path: "skills/beta",
        commit: COMMIT_CURRENT,
      },
      {
        kind: "tool",
        server: SERVER_TARGET,
        package: "npm:@example-org/alpha-server@2.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_CURRENT }],
      },
      {
        kind: "tool",
        server: SERVER_SIBLING,
        package: "npm:@example-org/beta-server@2.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_CURRENT }],
      },
    ],
  });
}

function operationsFor(setting) {
  return setting === "never-ask"
    ? ["search", "load", "unload"]
    : ["search", "download", "load", "unload"];
}

function makeEvidence(setting, itemId, version, operations = undefined) {
  const ops = operations ?? operationsFor(setting);
  return deepFreeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [...ops],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  });
}

function makeSkillFacts(setting, targetPhase, overrides = {}) {
  const targetVersion = targetPhase === "old" ? COMMIT_OLD : COMMIT_CURRENT;
  const targetEvidence =
    targetPhase === "withdrawn"
      ? undefined
      : makeEvidence(setting, SKILL_TARGET, targetVersion);
  const siblingEvidence = makeEvidence(setting, SKILL_SIBLING, COMMIT_CURRENT);

  const facts = [];
  if (targetPhase !== "omitted") {
    facts.push({
      repo: REPO,
      path: "skills/alpha",
      commit: COMMIT_CURRENT,
      isNewItem: false,
      scan: overrides.targetScan ?? "passed",
      ...(overrides.targetIsNewItem !== undefined
        ? { isNewItem: overrides.targetIsNewItem }
        : {}),
      ...(overrides.targetCommit !== undefined
        ? { commit: overrides.targetCommit }
        : {}),
      evidence: targetEvidence,
    });
  }
  facts.push({
    repo: REPO,
    path: "skills/beta",
    commit: COMMIT_CURRENT,
    isNewItem: false,
    scan: "passed",
    evidence: siblingEvidence,
  });
  return deepFreeze(facts);
}

function makeToolFacts(setting, targetPhase, overrides = {}) {
  const targetVersion = targetPhase === "old" ? FP_OLD : FP_CURRENT;
  const targetEvidence =
    targetPhase === "withdrawn"
      ? undefined
      : makeEvidence(setting, TOOL_TARGET, targetVersion);
  const siblingEvidence = makeEvidence(setting, TOOL_SIBLING, FP_CURRENT);

  const facts = [];
  if (targetPhase !== "omitted") {
    facts.push({
      server: SERVER_TARGET,
      name: TOOL_NAME,
      fingerprint: FP_CURRENT,
      isNewItem: false,
      scan: overrides.targetScan ?? "passed",
      ...(overrides.targetIsNewItem !== undefined
        ? { isNewItem: overrides.targetIsNewItem }
        : {}),
      evidence: targetEvidence,
    });
  }
  facts.push({
    server: SERVER_SIBLING,
    name: TOOL_NAME,
    fingerprint: FP_CURRENT,
    isNewItem: false,
    scan: "passed",
    evidence: siblingEvidence,
  });
  return deepFreeze(facts);
}

function makeApprovalFacts(
  setting,
  operation,
  itemId,
  currentVersion,
  phase,
  overrides = {},
) {
  const evidenceVersion =
    phase === "old"
      ? itemId === SKILL_TARGET
        ? COMMIT_OLD
        : FP_OLD
      : currentVersion;
  const evidence =
    phase === "withdrawn"
      ? undefined
      : makeEvidence(setting, itemId, evidenceVersion);

  const base = {
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    ...(evidence === undefined ? {} : { evidence }),
  };

  if (operation === "search") {
    return deepFreeze({
      ...base,
      itemId,
      currentVersion,
      ...overrides,
    });
  }

  return deepFreeze({
    ...base,
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function coreDecision(decision) {
  return {
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  };
}

function assertSnapshotUnchanged(label, fn, input) {
  const before = JSON.stringify(input);
  const result = fn(input);
  const after = JSON.stringify(input);
  assert.equal(after, before, `${label}: input must remain unchanged`);
  assert.equal(Object.isFrozen(result), true, `${label}: result is frozen`);
  return result;
}

function byId(decisions) {
  return new Map(decisions.map((decision) => [decision.itemId, decision]));
}

function expectedOutcome(setting, operation, phase, scan = "passed") {
  const versioned = operation === "download" || operation === "load";
  if (versioned && scan === "failed") {
    return { outcome: "paused", requiresHumanApproval: true };
  }
  const beforeScan = operation === "download" && scan === "missing";
  if (versioned && !beforeScan && scan !== "passed" && scan !== "disabled") {
    return { outcome: "unverified", requiresHumanApproval: true };
  }
  if (phase === "withdrawn") {
    return { outcome: "approval-required", requiresHumanApproval: true };
  }
  if (!versioned) {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (scan === "disabled") {
    if (setting !== "never-ask" && phase === "current") {
      return { outcome: "allowed", requiresHumanApproval: false };
    }
    return { outcome: "approval-required", requiresHumanApproval: true };
  }
  if (phase === "current") {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (phase === "old") {
    return setting === "one-time"
      ? { outcome: "approval-required", requiresHumanApproval: true }
      : { outcome: "soft-warning", requiresHumanApproval: false };
  }
  throw new Error(`Unexpected phase: ${phase}`);
}

function assertExpected(actual, expected, label) {
  assert.equal(actual.outcome, expected.outcome, `${label}: outcome`);
  assert.equal(
    actual.requiresHumanApproval,
    expected.requiresHumanApproval,
    `${label}: requiresHumanApproval`,
  );
}

test("withdrawing evidence between belt steps never carries forward prior approval", async (t) => {
  const sequence = ["current", "withdrawn", "old", "current"];

  for (const setting of SETTINGS) {
    await t.test(`${setting}: full multi-step sequence`, () => {
      for (const phase of sequence) {
        for (const step of BELT_STEPS) {
          const expectedTarget = expectedOutcome(
            setting,
            step.operation,
            phase,
          );
          const expectedSibling = {
            outcome: "allowed",
            requiresHumanApproval: false,
          };

          const searchBeltEvidence =
            step.operation === "search" && phase !== "withdrawn"
              ? makeEvidence(
                  setting,
                  SKILL_TARGET,
                  phase === "old" ? COMMIT_OLD : COMMIT_CURRENT,
                )
              : undefined;
          const beltInput = deepFreeze({
            belt: makeBelt(),
            operation: step.operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            ...(searchBeltEvidence === undefined
              ? {}
              : { evidence: searchBeltEvidence }),
            skillFacts: makeSkillFacts(setting, phase),
            toolFacts: makeToolFacts(setting, phase),
          });
          const beltDecisions = byId(
            assertSnapshotUnchanged(
              `${setting}/${phase}/${step.name}/mixed-belt`,
              decideMixedBelt,
              beltInput,
            ),
          );

          assertExpected(
            beltDecisions.get(SKILL_TARGET),
            expectedTarget,
            `${setting}/${phase}/${step.name}/mixed-skill-target`,
          );
          assertExpected(
            beltDecisions.get(TOOL_TARGET),
            expectedTarget,
            `${setting}/${phase}/${step.name}/mixed-tool-target`,
          );
          const expectedMixedSibling =
            step.operation === "search" && phase === "withdrawn"
              ? { outcome: "approval-required", requiresHumanApproval: true }
              : expectedSibling;
          assertExpected(
            beltDecisions.get(SKILL_SIBLING),
            expectedMixedSibling,
            `${setting}/${phase}/${step.name}/mixed-skill-sibling`,
          );
          assertExpected(
            beltDecisions.get(TOOL_SIBLING),
            expectedSibling,
            `${setting}/${phase}/${step.name}/mixed-tool-sibling`,
          );

          if (step.name === "first-named-tool-use") {
            const namedInput = deepFreeze({
              belt: makeBelt(),
              operation: step.operation,
              scope: SCOPE,
              scopeId: SCOPE_ID,
              setting,
              toolFacts: makeToolFacts(setting, phase).map((fact) => ({
                server: fact.server,
                name: fact.name,
                isNewItem: fact.isNewItem,
                scan: fact.scan,
                evidence: fact.evidence,
              })),
            });
            const namedDecisions = byId(
              assertSnapshotUnchanged(
                `${setting}/${phase}/${step.name}/named-tools`,
                decideNamedTools,
                namedInput,
              ),
            );
            assertExpected(
              namedDecisions.get(TOOL_TARGET),
              expectedTarget,
              `${setting}/${phase}/${step.name}/named-tool-target`,
            );
            assertExpected(
              namedDecisions.get(TOOL_SIBLING),
              expectedSibling,
              `${setting}/${phase}/${step.name}/named-tool-sibling`,
            );
          }

          // Compare directly with isolated fresh decideApproval evaluations.
          const freshTargetSkill = makeApprovalFacts(
            setting,
            step.operation,
            SKILL_TARGET,
            COMMIT_CURRENT,
            phase,
          );
          const freshTargetTool = makeApprovalFacts(
            setting,
            step.operation,
            TOOL_TARGET,
            FP_CURRENT,
            phase,
          );
          const freshSiblingSkill = makeApprovalFacts(
            setting,
            step.operation,
            SKILL_SIBLING,
            COMMIT_CURRENT,
            step.operation === "search" && phase === "withdrawn"
              ? "withdrawn"
              : "current",
          );

          const singleSkill = assertSnapshotUnchanged(
            `${setting}/${phase}/${step.name}/fresh-skill`,
            decideApproval,
            freshTargetSkill,
          );
          const singleTool = assertSnapshotUnchanged(
            `${setting}/${phase}/${step.name}/fresh-tool`,
            decideApproval,
            freshTargetTool,
          );
          const singleSibling = assertSnapshotUnchanged(
            `${setting}/${phase}/${step.name}/fresh-sibling`,
            decideApproval,
            freshSiblingSkill,
          );

          assert.deepEqual(
            coreDecision(beltDecisions.get(SKILL_TARGET)),
            coreDecision(singleSkill),
            `${setting}/${phase}/${step.name}: mixed skill matches fresh evaluation`,
          );
          assert.deepEqual(
            coreDecision(beltDecisions.get(TOOL_TARGET)),
            coreDecision(singleTool),
            `${setting}/${phase}/${step.name}: mixed tool matches fresh evaluation`,
          );
          assert.deepEqual(
            coreDecision(beltDecisions.get(SKILL_SIBLING)),
            coreDecision(singleSibling),
            `${setting}/${phase}/${step.name}: sibling matches fresh evaluation`,
          );
        }
      }
    });

    await t.test(
      `${setting}: single request walks step-by-step across withdrawal`,
      () => {
        // Simulate one belt request changing evidence between consecutive steps.
        const timeline = [
          { step: "search", operation: "search", phase: "current" },
          { step: "download", operation: "download", phase: "withdrawn" },
          { step: "load", operation: "load", phase: "old" },
          {
            step: "first-named-tool-use",
            operation: "load",
            phase: "withdrawn",
          },
          { step: "unload", operation: "unload", phase: "withdrawn" },
          { step: "load-restored", operation: "load", phase: "current" },
        ];

        for (const entry of timeline) {
          const expectedTarget = expectedOutcome(
            setting,
            entry.operation,
            entry.phase,
          );
          const searchBeltEvidence =
            entry.operation === "search" && entry.phase !== "withdrawn"
              ? makeEvidence(
                  setting,
                  SKILL_TARGET,
                  entry.phase === "old" ? COMMIT_OLD : COMMIT_CURRENT,
                )
              : undefined;
          const mixed = byId(
            decideMixedBelt(
              deepFreeze({
                belt: makeBelt(),
                operation: entry.operation,
                scope: SCOPE,
                scopeId: SCOPE_ID,
                setting,
                ...(searchBeltEvidence === undefined
                  ? {}
                  : { evidence: searchBeltEvidence }),
                skillFacts: makeSkillFacts(setting, entry.phase),
                toolFacts: makeToolFacts(setting, entry.phase),
              }),
            ),
          );
          const isolated = decideApproval(
            makeApprovalFacts(
              setting,
              entry.operation,
              SKILL_TARGET,
              COMMIT_CURRENT,
              entry.phase,
            ),
          );
          assertExpected(
            mixed.get(SKILL_TARGET),
            expectedTarget,
            `${setting}/timeline/${entry.step}/skill`,
          );
          assertExpected(
            mixed.get(TOOL_TARGET),
            expectedTarget,
            `${setting}/timeline/${entry.step}/tool`,
          );
          assertExpected(
            mixed.get(SKILL_SIBLING),
            { outcome: "allowed", requiresHumanApproval: false },
            `${setting}/timeline/${entry.step}/sibling-skill`,
          );
          assertExpected(
            mixed.get(TOOL_SIBLING),
            { outcome: "allowed", requiresHumanApproval: false },
            `${setting}/timeline/${entry.step}/sibling-tool`,
          );
          assert.deepEqual(
            coreDecision(mixed.get(SKILL_TARGET)),
            coreDecision(isolated),
            `${setting}/timeline/${entry.step}: matches isolated fresh evaluation`,
          );
        }
      },
    );
  }
});

test("paused and unverifiable facts override restored or current evidence under every setting", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(
      `${setting}: failed, missing, ambiguous, invalid, disabled, and omitted facts`,
      () => {
        // Failed scan always pauses download, load, and named tool use even with current evidence.
        for (const operation of ["download", "load"]) {
          const mixedFailed = byId(
            assertSnapshotUnchanged(
              `${setting}/${operation}/failed-mixed`,
              decideMixedBelt,
              deepFreeze({
                belt: makeBelt(),
                operation,
                scope: SCOPE,
                scopeId: SCOPE_ID,
                setting,
                skillFacts: makeSkillFacts(setting, "current", {
                  targetScan: "failed",
                }),
                toolFacts: makeToolFacts(setting, "current", {
                  targetScan: "failed",
                }),
              }),
            ),
          );
          const freshFailed = decideApproval(
            makeApprovalFacts(
              setting,
              operation,
              SKILL_TARGET,
              COMMIT_CURRENT,
              "current",
              { scan: "failed" },
            ),
          );
          for (const target of [SKILL_TARGET, TOOL_TARGET]) {
            assertExpected(
              mixedFailed.get(target),
              { outcome: "paused", requiresHumanApproval: true },
              `${setting}/${operation}/failed/${target}`,
            );
          }
          for (const sibling of [SKILL_SIBLING, TOOL_SIBLING]) {
            assertExpected(
              mixedFailed.get(sibling),
              { outcome: "allowed", requiresHumanApproval: false },
              `${setting}/${operation}/failed/${sibling}`,
            );
          }
          assert.deepEqual(
            coreDecision(mixedFailed.get(SKILL_TARGET)),
            coreDecision(freshFailed),
          );
        }

        // Download with missing scan is allowed before retrieval when evidence matches; load is unverified.
        const downloadMissing = decideApproval(
          makeApprovalFacts(
            setting,
            "download",
            SKILL_TARGET,
            COMMIT_CURRENT,
            "current",
            { scan: "missing" },
          ),
        );
        assertExpected(
          downloadMissing,
          { outcome: "allowed", requiresHumanApproval: false },
          `${setting}/download/missing-with-current-evidence`,
        );
        for (const scan of ["missing", "ambiguous", "invalid"]) {
          const loadUnverified = decideApproval(
            makeApprovalFacts(
              setting,
              "load",
              SKILL_TARGET,
              COMMIT_CURRENT,
              "current",
              { scan },
            ),
          );
          assertExpected(
            loadUnverified,
            { outcome: "unverified", requiresHumanApproval: true },
            `${setting}/load/${scan}`,
          );
        }

        // Disabled scan requires explicit item+version approval; never-ask observedVersions is insufficient.
        for (const operation of ["download", "load"]) {
          const disabledDecision = decideApproval(
            makeApprovalFacts(
              setting,
              operation,
              SKILL_TARGET,
              COMMIT_CURRENT,
              "current",
              { scan: "disabled" },
            ),
          );
          assertExpected(
            disabledDecision,
            expectedOutcome(setting, operation, "current", "disabled"),
            `${setting}/${operation}/disabled`,
          );
        }

        // Blank current version is unverified even with valid current evidence.
        const blankVersion = decideApproval(
          makeApprovalFacts(setting, "load", SKILL_TARGET, "", "current", {
            evidence: makeEvidence(setting, SKILL_TARGET, COMMIT_CURRENT),
          }),
        );
        assertExpected(
          blankVersion,
          { outcome: "unverified", requiresHumanApproval: true },
          `${setting}/load/blank-version`,
        );

        // Completely omitted target facts in mixed/named-tool calls are unverified while siblings stay allowed.
        for (const operation of ["download", "load", "unload"]) {
          const mixedOmitted = byId(
            assertSnapshotUnchanged(
              `${setting}/${operation}/omitted`,
              decideMixedBelt,
              deepFreeze({
                belt: makeBelt(),
                operation,
                scope: SCOPE,
                scopeId: SCOPE_ID,
                setting,
                skillFacts: makeSkillFacts(setting, "omitted"),
                toolFacts: makeToolFacts(setting, "omitted"),
              }),
            ),
          );
          for (const target of [SKILL_TARGET, TOOL_TARGET]) {
            assertExpected(
              mixedOmitted.get(target),
              { outcome: "unverified", requiresHumanApproval: true },
              `${setting}/${operation}/omitted/${target}`,
            );
          }
          for (const sibling of [SKILL_SIBLING, TOOL_SIBLING]) {
            assertExpected(
              mixedOmitted.get(sibling),
              { outcome: "allowed", requiresHumanApproval: false },
              `${setting}/${operation}/omitted/${sibling}`,
            );
          }
        }
      },
    );
  }
});
