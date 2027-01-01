import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_C = "2123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

function skillItem(path, commit = COMMIT_A) {
  return {
    kind: "skill",
    name: path,
    repo: "github.com/acme/skills",
    path,
    commit,
  };
}

function toolItem(server, name, fingerprint = FP_A) {
  return { kind: "tool", server, tools: [{ name, fingerprint }] };
}

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [
      { itemId: "github.com/acme/skills/kept", version: COMMIT_A },
    ],
    ...overrides,
  };
}

test("snapshots orphan and mismatched facts including nested operations and observed versions without freezing caller inputs", () => {
  const orphanSkillEvidence = makeEvidence({
    itemId: "github.com/acme/skills/absent-folder",
    approvedVersion: COMMIT_A,
    operations: ["load", "download"],
    observedVersions: [
      { itemId: "github.com/acme/skills/absent-folder", version: COMMIT_A },
    ],
  });
  const mismatchedSkillEvidence = makeEvidence({
    itemId: "github.com/acme/skills/changed-skill",
    approvedVersion: COMMIT_A,
    operations: ["load"],
    observedVersions: [
      { itemId: "github.com/acme/skills/changed-skill", version: COMMIT_A },
    ],
  });
  const orphanToolEvidence = makeEvidence({
    itemId: "server-gone/shared_tool",
    approvedVersion: FP_A,
    operations: ["load"],
    observedVersions: [{ itemId: "server-gone/shared_tool", version: FP_A }],
  });
  const mismatchedToolEvidence = makeEvidence({
    itemId: "server-two/shared_tool",
    approvedVersion: FP_A,
    operations: ["load"],
    observedVersions: [{ itemId: "server-two/shared_tool", version: FP_A }],
  });

  const orphanSkillFact = {
    repo: "github.com/acme/skills",
    path: "absent-folder",
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: orphanSkillEvidence,
  };
  const mismatchedSkillFact = {
    repo: "github.com/acme/skills",
    path: "changed-skill",
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: mismatchedSkillEvidence,
  };
  const matchingServerOneFact = {
    server: "server-one",
    name: "shared_tool",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      observedVersions: [{ itemId: "server-one/shared_tool", version: FP_A }],
    }),
  };
  const mismatchedServerTwoFact = {
    server: "server-two",
    name: "shared_tool",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: mismatchedToolEvidence,
  };
  const orphanToolFact = {
    server: "server-gone",
    name: "shared_tool",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: orphanToolEvidence,
  };

  const request = {
    belt: {
      items: [
        skillItem("changed-skill", COMMIT_B),
        toolItem("server-one", "shared_tool", FP_A),
        toolItem("server-two", "shared_tool", FP_B),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts: [orphanSkillFact, mismatchedSkillFact],
    toolFacts: [matchingServerOneFact, mismatchedServerTwoFact, orphanToolFact],
  };

  const firstReview = reconcileMixedBeltFacts(request);
  assert.deepEqual(firstReview.decisions, decideMixedBelt(request));

  // Caller inputs remain mutable and unfrozen.
  assert.equal(Object.isFrozen(request), false);
  assert.equal(Object.isFrozen(request.skillFacts), false);
  assert.equal(Object.isFrozen(orphanSkillFact), false);
  assert.equal(Object.isFrozen(orphanSkillEvidence), false);
  assert.equal(Object.isFrozen(orphanSkillEvidence.operations), false);
  assert.equal(Object.isFrozen(orphanSkillEvidence.observedVersions), false);
  assert.equal(Object.isFrozen(orphanSkillEvidence.observedVersions[0]), false);
  assert.equal(Object.isFrozen(mismatchedToolEvidence), false);
  assert.equal(Object.isFrozen(mismatchedToolEvidence.operations), false);
  assert.equal(Object.isFrozen(mismatchedToolEvidence.observedVersions), false);
  assert.equal(
    Object.isFrozen(mismatchedToolEvidence.observedVersions[0]),
    false,
  );

  // Returned entries and their nested evidence snapshots are frozen and detached.
  for (const entry of [
    ...firstReview.orphanFacts,
    ...firstReview.versionMismatches,
  ]) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.fact), true);
    assert.equal(Object.isFrozen(entry.fact.evidence), true);
    assert.equal(Object.isFrozen(entry.fact.evidence.operations), true);
    assert.equal(Object.isFrozen(entry.fact.evidence.observedVersions), true);
    assert.equal(
      Object.isFrozen(entry.fact.evidence.observedVersions[0]),
      true,
    );
  }
  assert.notEqual(firstReview.orphanFacts[0].fact, orphanSkillFact);
  assert.notEqual(
    firstReview.orphanFacts[0].fact.evidence,
    orphanSkillEvidence,
  );
  assert.notEqual(
    firstReview.orphanFacts[0].fact.evidence.operations,
    orphanSkillEvidence.operations,
  );
  assert.notEqual(
    firstReview.orphanFacts[0].fact.evidence.observedVersions,
    orphanSkillEvidence.observedVersions,
  );
  assert.notEqual(
    firstReview.orphanFacts[0].fact.evidence.observedVersions[0],
    orphanSkillEvidence.observedVersions[0],
  );

  // Capture expected outcomes from first review before mutation.
  const firstOutcomes = firstReview.decisions.map((d) => [
    d.kind,
    d.itemId,
    d.version,
    d.outcome,
  ]);
  assert.deepEqual(firstOutcomes, [
    ["skill", "github.com/acme/skills/changed-skill", COMMIT_B, "unverified"],
    ["tool", "server-one/shared_tool", FP_A, "allowed"],
    ["tool", "server-two/shared_tool", FP_B, "unverified"],
  ]);

  // Mutate and reuse the caller's inputs for a later review.
  orphanSkillFact.path = "changed-skill";
  orphanSkillFact.commit = COMMIT_B;
  orphanSkillEvidence.operations.push("unload");
  orphanSkillEvidence.observedVersions[0].version = COMMIT_C;
  orphanSkillEvidence.observedVersions.push({
    itemId: "github.com/acme/skills/extra",
    version: COMMIT_C,
  });

  mismatchedSkillFact.commit = COMMIT_C;
  mismatchedSkillEvidence.approvedVersion = COMMIT_C;
  mismatchedSkillEvidence.operations.push("unload");
  mismatchedSkillEvidence.observedVersions[0].version = COMMIT_C;

  mismatchedServerTwoFact.fingerprint = FP_B;
  mismatchedToolEvidence.approvedVersion = FP_B;
  mismatchedToolEvidence.operations.push("unload");
  mismatchedToolEvidence.observedVersions[0].version = FP_B;

  orphanToolFact.server = "server-one";
  orphanToolFact.fingerprint = FP_C;
  orphanToolEvidence.operations.push("download");
  orphanToolEvidence.observedVersions[0].version = FP_C;

  const secondReview = reconcileMixedBeltFacts(request);
  assert.deepEqual(secondReview.decisions, decideMixedBelt(request));

  // Later review reflects the mutated inputs.
  assert.deepEqual(
    secondReview.decisions.map((d) => [d.itemId, d.outcome]),
    [
      ["github.com/acme/skills/changed-skill", "unverified"],
      ["server-one/shared_tool", "unverified"],
      ["server-two/shared_tool", "allowed"],
    ],
  );

  // Earlier review retains its original indexes, identities, versions, nested evidence, and outcomes.
  assert.deepEqual(
    firstReview.decisions.map((d) => [d.kind, d.itemId, d.version, d.outcome]),
    firstOutcomes,
  );
  assert.deepEqual(
    firstReview.orphanFacts.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 0],
      ["tool", 2],
    ],
  );
  assert.equal(firstReview.orphanFacts[0].fact.path, "absent-folder");
  assert.equal(firstReview.orphanFacts[0].fact.commit, COMMIT_A);
  assert.deepEqual(firstReview.orphanFacts[0].fact.evidence.operations, [
    "load",
    "download",
  ]);
  assert.deepEqual(firstReview.orphanFacts[0].fact.evidence.observedVersions, [
    { itemId: "github.com/acme/skills/absent-folder", version: COMMIT_A },
  ]);
  assert.equal(firstReview.orphanFacts[1].fact.server, "server-gone");
  assert.equal(firstReview.orphanFacts[1].fact.fingerprint, FP_A);
  assert.deepEqual(firstReview.orphanFacts[1].fact.evidence.operations, [
    "load",
  ]);
  assert.deepEqual(firstReview.orphanFacts[1].fact.evidence.observedVersions, [
    { itemId: "server-gone/shared_tool", version: FP_A },
  ]);

  assert.deepEqual(
    firstReview.versionMismatches.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 1],
      ["tool", 1],
    ],
  );
  assert.equal(firstReview.versionMismatches[0].fact.path, "changed-skill");
  assert.equal(firstReview.versionMismatches[0].fact.commit, COMMIT_A);
  assert.equal(
    firstReview.versionMismatches[0].fact.evidence.approvedVersion,
    COMMIT_A,
  );
  assert.deepEqual(firstReview.versionMismatches[0].fact.evidence.operations, [
    "load",
  ]);
  assert.deepEqual(
    firstReview.versionMismatches[0].fact.evidence.observedVersions,
    [{ itemId: "github.com/acme/skills/changed-skill", version: COMMIT_A }],
  );
  assert.equal(firstReview.versionMismatches[1].fact.server, "server-two");
  assert.equal(firstReview.versionMismatches[1].fact.fingerprint, FP_A);
  assert.equal(
    firstReview.versionMismatches[1].fact.evidence.approvedVersion,
    FP_A,
  );
  assert.deepEqual(firstReview.versionMismatches[1].fact.evidence.operations, [
    "load",
  ]);
  assert.deepEqual(
    firstReview.versionMismatches[1].fact.evidence.observedVersions,
    [{ itemId: "server-two/shared_tool", version: FP_A }],
  );
});

test("preserves distinction between omitted and explicitly missing evidence", () => {
  const omittedSkill = {
    repo: "github.com/acme/skills",
    path: "omitted-folder",
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
  };
  const explicitMissingSkill = {
    repo: "github.com/acme/skills",
    path: "explicit-folder",
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: undefined,
  };
  const omittedTool = {
    server: "srv-omitted",
    name: "run",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
  };
  const explicitMissingTool = {
    server: "srv-explicit",
    name: "run",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: undefined,
  };

  const request = {
    belt: {
      items: [skillItem("kept", COMMIT_A), toolItem("srv-kept", "run", FP_A)],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    evidence: makeEvidence(),
    skillFacts: [omittedSkill, explicitMissingSkill],
    toolFacts: [omittedTool, explicitMissingTool],
  };

  const review = reconcileMixedBeltFacts(request);
  assert.equal(Object.hasOwn(review.orphanFacts[0].fact, "evidence"), false);
  assert.equal(Object.hasOwn(review.orphanFacts[1].fact, "evidence"), true);
  assert.equal(review.orphanFacts[1].fact.evidence, undefined);
  assert.equal(Object.hasOwn(review.orphanFacts[2].fact, "evidence"), false);
  assert.equal(Object.hasOwn(review.orphanFacts[3].fact, "evidence"), true);
  assert.equal(review.orphanFacts[3].fact.evidence, undefined);
  assert.deepEqual(review.decisions, decideMixedBelt(request));
});

test("ambiguous facts stay unresolved and failed scans stay paused after mutation", () => {
  const failedSkillFact = {
    repo: "github.com/acme/skills",
    path: "paused-skill",
    commit: COMMIT_A,
    isNewItem: false,
    scan: "failed",
    evidence: makeEvidence({
      observedVersions: [
        { itemId: "github.com/acme/skills/paused-skill", version: COMMIT_A },
      ],
    }),
  };
  const request = {
    belt: {
      items: [
        skillItem("ambiguous-skill", COMMIT_A),
        skillItem("paused-skill", COMMIT_A),
        toolItem("srv", "ambiguous-tool", FP_A),
        toolItem("srv", "paused-tool", FP_A),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts: [
      {
        repo: "github.com/acme/skills",
        path: "ambiguous-skill",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        repo: "github.com/acme/skills",
        path: "ambiguous-skill",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
      failedSkillFact,
    ],
    toolFacts: [
      {
        server: "srv",
        name: "ambiguous-tool",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "ambiguous-tool",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "paused-tool",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "failed",
      },
    ],
  };

  const firstReview = reconcileMixedBeltFacts(request);
  assert.deepEqual(
    firstReview.decisions.map((d) => [d.itemId, d.outcome]),
    [
      ["github.com/acme/skills/ambiguous-skill", "unverified"],
      ["github.com/acme/skills/paused-skill", "paused"],
      ["srv/ambiguous-tool", "unverified"],
      ["srv/paused-tool", "paused"],
    ],
  );
  assert.deepEqual(firstReview.orphanFacts, []);
  assert.deepEqual(firstReview.versionMismatches, []);
  assert.deepEqual(firstReview.decisions, decideMixedBelt(request));

  failedSkillFact.scan = "passed";
  const secondReview = reconcileMixedBeltFacts(request);
  assert.equal(secondReview.decisions[1].outcome, "allowed");
  assert.equal(firstReview.decisions[1].outcome, "paused");
});
