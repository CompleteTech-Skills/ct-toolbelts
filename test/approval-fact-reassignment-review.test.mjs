import test from "node:test";
import assert from "node:assert/strict";
import { reviewApprovalFactReassignment } from "../packages/core/src/approval-fact-reassignment-review.ts";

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

function skillFact(path, commit = A, scan = "passed") {
  return {
    repo: "github.com/acme/skills",
    path,
    commit,
    isNewItem: false,
    scan,
  };
}

function toolFact(server, name, fingerprint = FP_A, scan = "passed") {
  return { server, name, fingerprint, isNewItem: false, scan };
}

function review(previousBelt, currentBelt, skillFacts, toolFacts = []) {
  return reviewApprovalFactReassignment({
    previousBelt: { items: previousBelt },
    currentBelt: { items: currentBelt },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts,
    toolFacts,
  });
}

test("tracks a tool moving servers and skill paths swapping commits", () => {
  const result = review(
    [skill("left", A), skill("right", B), tool("old-server", "run")],
    [skill("left", B), skill("right", A), tool("new-server", "run")],
    [skillFact("left", A), skillFact("right", B)],
    [toolFact("old-server", "run")],
  );

  assert.deepEqual(
    result.facts.map(({ kind, index, previous, current, change }) => [
      kind,
      index,
      previous.classification,
      current.classification,
      change,
    ]),
    [
      ["skill", 0, "corresponding", "version-mismatch", "version-changed"],
      ["skill", 1, "corresponding", "version-mismatch", "version-changed"],
      ["tool", 0, "corresponding", "orphan", "member-left"],
    ],
  );
  assert.deepEqual(
    result.current.decisions.map(({ kind, outcome }) => [kind, outcome]),
    [
      ["skill", "unverified"],
      ["skill", "unverified"],
      ["tool", "unverified"],
    ],
  );
});

test("marks a formerly unmatched fact as corresponding when its item returns", () => {
  const result = review(
    [skill("steady")],
    [skill("steady"), skill("returning")],
    [skillFact("steady"), skillFact("returning")],
  );

  assert.deepEqual(
    result.facts.map(({ index, previous, current, change }) => [
      index,
      previous.classification,
      current.classification,
      change,
    ]),
    [
      [0, "corresponding", "corresponding", "unchanged"],
      [1, "orphan", "corresponding", "member-returned"],
    ],
  );
  assert.equal(result.previous.decisions[0].outcome, "approval-required");
  assert.deepEqual(
    result.current.decisions.map(({ outcome }) => outcome),
    ["approval-required", "approval-required"],
  );
});

test("keeps duplicate evidence unresolved and failed scans paused in both revisions", () => {
  const result = review(
    [skill("dup"), skill("blocked")],
    [skill("dup"), skill("blocked")],
    [skillFact("dup"), skillFact("dup"), skillFact("blocked", A, "failed")],
  );

  assert.deepEqual(
    result.previous.decisions.map(({ outcome }) => outcome),
    ["unverified", "paused"],
  );
  assert.deepEqual(
    result.current.decisions.map(({ outcome }) => outcome),
    ["unverified", "paused"],
  );
  assert.deepEqual(
    result.facts.map(({ kind, index, previous, current }) => [
      kind,
      index,
      previous.classification,
      current.classification,
    ]),
    [
      ["skill", 0, "corresponding", "corresponding"],
      ["skill", 1, "corresponding", "corresponding"],
      ["skill", 2, "corresponding", "corresponding"],
    ],
  );
});

test("member reordering does not change fact classifications", () => {
  const facts = [skillFact("one"), skillFact("two")];
  const first = review(
    [skill("one"), skill("two")],
    [skill("one"), skill("two")],
    facts,
  );
  const reordered = review(
    [skill("one"), skill("two")],
    [skill("two"), skill("one")],
    facts,
  );

  assert.deepEqual(
    reordered.facts.map(({ previous, current, change }) => [
      previous.classification,
      current.classification,
      change,
    ]),
    first.facts.map(({ previous, current, change }) => [
      previous.classification,
      current.classification,
      change,
    ]),
  );
});
