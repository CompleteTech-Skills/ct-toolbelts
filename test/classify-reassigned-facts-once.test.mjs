import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { reviewApprovalFactReassignment } from "../packages/core/src/approval-fact-reassignment-review.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function skill(path, commit = COMMIT_A, repo = "github.com/acme/skills") {
  return {
    kind: "skill",
    name: path,
    repo,
    path,
    commit,
  };
}

function tool(server, name, fingerprint = FP_A) {
  return {
    kind: "tool",
    server,
    tools: [{ name, fingerprint }],
  };
}

function toolServer(server, entries) {
  return {
    kind: "tool",
    server,
    tools: entries.map(([name, fingerprint]) => ({ name, fingerprint })),
  };
}

function skillFact(
  path,
  commit = COMMIT_A,
  { isNewItem = false, scan = "passed", repo = "github.com/acme/skills" } = {},
) {
  return { repo, path, commit, isNewItem, scan };
}

function toolFact(
  server,
  name,
  fingerprint = FP_A,
  { isNewItem = false, scan = "passed" } = {},
) {
  return { server, name, fingerprint, isNewItem, scan };
}

function referenceClassify(result, kind, index) {
  if (
    result.orphanFacts.some(
      (entry) => entry.kind === kind && entry.index === index,
    )
  ) {
    return "orphan";
  }
  if (
    result.versionMismatches.some(
      (entry) => entry.kind === kind && entry.index === index,
    )
  ) {
    return "version-mismatch";
  }
  return "corresponding";
}

function referenceChange(previous, current) {
  if (previous === current) return "unchanged";
  if (previous === "corresponding") {
    return current === "orphan" ? "member-left" : "version-changed";
  }
  if (previous === "orphan") {
    return current === "corresponding"
      ? "member-returned"
      : "member-returned-at-different-version";
  }
  return current === "corresponding"
    ? "version-returned"
    : "member-left-after-version-mismatch";
}

function referenceReview(input) {
  const previous = reconcileMixedBeltFacts({
    ...input,
    belt: input.previousBelt,
  });
  const current = reconcileMixedBeltFacts({
    ...input,
    belt: input.currentBelt,
  });
  const facts = [];
  input.skillFacts.forEach((fact, index) => {
    const before = referenceClassify(previous, "skill", index);
    const after = referenceClassify(current, "skill", index);
    facts.push({
      kind: "skill",
      index,
      previous: { classification: before, fact },
      current: { classification: after, fact },
      change: referenceChange(before, after),
    });
  });
  input.toolFacts.forEach((fact, index) => {
    const before = referenceClassify(previous, "tool", index);
    const after = referenceClassify(current, "tool", index);
    facts.push({
      kind: "tool",
      index,
      previous: { classification: before, fact },
      current: { classification: after, fact },
      change: referenceChange(before, after),
    });
  });
  return { previous, current, facts };
}

test("covers every change label and keeps skill and tool offsets independent", () => {
  const input = {
    previousBelt: {
      items: [
        skill("stay-match", COMMIT_A),
        skill("will-leave", COMMIT_A),
        skill("will-bump", COMMIT_A),
        // index 3 (still-orphan): absent in both
        // index 4 (will-return): absent previously
        // index 5 (will-return-new-ver): absent previously
        skill("stay-mismatch", COMMIT_B),
        skill("will-match-ver", COMMIT_B),
        skill("mismatch-then-leave", COMMIT_B),
        toolServer("srv-a", [
          ["shared-0", FP_A],
          ["shared-1", FP_A],
          ["shared-2", FP_B],
          ["shared-3", FP_A],
          ["shared-4", FP_B],
        ]),
      ],
    },
    currentBelt: {
      items: [
        skill("stay-match", COMMIT_A),
        // index 1 (will-leave): absent now
        skill("will-bump", COMMIT_B),
        // index 3 (still-orphan): absent in both
        skill("will-return", COMMIT_A),
        skill("will-return-new-ver", COMMIT_B),
        skill("stay-mismatch", COMMIT_B),
        skill("will-match-ver", COMMIT_A),
        // index 8 (mismatch-then-leave): absent now
        toolServer("srv-a", [
          ["shared-1", FP_B],
          ["shared-2", FP_A],
          ["shared-3", FP_A],
        ]),
        tool("srv-b", "shared-0", FP_A),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:matrix",
    setting: "never-ask",
    skillFacts: [
      skillFact("stay-match", COMMIT_A),
      skillFact("will-leave", COMMIT_A),
      skillFact("will-bump", COMMIT_A),
      skillFact("still-orphan", COMMIT_A),
      skillFact("will-return", COMMIT_A),
      skillFact("will-return-new-ver", COMMIT_A),
      skillFact("stay-mismatch", COMMIT_A),
      skillFact("will-match-ver", COMMIT_A),
      skillFact("mismatch-then-leave", COMMIT_A),
    ],
    toolFacts: [
      // Index 0: corresponding -> orphan (while skill 0 is corresponding -> corresponding)
      toolFact("srv-a", "shared-0", FP_A),
      // Index 1: corresponding -> version-mismatch (while skill 1 is corresponding -> orphan)
      toolFact("srv-a", "shared-1", FP_A),
      // Index 2: version-mismatch -> corresponding (while skill 2 is corresponding -> version-mismatch)
      toolFact("srv-a", "shared-2", FP_A),
      // Index 3: corresponding -> corresponding (while skill 3 is orphan -> orphan)
      toolFact("srv-a", "shared-3", FP_A),
      // Index 4: version-mismatch -> orphan (while skill 4 is orphan -> corresponding)
      toolFact("srv-a", "shared-4", FP_A),
    ],
  };

  const actual = reviewApprovalFactReassignment(input);
  const expected = referenceReview(input);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.facts.slice(0, 9).map((entry) => entry.change),
    [
      "unchanged",
      "member-left",
      "version-changed",
      "unchanged",
      "member-returned",
      "member-returned-at-different-version",
      "unchanged",
      "version-returned",
      "member-left-after-version-mismatch",
    ],
  );
  assert.deepEqual(
    actual.facts
      .slice(9)
      .map((entry) => [
        entry.kind,
        entry.index,
        entry.previous.classification,
        entry.current.classification,
        entry.change,
      ]),
    [
      ["tool", 0, "corresponding", "orphan", "member-left"],
      ["tool", 1, "corresponding", "version-mismatch", "version-changed"],
      ["tool", 2, "version-mismatch", "corresponding", "version-returned"],
      ["tool", 3, "corresponding", "corresponding", "unchanged"],
      [
        "tool",
        4,
        "version-mismatch",
        "orphan",
        "member-left-after-version-mismatch",
      ],
    ],
  );
});

test("matches reference across many missing members, changed versions, reordered tools on different servers, and returning members", () => {
  const count = 120;
  const previousItems = [];
  const currentItems = [];
  const skillFacts = [];
  const toolFacts = [];

  for (let i = 0; i < count; i += 1) {
    const mod = i % 6;
    const path = `skill-${i}`;
    if (mod === 0) {
      // unchanged corresponding
      previousItems.push(skill(path, COMMIT_A));
      currentItems.push(skill(path, COMMIT_A));
    } else if (mod === 1) {
      // member left
      previousItems.push(skill(path, COMMIT_A));
    } else if (mod === 2) {
      // version changed
      previousItems.push(skill(path, COMMIT_A));
      currentItems.push(skill(path, COMMIT_B));
    } else if (mod === 3) {
      // returning member
      currentItems.push(skill(path, COMMIT_A));
    } else if (mod === 4) {
      // returning at different version
      currentItems.push(skill(path, COMMIT_B));
    } else {
      // always missing
    }
    skillFacts.push(skillFact(path, COMMIT_A));
  }

  const prevServerA = [];
  const prevServerB = [];
  const currServerA = [];
  const currServerB = [];

  for (let i = 0; i < count; i += 1) {
    const mod = i % 5;
    const name = `tool-${i}`;
    const server = i % 2 === 0 ? "server-a" : "server-b";
    const prevList = server === "server-a" ? prevServerA : prevServerB;
    const currList = server === "server-a" ? currServerA : currServerB;

    if (mod === 0) {
      prevList.push([name, FP_A]);
      currList.push([name, FP_A]);
    } else if (mod === 1) {
      // left
      prevList.push([name, FP_A]);
    } else if (mod === 2) {
      // bumped
      prevList.push([name, FP_A]);
      currList.push([name, FP_B]);
    } else if (mod === 3) {
      // returned on the same server
      currList.push([name, FP_A]);
    } else {
      // version mismatch -> orphan
      prevList.push([name, FP_B]);
    }
    toolFacts.push(toolFact(server, name, FP_A));
  }

  // Reorder servers and tools in currentBelt.
  previousItems.push(
    toolServer("server-a", prevServerA),
    toolServer("server-b", prevServerB),
  );
  currentItems.push(
    toolServer("server-b", currServerB.slice().reverse()),
    toolServer("server-a", currServerA.slice().reverse()),
  );

  const input = {
    previousBelt: { items: previousItems },
    currentBelt: { items: currentItems },
    operation: "load",
    scope: "belt",
    scopeId: "belt:large",
    setting: "never-ask",
    skillFacts,
    toolFacts,
  };

  const actual = reviewApprovalFactReassignment(input);
  const expected = referenceReview(input);

  assert.equal(actual.facts.length, count * 2);
  assert.deepEqual(actual, expected);
  // Confirm input order: skills 0..count-1 followed by tools 0..count-1.
  assert.deepEqual(
    actual.facts.map((entry) => [entry.kind, entry.index]),
    [
      ...Array.from({ length: count }, (_, i) => ["skill", i]),
      ...Array.from({ length: count }, (_, i) => ["tool", i]),
    ],
  );
});

test("preserves both original decision reports including unresolved facts and paused outcomes", () => {
  const input = {
    previousBelt: {
      items: [
        skill("dup", COMMIT_A),
        skill("paused-skill", COMMIT_A),
        skill("missing-evidence", COMMIT_A),
        tool("srv", "paused-tool", FP_A),
        tool("srv", "missing-tool", FP_A),
      ],
    },
    currentBelt: {
      items: [
        skill("dup", COMMIT_A),
        skill("paused-skill", COMMIT_A),
        skill("missing-evidence", COMMIT_A),
        tool("srv", "paused-tool", FP_A),
        tool("srv", "missing-tool", FP_A),
        tool("other-srv", "new-tool", FP_A),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:decisions",
    setting: "never-ask",
    skillFacts: [
      skillFact("dup", COMMIT_A),
      skillFact("dup", COMMIT_A),
      skillFact("paused-skill", COMMIT_A, { scan: "failed" }),
      skillFact("orphan-skill", COMMIT_A),
    ],
    toolFacts: [
      toolFact("srv", "paused-tool", FP_A, { scan: "failed" }),
      toolFact("srv", "orphan-tool", FP_A),
    ],
  };

  const actual = reviewApprovalFactReassignment(input);
  const expected = referenceReview(input);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.previous.decisions.map(({ kind, name, outcome }) => [
      kind,
      name,
      outcome,
    ]),
    [
      ["skill", "dup", "unverified"],
      ["skill", "paused-skill", "paused"],
      ["skill", "missing-evidence", "unverified"],
      ["tool", "paused-tool", "paused"],
      ["tool", "missing-tool", "unverified"],
    ],
  );
  assert.deepEqual(
    actual.current.decisions.map(({ kind, name, outcome }) => [
      kind,
      name,
      outcome,
    ]),
    [
      ["skill", "dup", "unverified"],
      ["skill", "paused-skill", "paused"],
      ["skill", "missing-evidence", "unverified"],
      ["tool", "paused-tool", "paused"],
      ["tool", "missing-tool", "unverified"],
      ["tool", "new-tool", "unverified"],
    ],
  );
});

test("does not mutate inputs and returns frozen review structures", () => {
  const input = {
    previousBelt: { items: [skill("s1", COMMIT_A), tool("srv", "t1", FP_A)] },
    currentBelt: { items: [skill("s1", COMMIT_B), tool("other", "t1", FP_A)] },
    operation: "load",
    scope: "belt",
    scopeId: "belt:immutable",
    setting: "one-time",
    skillFacts: [skillFact("s1", COMMIT_A)],
    toolFacts: [toolFact("srv", "t1", FP_A)],
  };
  const snapshot = structuredClone(input);

  const result = reviewApprovalFactReassignment(input);

  assert.deepEqual(input, snapshot);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.facts), true);
  for (const entry of result.facts) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.previous), true);
    assert.equal(Object.isFrozen(entry.current), true);
  }
});
