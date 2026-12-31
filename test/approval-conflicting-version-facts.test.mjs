import assert from "node:assert/strict";
import test from "node:test";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SCOPE_ID = "belt:conflicting-version-facts";
const REPO = "github.com/example-org/mixed-skills";
const SKILL_A = `${REPO}/skills/alpha`;
const SKILL_B = `${REPO}/skills/beta`;
const SERVER_A = "alpha-server";
const SERVER_B = "beta-server";
const TOOL_NAME = "run_task";
const TOOL_A = `${SERVER_A}/${TOOL_NAME}`;
const TOOL_B = `${SERVER_B}/${TOOL_NAME}`;
const COMMIT_CURRENT = "a".repeat(40);
const COMMIT_OLD = "b".repeat(40);
const FP_CURRENT = `sha256:${"1".repeat(64)}`;
const FP_OLD = `sha256:${"2".repeat(64)}`;
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["download", "load"];

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeEvidence(setting, itemId, version) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [...OPERATIONS],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  });
}

function makeInput({ operation, setting, skillFacts, toolFacts }) {
  const belt = freeze({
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
        server: SERVER_A,
        package: "npm:@example/alpha-server@1.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_CURRENT }],
      },
      {
        kind: "tool",
        server: SERVER_B,
        package: "npm:@example/beta-server@1.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_CURRENT }],
      },
    ],
  });
  return freeze({
    belt,
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    skillFacts,
    toolFacts,
  });
}

function factsFor(
  setting,
  { failedCurrent = false, omitCurrent = false } = {},
) {
  const skillFacts = [
    {
      repo: REPO,
      path: "skills/alpha",
      commit: COMMIT_OLD,
      isNewItem: false,
      scan: "passed",
    },
    ...(!omitCurrent
      ? [
          {
            repo: REPO,
            path: "skills/alpha",
            commit: COMMIT_CURRENT,
            isNewItem: false,
            scan: failedCurrent ? "failed" : "passed",
            evidence: makeEvidence(setting, SKILL_A, COMMIT_CURRENT),
          },
        ]
      : []),
    {
      repo: REPO,
      path: "skills/beta",
      commit: COMMIT_CURRENT,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence(setting, SKILL_B, COMMIT_CURRENT),
    },
  ];
  const toolFacts = [
    {
      server: SERVER_A,
      name: TOOL_NAME,
      fingerprint: FP_OLD,
      isNewItem: false,
      scan: "passed",
    },
    ...(!omitCurrent
      ? [
          {
            server: SERVER_A,
            name: TOOL_NAME,
            fingerprint: FP_CURRENT,
            isNewItem: false,
            scan: failedCurrent ? "failed" : "passed",
            evidence: makeEvidence(setting, TOOL_A, FP_CURRENT),
          },
        ]
      : []),
    {
      server: SERVER_B,
      name: TOOL_NAME,
      fingerprint: FP_CURRENT,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence(setting, TOOL_B, FP_CURRENT),
    },
  ];
  return { skillFacts, toolFacts };
}

function byId(decisions) {
  return new Map(decisions.map((decision) => [decision.itemId, decision]));
}

test("conflicting skill commits and same-named tools on distinct servers stay isolated", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(
      `${setting}: order-independent conflicts and missing current facts`,
      () => {
        const { skillFacts, toolFacts } = factsFor(setting);
        for (const operation of OPERATIONS) {
          const forward = byId(
            decideMixedBelt(
              makeInput({ operation, setting, skillFacts, toolFacts }),
            ),
          );
          const reverse = byId(
            decideMixedBelt(
              makeInput({
                operation,
                setting,
                skillFacts: [...skillFacts].reverse(),
                toolFacts: [...toolFacts].reverse(),
              }),
            ),
          );
          for (const id of [SKILL_A, TOOL_A]) {
            assert.equal(forward.get(id).outcome, "unverified");
            assert.equal(forward.get(id).requiresHumanApproval, true);
            assert.equal(reverse.get(id).outcome, "unverified");
          }
          for (const id of [SKILL_B, TOOL_B]) {
            assert.equal(forward.get(id).outcome, "allowed");
            assert.equal(reverse.get(id).outcome, "allowed");
          }

          const missing = factsFor(setting, { omitCurrent: true });
          const missingDecisions = byId(
            decideMixedBelt(makeInput({ operation, setting, ...missing })),
          );
          for (const id of [SKILL_A, TOOL_A]) {
            assert.equal(missingDecisions.get(id).outcome, "unverified");
          }
          for (const id of [SKILL_B, TOOL_B]) {
            assert.equal(missingDecisions.get(id).outcome, "allowed");
          }
        }
      },
    );

    await t.test(
      `${setting}: failed requested versions pause download and load`,
      () => {
        const { skillFacts, toolFacts } = factsFor(setting, {
          failedCurrent: true,
        });
        for (const operation of OPERATIONS) {
          const decisions = byId(
            decideMixedBelt(
              makeInput({ operation, setting, skillFacts, toolFacts }),
            ),
          );
          for (const id of [SKILL_A, TOOL_A]) {
            assert.equal(decisions.get(id).outcome, "paused");
            assert.equal(decisions.get(id).requiresHumanApproval, true);
          }
          for (const id of [SKILL_B, TOOL_B]) {
            assert.equal(decisions.get(id).outcome, "allowed");
          }
        }
      },
    );
  }
});
