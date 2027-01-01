import assert from "node:assert/strict";
import test from "node:test";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { reviewApprovalEvidenceConflicts } from "../packages/core/src/approval-evidence-conflict-review.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/reclassification";
const OLD_COMMIT = "a".repeat(40);
const NEW_COMMIT = "b".repeat(40);
const OTHER_COMMIT = "c".repeat(40);
const OLD_FINGERPRINT = `sha256:${"1".repeat(64)}`;
const NEW_FINGERPRINT = `sha256:${"2".repeat(64)}`;
const OTHER_FINGERPRINT = `sha256:${"3".repeat(64)}`;
const SCOPE_ID = "belt:fact-reclassification";

function skill(path, commit, name = "Notes") {
  return { kind: "skill", name, repo: REPO, path, commit };
}

function tool(server, fingerprint, name = "lookup") {
  return { kind: "tool", server, tools: [{ name, fingerprint }] };
}

function skillFact(path, commit, scan = "passed", isNewItem = false) {
  return { repo: REPO, path, commit, isNewItem, scan };
}

function toolFact(server, fingerprint, scan = "passed", isNewItem = false) {
  return { server, name: "lookup", fingerprint, isNewItem, scan };
}

function input(items, skillFacts, toolFacts) {
  return {
    belt: { items },
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts,
    toolFacts,
  };
}

function assertHelpers(
  current,
  expectedOrphans,
  expectedMismatches,
  expectedReview,
) {
  const reconciled = reconcileMixedBeltFacts(current);
  const reviewed = reviewApprovalEvidenceConflicts(current);
  const direct = decideMixedBelt(current);

  assert.deepStrictEqual(reconciled.decisions, direct);
  assert.deepStrictEqual(reviewed.decisions, direct);
  assert.deepStrictEqual(
    reconciled.orphanFacts.map(({ kind, index }) => [kind, index]),
    expectedOrphans,
  );
  assert.deepStrictEqual(
    reconciled.versionMismatches.map(({ kind, index }) => [kind, index]),
    expectedMismatches,
  );
  assert.deepStrictEqual(
    reviewed.unresolved.map(({ itemId, cause, factPositions }) => [
      itemId,
      cause,
      factPositions,
    ]),
    expectedReview,
  );
  return { reconciled, reviewed };
}

test("fact positions follow orphan, version mismatch, and exact membership across three belt revisions", () => {
  const skillA = "skills/first-notes";
  const skillB = "skills/second-notes";
  // Preserve source labels as facts are reordered; reported positions are indexes in each current array.
  const facts = {
    skillAOld: skillFact(skillA, OLD_COMMIT),
    skillANew: skillFact(skillA, NEW_COMMIT),
    skillAConflict: skillFact(skillA, NEW_COMMIT, "passed", true),
    skillB: skillFact(skillB, OTHER_COMMIT),
    toolOld: toolFact("alpha", OLD_FINGERPRINT),
    toolMoved: toolFact("beta", NEW_FINGERPRINT),
    toolConflict: toolFact("beta", NEW_FINGERPRINT, "passed", true),
    pausedTool: toolFact("control", OTHER_FINGERPRINT, "failed"),
  };

  const revisionOne = input(
    [
      skill(skillA, OLD_COMMIT),
      skill(skillB, OTHER_COMMIT),
      tool("alpha", OLD_FINGERPRINT),
      tool("control", OTHER_FINGERPRINT),
    ],
    [facts.skillAOld, facts.skillANew, facts.skillB],
    [facts.toolOld, facts.toolMoved, facts.pausedTool],
  );
  const first = assertHelpers(
    revisionOne,
    [["tool", 1]],
    [["skill", 1]],
    [[`${REPO}/${skillA}`, "conflicting-facts", [0, 1]]],
  );
  assert.equal(first.reconciled.decisions[3].outcome, "paused");

  // Move lookup to its namesake server and repin only the first Notes skill.
  const revisionTwo = input(
    [
      skill(skillA, NEW_COMMIT),
      skill(skillB, OTHER_COMMIT),
      tool("beta", NEW_FINGERPRINT),
      tool("control", OTHER_FINGERPRINT),
    ],
    [facts.skillB, facts.skillAOld, facts.skillAConflict, facts.skillANew],
    [facts.pausedTool, facts.toolOld, facts.toolConflict, facts.toolMoved],
  );
  const second = assertHelpers(
    revisionTwo,
    [["tool", 1]],
    [["skill", 1]],
    [
      [`${REPO}/${skillA}`, "conflicting-facts", [1, 2, 3]],
      ["beta/lookup", "conflicting-facts", [2, 3]],
    ],
  );
  assert.equal(second.reconciled.decisions[3].outcome, "paused");

  // Restore only the old tool membership. The repinned skill and beta namesake stay as-is.
  const revisionThree = input(
    [
      skill(skillA, NEW_COMMIT),
      skill(skillB, OTHER_COMMIT),
      tool("alpha", OLD_FINGERPRINT),
      tool("control", OTHER_FINGERPRINT),
    ],
    [facts.skillANew, facts.skillB, facts.skillAOld, facts.skillAConflict],
    [facts.toolMoved, facts.toolOld, facts.pausedTool, facts.toolConflict],
  );
  const third = assertHelpers(
    revisionThree,
    [
      ["tool", 0],
      ["tool", 3],
    ],
    [["skill", 2]],
    [[`${REPO}/${skillA}`, "conflicting-facts", [0, 2, 3]]],
  );
  assert.equal(third.reconciled.decisions[2].outcome, "approval-required");
  assert.equal(third.reconciled.decisions[3].outcome, "paused");
});
