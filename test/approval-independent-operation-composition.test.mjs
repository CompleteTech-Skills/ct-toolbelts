import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const scopeId = "belt:operation-composition";
const oldSkillVersion = "a".repeat(40);
const skillVersion = "b".repeat(40);
const toolVersion = `sha256:${"c".repeat(64)}`;
const skillId = "github.com/example-org/demo/skills/review";
const toolA = "server-a/inspect";
const toolB = "server-b/inspect";
const operations = ["download", "load", "unload"];

function evidence(setting, itemId, version, operationList) {
  return {
    valid: true,
    scope: setting === "never-ask" ? "provider" : "belt",
    scopeId,
    setting,
    operations: operationList,
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  };
}

function decisionFields(row) {
  return {
    outcome: row.outcome,
    reason: row.reason,
    requiresHumanApproval: row.requiresHumanApproval,
  };
}

const operationLists = [
  ["download", "load"],
  ["load", "download"],
  ["download", "load", "unload"],
  ["unload", "load", "download"],
];

test("combined operation evidence preserves each isolated decision", () => {
  const belt = {
    items: [
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/demo",
        path: "skills/review",
        commit: skillVersion,
      },
      {
        kind: "tool",
        server: "server-a",
        package: "npm:@example/server-a@1.0.0",
        tools: [{ name: "inspect", fingerprint: toolVersion }],
      },
      {
        kind: "tool",
        server: "server-b",
        package: "npm:@example/server-b@1.0.0",
        tools: [{ name: "inspect", fingerprint: toolVersion }],
      },
    ],
  };

  for (const operationList of operationLists) {
    for (const operation of operations) {
      if (!operationList.includes(operation)) continue;
      const scan = operation === "unload" ? undefined : "passed";

      const skillEvidence = evidence(
        "one-time-plus-updates",
        skillId,
        oldSkillVersion,
        operationList,
      );
      const skillInput = {
        belt,
        operation,
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        skillFacts: [
          {
            repo: "github.com/example-org/demo",
            path: "skills/review",
            commit: skillVersion,
            isNewItem: false,
            ...(scan === undefined ? {} : { scan }),
            evidence: skillEvidence,
          },
        ],
        toolFacts: [],
      };
      const combinedSkill = decideMixedBelt(skillInput)[0];
      const isolatedSkill = decideMixedBelt({
        ...skillInput,
        skillFacts: [
          {
            ...skillInput.skillFacts[0],
            evidence: evidence(
              "one-time-plus-updates",
              skillId,
              oldSkillVersion,
              [operation],
            ),
          },
        ],
      })[0];
      assert.deepEqual(
        decisionFields(combinedSkill),
        decisionFields(isolatedSkill),
      );

      const providerEvidence = evidence(
        "never-ask",
        "provider-member/observed",
        skillVersion,
        operationList,
      );
      const providerFacts = {
        operation,
        scope: "provider",
        scopeId,
        setting: "never-ask",
        itemId: "provider-member/observed",
        currentVersion: skillVersion,
        isNewItem: true,
        ...(scan === undefined ? {} : { scan }),
        evidence: providerEvidence,
      };
      const combinedProvider = decideApproval(providerFacts);
      const isolatedProvider = decideApproval({
        ...providerFacts,
        evidence: evidence(
          "never-ask",
          "provider-member/observed",
          skillVersion,
          [operation],
        ),
      });
      assert.deepEqual(
        decisionFields(combinedProvider),
        decisionFields(isolatedProvider),
      );

      const toolsInput = {
        belt,
        operation,
        scope: "provider",
        scopeId,
        setting: "never-ask",
        toolFacts: [
          {
            server: "server-a",
            name: "inspect",
            isNewItem: true,
            ...(scan === undefined ? {} : { scan }),
            evidence: evidence("never-ask", toolA, toolVersion, operationList),
          },
          {
            server: "server-b",
            name: "inspect",
            isNewItem: true,
            ...(scan === undefined ? {} : { scan }),
            evidence: evidence("never-ask", toolB, toolVersion, operationList),
          },
        ],
      };
      const combinedTools = decideNamedTools(toolsInput);
      const isolatedTools = decideNamedTools({
        ...toolsInput,
        toolFacts: toolsInput.toolFacts.map((fact, index) => ({
          ...fact,
          evidence: evidence(
            "never-ask",
            index === 0 ? toolA : toolB,
            toolVersion,
            [operation],
          ),
        })),
      });
      assert.deepEqual(
        combinedTools.map(decisionFields),
        isolatedTools.map(decisionFields),
      );
      assert.deepEqual(
        combinedTools.map((row) => row.itemId),
        [toolA, toolB],
      );
      assert.deepEqual(
        combinedTools.map((row) => row.fingerprint),
        [toolVersion, toolVersion],
      );
    }
  }
});

test("missing operation evidence and failed item scans retain their controls", () => {
  const missingOperation = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "one-time-plus-updates",
    itemId: skillId,
    currentVersion: skillVersion,
    isNewItem: false,
    scan: "passed",
    evidence: evidence("one-time-plus-updates", skillId, oldSkillVersion, [
      "download",
    ]),
  });
  assert.deepEqual(decisionFields(missingOperation), {
    outcome: "approval-required",
    reason: "No valid approval evidence matches this operation and scope.",
    requiresHumanApproval: true,
  });

  const failed = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "one-time-plus-updates",
    itemId: skillId,
    currentVersion: skillVersion,
    isNewItem: false,
    scan: "failed",
    evidence: evidence(
      "one-time-plus-updates",
      skillId,
      oldSkillVersion,
      operations,
    ),
  });
  assert.deepEqual(decisionFields(failed), {
    outcome: "paused",
    reason: "The security scan failed; the item is paused.",
    requiresHumanApproval: true,
  });
});
