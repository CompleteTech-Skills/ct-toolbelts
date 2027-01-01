import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TOOL_OLD = `sha256:${"a".repeat(64)}`;
const TOOL_NEW = `sha256:${"b".repeat(64)}`;
const TOOL_SIBLING = `sha256:${"c".repeat(64)}`;
const REPO = "github.com/example-org/synthetic";
const SERVER = "shared-server";
const SCOPE_ID = "belt:staged-review";

function evidence(itemId, version) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    operations: ["download"],
    observedVersions: [{ itemId, version }],
  };
}

function skill(path, name = "Notes") {
  return {
    kind: "skill",
    name,
    repo: REPO,
    path,
    commit: COMMIT,
  };
}

function tool(name, fingerprint) {
  return { name, fingerprint };
}

function review(belt, operation, skillFacts, toolFacts) {
  return {
    belt: { items: belt },
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts,
    toolFacts,
  };
}

function skillFact(path, itemId, version = COMMIT) {
  return {
    repo: REPO,
    path,
    commit: version,
    isNewItem: false,
    scan: "passed",
    evidence: evidence(itemId, version),
  };
}

function toolFact(name, fingerprint, scan = "passed") {
  const itemId = `${SERVER}/${name}`;
  return {
    server: SERVER,
    name,
    fingerprint,
    isNewItem: false,
    scan,
    evidence: evidence(itemId, fingerprint),
  };
}

function originalBelt() {
  return [
    skill("skills/old-notes"),
    {
      kind: "tool",
      server: SERVER,
      tools: [tool("changed", TOOL_OLD), tool("sibling", TOOL_SIBLING)],
    },
  ];
}

test("reconciles download facts through a changed load review and restored membership", () => {
  const oldSkill = skillFact("skills/old-notes", `${REPO}/skills/old-notes`);
  const oldChangedTool = toolFact("changed", TOOL_OLD);
  const siblingTool = toolFact("sibling", TOOL_SIBLING);
  const initialFacts = [oldSkill];
  const initialToolFacts = [oldChangedTool, siblingTool];

  const downloaded = review(
    originalBelt(),
    "download",
    initialFacts,
    initialToolFacts,
  );
  const downloadResult = reconcileMixedBeltFacts(downloaded);
  assert.deepEqual(downloadResult.orphanFacts, []);
  assert.deepEqual(downloadResult.versionMismatches, []);
  assert.deepEqual(
    downloadResult.decisions.map(({ outcome }) => outcome),
    ["allowed", "allowed", "allowed"],
  );
  assert.deepEqual(downloadResult.decisions, decideMixedBelt(downloaded));

  const reusedNameSkill = skill("skills/new-notes", "Notes");
  const changedBelt = [
    reusedNameSkill,
    {
      kind: "tool",
      server: SERVER,
      tools: [tool("changed", TOOL_NEW), tool("sibling", TOOL_SIBLING)],
    },
  ];
  const freshSkill = skillFact("skills/new-notes", `${REPO}/skills/new-notes`);
  const freshChangedTool = toolFact("changed", TOOL_NEW, "failed");
  const changed = review(
    changedBelt,
    "load",
    [oldSkill, freshSkill],
    [oldChangedTool, siblingTool, freshChangedTool],
  );
  const changedResult = reconcileMixedBeltFacts(changed);
  assert.deepEqual(
    changedResult.orphanFacts.map(({ kind, index }) => [kind, index]),
    [["skill", 0]],
  );
  assert.deepEqual(
    changedResult.versionMismatches.map(({ kind, index }) => [kind, index]),
    [["tool", 0]],
  );
  assert.deepEqual(
    changedResult.decisions.map(({ itemId, outcome }) => [itemId, outcome]),
    [
      [`${REPO}/skills/new-notes`, "approval-required"],
      [`${SERVER}/changed`, "paused"],
      [`${SERVER}/sibling`, "approval-required"],
    ],
  );
  assert.deepEqual(changedResult.decisions, decideMixedBelt(changed));
  assert.equal(changedResult.decisions[1].requiresHumanApproval, true);

  for (const [itemId, currentVersion, scan, actual] of [
    [`${REPO}/skills/new-notes`, COMMIT, "passed", changedResult.decisions[0]],
    [`${SERVER}/sibling`, TOOL_SIBLING, "passed", changedResult.decisions[2]],
  ]) {
    const operationSpecific = decideApproval({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      itemId,
      currentVersion,
      isNewItem: false,
      scan,
      evidence: evidence(itemId, currentVersion),
    });
    assert.deepEqual(
      {
        outcome: actual.outcome,
        requiresHumanApproval: actual.requiresHumanApproval,
      },
      {
        outcome: operationSpecific.outcome,
        requiresHumanApproval: operationSpecific.requiresHumanApproval,
      },
    );
    assert.equal(operationSpecific.outcome, "approval-required");
  }

  const restored = review(
    originalBelt(),
    "load",
    initialFacts,
    initialToolFacts,
  );
  const restoredResult = reconcileMixedBeltFacts(restored);
  assert.deepEqual(restoredResult.orphanFacts, []);
  assert.deepEqual(restoredResult.versionMismatches, []);
  assert.deepEqual(
    restoredResult.decisions.map(({ outcome }) => outcome),
    ["approval-required", "approval-required", "approval-required"],
  );
  assert.deepEqual(restoredResult.decisions, decideMixedBelt(restored));
});
