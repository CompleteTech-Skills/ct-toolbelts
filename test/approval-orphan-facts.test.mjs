import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const A = "0123456789abcdef0123456789abcdef01234567";
const B = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function skill(path, commit = A) {
  return {
    kind: "skill",
    name: path,
    repo: "github.com/acme/skills",
    path,
    commit,
  };
}

function tool(server, name, fingerprint = FP_A) {
  return { kind: "tool", server, tools: [{ name, fingerprint }] };
}

function input(belt, skillFacts = [], toolFacts = []) {
  return {
    belt: { items: belt },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts,
    toolFacts,
  };
}

function passedSkill(path, commit = A) {
  return {
    repo: "github.com/acme/skills",
    path,
    commit,
    isNewItem: false,
    scan: "passed",
  };
}

function passedTool(server, name, fingerprint = FP_A) {
  return { server, name, fingerprint, isNewItem: false, scan: "passed" };
}

test("separates removed members from stale versions and preserves fact positions", () => {
  const request = input(
    [skill("kept", B), skill("elsewhere", A), tool("new-server", "run", FP_B)],
    [
      passedSkill("removed-folder", A),
      passedSkill("kept", A),
      passedSkill("kept", B),
    ],
    [
      passedTool("removed-server", "run"),
      passedTool("new-server", "run", FP_A),
      passedTool("new-server", "run", FP_B),
    ],
  );
  const result = reconcileMixedBeltFacts(request);
  assert.deepEqual(
    result.orphanFacts.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 0],
      ["tool", 0],
    ],
  );
  assert.deepEqual(
    result.versionMismatches.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 1],
      ["tool", 1],
    ],
  );
  assert.equal(result.decisions[0].outcome, "unverified");
  assert.equal(result.decisions[1].outcome, "unverified");
  assert.deepEqual(result.decisions, decideMixedBelt(request));
});

test("replacement and reintroduction keep identity and version distinct", () => {
  const request = input(
    [skill("folder", B), skill("returned", A)],
    [passedSkill("folder", A), passedSkill("returned", A)],
  );
  const result = reconcileMixedBeltFacts(request);
  assert.deepEqual(result.orphanFacts, []);
  assert.deepEqual(
    result.versionMismatches.map(({ index }) => index),
    [0],
  );
  assert.deepEqual(
    result.decisions.map(({ outcome }) => outcome),
    ["unverified", "approval-required"],
  );
});

test("duplicate and ambiguous facts remain the original unresolved decisions", () => {
  const request = input(
    [skill("same"), tool("srv", "same")],
    [passedSkill("same"), passedSkill("same")],
    [passedTool("srv", "same"), passedTool("srv", "same")],
  );
  const result = reconcileMixedBeltFacts(request);
  assert.deepEqual(result.orphanFacts, []);
  assert.deepEqual(result.versionMismatches, []);
  assert.deepEqual(
    result.decisions.map(({ outcome }) => outcome),
    ["unverified", "unverified"],
  );
});

test("failed scan evidence remains paused and cannot be rescued by orphan facts", () => {
  const request = input(
    [skill("kept"), tool("srv", "run")],
    [{ ...passedSkill("kept"), scan: "failed" }, passedSkill("gone")],
    [
      { ...passedTool("srv", "run"), scan: "failed" },
      passedTool("other", "run"),
    ],
  );
  const result = reconcileMixedBeltFacts(request);
  assert.deepEqual(
    result.decisions.map(({ outcome }) => outcome),
    ["paused", "paused"],
  );
  assert.deepEqual(
    result.orphanFacts.map(({ index }) => index),
    [1, 1],
  );
  assert.deepEqual(result.decisions, decideMixedBelt(request));
});
