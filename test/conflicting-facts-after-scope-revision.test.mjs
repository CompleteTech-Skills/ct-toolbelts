import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalEvidenceConflicts } from "../packages/core/src/approval-evidence-conflict-review.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/scope-revision";
const SKILL_PATH = "skills/synthetic-review";
const SKILL_VERSION = "a".repeat(40);
const TOOL_VERSION = `sha256:${"1".repeat(64)}`;
const SCOPE_ID = "belt:synthetic-scope-revision";
const OPERATIONS = ["download", "load", "unload"];

function evidence(setting, scopeId = SCOPE_ID) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [...OPERATIONS],
  };
}

function skillFact(setting, scopeId = SCOPE_ID, scan = "passed") {
  return {
    repo: REPO,
    path: SKILL_PATH,
    commit: SKILL_VERSION,
    isNewItem: false,
    scan,
    evidence: {
      ...evidence(setting, scopeId),
      itemId: `${REPO}/${SKILL_PATH}`,
      approvedVersion: SKILL_VERSION,
    },
  };
}

function toolFact(setting, scopeId = SCOPE_ID, scan = "passed") {
  return {
    server: "synthetic-tools",
    name: "lookup",
    fingerprint: TOOL_VERSION,
    isNewItem: false,
    scan,
    evidence: {
      ...evidence(setting, scopeId),
      itemId: "synthetic-tools/lookup",
      approvedVersion: TOOL_VERSION,
    },
  };
}

function belt() {
  return {
    items: [
      {
        kind: "skill",
        name: "synthetic-review",
        repo: REPO,
        path: SKILL_PATH,
        commit: SKILL_VERSION,
      },
      {
        kind: "tool",
        server: "synthetic-tools",
        tools: [{ name: "lookup", fingerprint: TOOL_VERSION }],
      },
    ],
  };
}

function decisionInput(operation, setting, skillFacts, toolFacts) {
  return {
    belt: belt(),
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    skillFacts,
    toolFacts,
  };
}

function grid(operation, skillFacts, toolFacts) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    columns[setting] = {
      evidence: evidence(setting),
      skillFacts: skillFacts.map((fact) => ({
        ...fact,
        evidence: {
          ...fact.evidence,
          ...evidence(setting, fact.evidence.scopeId),
        },
      })),
      toolFacts: toolFacts.map((fact) => ({
        ...fact,
        evidence: {
          ...fact.evidence,
          ...evidence(setting, fact.evidence.scopeId),
        },
      })),
    };
  }
  return compareApprovalVersionTransitions({
    belt: belt(),
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    columns,
  });
}

function assertReview(operation, setting, skillFacts, toolFacts, expected) {
  const input = decisionInput(operation, setting, skillFacts, toolFacts);
  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepEqual(review.decisions, decideMixedBelt(input));
  assert.deepEqual(
    review.unresolved.map(
      ({ itemId, cause, factPositions, disagreeingFields }) => ({
        itemId,
        cause,
        factPositions,
        disagreeingFields,
      }),
    ),
    expected,
  );
  return review;
}

test("scope conflicts, withdrawal, and survivor reversal stay tied to each member question", () => {
  for (const operationOrder of [OPERATIONS, [...OPERATIONS].reverse()]) {
    for (const reverseRecords of [false, true]) {
      for (const operation of operationOrder) {
        const setting = "one-time";
        const skillGood = skillFact(setting);
        const skillWrongScope = skillFact(setting, `${SCOPE_ID}:other`);
        const toolGood = toolFact(setting);
        const toolWrongScope = toolFact(setting, `${SCOPE_ID}:other`);
        const initialSkills = reverseRecords
          ? [skillWrongScope, skillGood]
          : [skillGood, skillWrongScope];
        const initialTools = reverseRecords
          ? [toolWrongScope, toolGood]
          : [toolGood, toolWrongScope];
        const before = grid(operation, initialSkills, initialTools);
        const originalRecords = structuredClone({
          skillFacts: initialSkills,
          toolFacts: initialTools,
        });
        const initial = assertReview(
          operation,
          setting,
          initialSkills,
          initialTools,
          [
            {
              itemId: `${REPO}/${SKILL_PATH}`,
              cause: "conflicting-facts",
              factPositions: [0, 1],
              disagreeingFields: ["evidence"],
            },
            {
              itemId: "synthetic-tools/lookup",
              cause: "conflicting-facts",
              factPositions: [0, 1],
              disagreeingFields: ["evidence"],
            },
          ],
        );
        assert.deepEqual(
          initial.decisions.map(({ outcome }) => outcome),
          ["unverified", "unverified"],
        );

        // Withdraw the out-of-scope record, leaving one exact approval fact per member.
        const survivingSkills = [skillGood];
        const survivingTools = [toolGood];
        const middle = grid(operation, survivingSkills, survivingTools);
        const resolved = assertReview(
          operation,
          setting,
          survivingSkills,
          survivingTools,
          [],
        );
        assert.deepEqual(
          resolved.decisions.map(({ outcome }) => outcome),
          ["allowed", "allowed"],
        );
        const cleared = compareApprovalRevisionQuestions({
          before,
          after: middle,
        });
        assert.equal(cleared.bySetting[setting].questionsBefore, 2);
        assert.equal(cleared.bySetting[setting].questionsAfter, 0);
        assert.deepEqual(cleared.bySetting[setting].disappeared, [
          `skill:${REPO}\0${SKILL_PATH}`,
          "tool:synthetic-tools\0lookup",
        ]);

        // Reverse the surviving skill fact's scope: only that member needs approval.
        const reversedSkills = [skillWrongScope];
        const reversedTools = [toolGood];
        const afterReverse = grid(operation, reversedSkills, reversedTools);
        const reversed = assertReview(
          operation,
          setting,
          reversedSkills,
          reversedTools,
          [],
        );
        assert.deepEqual(
          reversed.decisions.map(({ outcome }) => outcome),
          ["approval-required", "allowed"],
        );
        const reversedDiff = compareApprovalRevisionQuestions({
          before: middle,
          after: afterReverse,
        });
        const skillRow = reversedDiff.rows.find(
          ({ itemId }) => itemId === `${REPO}/${SKILL_PATH}`,
        );
        const toolRow = reversedDiff.rows.find(
          ({ itemId }) => itemId === "synthetic-tools/lookup",
        );
        assert.equal(skillRow.settings[setting].transition, "appeared");
        assert.equal(skillRow.settings[setting].cause, "evidence-changed");
        assert.equal(toolRow.settings[setting].transition, "stayed-clear");
        assert.equal(toolRow.settings[setting].questionAfter, false);
        assert.deepEqual(
          { skillFacts: initialSkills, toolFacts: initialTools },
          originalRecords,
        );
      }
    }
  }
});

test("a failed scan pauses once facts are otherwise unambiguous", () => {
  for (const operation of ["download", "load"]) {
    for (const reverseRecords of [false, true]) {
      const setting = "one-time";
      const failing = skillFact(setting, SCOPE_ID, "failed");
      const skills = [failing];
      const tools = [toolFact(setting)];
      if (reverseRecords) tools.reverse();
      const paused = assertReview(operation, setting, skills, tools, []);
      assert.equal(paused.decisions[0].outcome, "paused");
      assert.equal(paused.decisions[0].requiresHumanApproval, true);
    }
  }
});
