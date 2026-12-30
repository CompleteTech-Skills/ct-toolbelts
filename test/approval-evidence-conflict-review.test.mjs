import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalEvidenceConflicts } from "../packages/core/src/approval-evidence-conflict-review.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const SCOPE_ID = "belt:conflict-review-scope";
const REPO = "github.com/example/review-skills";
const PATH_A = "skills/alpha";
const PATH_B = "skills/beta";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const SECRET_MARKER = "DO_NOT_COPY_EVIDENCE_MARKER_948271";

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function makeBelt(items) {
  const parsed = readBelt(
    JSON.stringify({
      format_version: 1,
      name: "conflict-review-belt",
      version: "1.0.0",
      description: "Synthetic belt for conflict review tests.",
      license: "MIT",
      tasks: ["review conflicting approval evidence"],
      category: "testing-and-quality",
      items,
    }),
    "portable",
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return freeze(parsed.belt);
}

function makeEvidence({
  setting,
  operation = "load",
  itemId,
  approvedVersion,
  observedVersions,
  marker,
}) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? { observedVersions: observedVersions ?? [] }
      : itemId === undefined
        ? {}
        : { itemId, approvedVersion }),
    ...(marker === undefined ? {} : { note: marker }),
  });
}

function defaultBelt() {
  return makeBelt([
    {
      kind: "skill",
      name: "alpha-skill",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "beta-skill",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "alpha",
      package: "npm:@example/alpha@1.0.0",
      tools: [{ name: "lookup", fingerprint: FP_A }],
    },
    {
      kind: "tool",
      server: "beta",
      package: "npm:@example/beta@1.0.0",
      tools: [{ name: "lookup", fingerprint: FP_B }],
    },
  ]);
}

function assertNoEvidenceCopied(unresolved, forbiddenStrings) {
  const serialized = JSON.stringify(unresolved);
  for (const forbidden of forbiddenStrings) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `Expected unresolved report not to contain ${forbidden}`,
    );
  }
  for (const entry of unresolved) {
    assert.equal(Object.hasOwn(entry, "evidence"), false);
    assert.equal(Object.hasOwn(entry, "approvedVersion"), false);
    assert.equal(Object.hasOwn(entry, "observedVersions"), false);
    assert.equal(Object.hasOwn(entry, "scopeId"), false);
  }
}

test("differing commits for a skill folder are reported as conflicting without affecting valid neighbors or copying evidence", () => {
  const belt = defaultBelt();

  for (const setting of SETTINGS) {
    const validBetaSkillEv = makeEvidence({
      setting,
      itemId: `${REPO}/${PATH_B}`,
      approvedVersion: COMMIT_A,
      observedVersions: [{ itemId: `${REPO}/${PATH_B}`, version: COMMIT_A }],
      marker: SECRET_MARKER,
    });
    const validAlphaToolEv = makeEvidence({
      setting,
      itemId: "alpha/lookup",
      approvedVersion: FP_A,
      observedVersions: [{ itemId: "alpha/lookup", version: FP_A }],
      marker: SECRET_MARKER,
    });
    const validBetaToolEv = makeEvidence({
      setting,
      itemId: "beta/lookup",
      approvedVersion: FP_B,
      observedVersions: [{ itemId: "beta/lookup", version: FP_B }],
      marker: SECRET_MARKER,
    });

    const input = freeze({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [
        {
          repo: REPO,
          path: PATH_A,
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: `${REPO}/${PATH_A}`,
            approvedVersion: COMMIT_A,
            observedVersions: [
              { itemId: `${REPO}/${PATH_A}`, version: COMMIT_A },
            ],
            marker: `${SECRET_MARKER}_A`,
          }),
        },
        {
          repo: REPO,
          path: PATH_B,
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
          evidence: validBetaSkillEv,
        },
        {
          repo: REPO,
          path: PATH_A,
          commit: COMMIT_B,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: `${REPO}/${PATH_A}`,
            approvedVersion: COMMIT_A,
            observedVersions: [
              { itemId: `${REPO}/${PATH_A}`, version: COMMIT_A },
            ],
            marker: `${SECRET_MARKER}_A`,
          }),
        },
      ],
      toolFacts: [
        {
          server: "alpha",
          name: "lookup",
          fingerprint: FP_A,
          isNewItem: false,
          scan: "passed",
          evidence: validAlphaToolEv,
        },
        {
          server: "beta",
          name: "lookup",
          fingerprint: FP_B,
          isNewItem: false,
          scan: "passed",
          evidence: validBetaToolEv,
        },
      ],
    });

    const originalDecisions = decideMixedBelt(input);
    const review = reviewApprovalEvidenceConflicts(input);

    assert.deepStrictEqual(review.decisions, originalDecisions);
    assert.equal(review.counts.totalMembers, 4);
    assert.equal(review.counts.unresolved, 1);
    assert.equal(review.counts.conflictingFacts, 1);
    assert.equal(review.counts.identicalDuplicateFacts, 0);
    assert.equal(review.counts.missingEvidence, 0);
    assert.equal(review.counts.versionMismatch, 0);
    assert.equal(review.counts.unknown, 0);

    const [entry] = review.unresolved;
    assert.equal(entry.kind, "skill");
    assert.equal(entry.itemId, `${REPO}/${PATH_A}`);
    assert.equal(entry.outcome, "unverified");
    assert.equal(entry.requiresHumanApproval, true);
    assert.equal(entry.cause, "conflicting-facts");
    assert.equal(entry.factSource, "skillFacts");
    assert.deepStrictEqual(entry.factPositions, [0, 2]);
    assert.equal(entry.competingFactCount, 2);
    assert.deepStrictEqual(entry.disagreeingFields, ["commit"]);
    assert.deepStrictEqual(entry.missingFields, []);
    assert.equal(entry.hasIdenticalRepeats, false);
    assert.equal(entry.hasContradiction, true);
    assert.deepStrictEqual(entry.identicalRepeatGroups, []);

    // Unrelated valid neighbors stay allowed and are not in unresolved.
    assert.equal(review.decisions[1].outcome, "allowed");
    assert.equal(review.decisions[2].outcome, "allowed");
    assert.equal(review.decisions[3].outcome, "allowed");

    assertNoEvidenceCopied(review.unresolved, [SECRET_MARKER, SCOPE_ID]);
    assert.equal(Object.isFrozen(review), true);
    assert.equal(Object.isFrozen(review.unresolved), true);
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.factPositions), true);
    assert.equal(Object.isFrozen(entry.disagreeingFields), true);
  }
});

test("reordered inputs preserve original decisions and report accurate competing fact positions", () => {
  const belt = defaultBelt();

  const factFirst = freeze({
    repo: REPO,
    path: PATH_A,
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
  });
  const factSecond = freeze({
    repo: REPO,
    path: PATH_A,
    commit: COMMIT_B,
    isNewItem: false,
    scan: "passed",
  });
  const validNeighbor = freeze({
    repo: REPO,
    path: PATH_B,
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
  });

  const toolAlphaA = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
  });
  const toolAlphaB = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_C,
    isNewItem: false,
    scan: "passed",
  });
  const toolBeta = freeze({
    server: "beta",
    name: "lookup",
    fingerprint: FP_B,
    isNewItem: false,
    scan: "passed",
  });

  for (const setting of SETTINGS) {
    const forwardInput = freeze({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [factFirst, validNeighbor, factSecond],
      toolFacts: [toolAlphaA, toolBeta, toolAlphaB],
    });
    const reversedInput = freeze({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [factSecond, factFirst, validNeighbor],
      toolFacts: [toolBeta, toolAlphaB, toolAlphaA],
    });

    const forwardReview = reviewApprovalEvidenceConflicts(forwardInput);
    const reversedReview = reviewApprovalEvidenceConflicts(reversedInput);

    assert.deepStrictEqual(
      forwardReview.decisions,
      decideMixedBelt(forwardInput),
    );
    assert.deepStrictEqual(
      reversedReview.decisions,
      decideMixedBelt(reversedInput),
    );
    assert.deepStrictEqual(reversedReview.decisions, forwardReview.decisions);

    assert.deepStrictEqual(forwardReview.unresolved[0].factPositions, [0, 2]);
    assert.deepStrictEqual(reversedReview.unresolved[0].factPositions, [0, 1]);
    assert.deepStrictEqual(forwardReview.unresolved[1].factPositions, [0, 2]);
    assert.deepStrictEqual(reversedReview.unresolved[1].factPositions, [1, 2]);

    assert.deepStrictEqual(forwardReview.unresolved[0].disagreeingFields, [
      "commit",
    ]);
    assert.deepStrictEqual(reversedReview.unresolved[0].disagreeingFields, [
      "commit",
    ]);
    assert.deepStrictEqual(forwardReview.unresolved[1].disagreeingFields, [
      "fingerprint",
    ]);
    assert.deepStrictEqual(reversedReview.unresolved[1].disagreeingFields, [
      "fingerprint",
    ]);
  }
});

test("repeated tool names across servers stay isolated when one server has conflicting facts", () => {
  const belt = defaultBelt();

  for (const setting of SETTINGS) {
    const input = freeze({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [
        {
          repo: REPO,
          path: PATH_A,
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: `${REPO}/${PATH_A}`,
            approvedVersion: COMMIT_A,
            observedVersions: [
              { itemId: `${REPO}/${PATH_A}`, version: COMMIT_A },
            ],
          }),
        },
        {
          repo: REPO,
          path: PATH_B,
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: `${REPO}/${PATH_B}`,
            approvedVersion: COMMIT_A,
            observedVersions: [
              { itemId: `${REPO}/${PATH_B}`, version: COMMIT_A },
            ],
          }),
        },
      ],
      toolFacts: [
        {
          server: "alpha",
          name: "lookup",
          fingerprint: FP_A,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: "alpha/lookup",
            approvedVersion: FP_A,
            observedVersions: [{ itemId: "alpha/lookup", version: FP_A }],
          }),
        },
        {
          server: "beta",
          name: "lookup",
          fingerprint: FP_B,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: "beta/lookup",
            approvedVersion: FP_B,
            observedVersions: [{ itemId: "beta/lookup", version: FP_B }],
          }),
        },
        {
          server: "alpha",
          name: "lookup",
          fingerprint: FP_C,
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            setting,
            itemId: "alpha/lookup",
            approvedVersion: FP_A,
            observedVersions: [{ itemId: "alpha/lookup", version: FP_A }],
          }),
        },
      ],
    });

    const review = reviewApprovalEvidenceConflicts(input);
    assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
    assert.equal(review.unresolved.length, 1);
    assert.equal(review.unresolved[0].itemId, "alpha/lookup");
    assert.equal(review.unresolved[0].server, "alpha");
    assert.deepStrictEqual(review.unresolved[0].factPositions, [0, 2]);
    assert.deepStrictEqual(review.unresolved[0].disagreeingFields, [
      "fingerprint",
    ]);

    const betaDecision = review.decisions.find(
      (d) => d.itemId === "beta/lookup",
    );
    assert.equal(betaDecision.outcome, "allowed");
    assert.equal(betaDecision.requiresHumanApproval, false);
  }
});

test("identical duplicate facts are kept distinct from contradictory facts", () => {
  const belt = defaultBelt();

  const evSkillA1 = freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations: ["load"],
    itemId: `${REPO}/${PATH_A}`,
    approvedVersion: COMMIT_A,
  });
  // Structurally identical object with different key order.
  const evSkillA2 = freeze({
    approvedVersion: COMMIT_A,
    itemId: `${REPO}/${PATH_A}`,
    operations: ["load"],
    setting: "one-time",
    scopeId: SCOPE_ID,
    scope: "belt",
    valid: true,
  });

  const input = freeze({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
        evidence: evSkillA1,
      },
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
        evidence: evSkillA2,
      },
      {
        repo: REPO,
        path: PATH_B,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "disabled",
      },
      {
        server: "beta",
        name: "lookup",
        fingerprint: FP_B,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });

  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
  assert.equal(review.counts.unresolved, 2);
  assert.equal(review.counts.identicalDuplicateFacts, 1);
  assert.equal(review.counts.conflictingFacts, 1);

  const skillEntry = review.unresolved.find(
    (entry) => entry.itemId === `${REPO}/${PATH_A}`,
  );
  assert.equal(skillEntry.cause, "identical-duplicate-facts");
  assert.equal(skillEntry.hasIdenticalRepeats, true);
  assert.equal(skillEntry.hasContradiction, false);
  assert.deepStrictEqual(skillEntry.disagreeingFields, []);
  assert.deepStrictEqual(skillEntry.factPositions, [0, 1]);
  assert.deepStrictEqual(skillEntry.identicalRepeatGroups, [[0, 1]]);

  const toolEntry = review.unresolved.find(
    (entry) => entry.itemId === "alpha/lookup",
  );
  assert.equal(toolEntry.cause, "conflicting-facts");
  assert.equal(toolEntry.hasIdenticalRepeats, true);
  assert.equal(toolEntry.hasContradiction, true);
  assert.deepStrictEqual(toolEntry.disagreeingFields, ["scan"]);
  assert.deepStrictEqual(toolEntry.factPositions, [0, 1, 2]);
  assert.deepStrictEqual(toolEntry.identicalRepeatGroups, [[0, 1]]);
});

test("evidence presence vs omission is flagged as disagreeing on evidence without copying it", () => {
  const belt = makeBelt([
    {
      kind: "skill",
      name: "alpha-skill",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT_A,
    },
  ]);

  const input = freeze({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: `${REPO}/${PATH_A}`,
          approvedVersion: COMMIT_A,
          marker: SECRET_MARKER,
        }),
      },
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [],
  });

  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
  assert.equal(review.unresolved.length, 1);
  assert.equal(review.unresolved[0].cause, "conflicting-facts");
  assert.deepStrictEqual(review.unresolved[0].disagreeingFields, ["evidence"]);
  assertNoEvidenceCopied(review.unresolved, [SECRET_MARKER, SCOPE_ID]);
});

test("missing evidence, missing fields, and version mismatch are reported accurately", () => {
  const belt = defaultBelt();

  const input = freeze({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [
      {
        repo: REPO,
        path: PATH_B,
        commit: COMMIT_B,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
      },
      {
        server: "beta",
        name: "lookup",
        fingerprint: FP_C,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });

  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
  assert.equal(review.counts.unresolved, 4);
  assert.equal(review.counts.missingEvidence, 2);
  assert.equal(review.counts.versionMismatch, 2);

  const byId = new Map(review.unresolved.map((e) => [e.itemId, e]));

  const alphaSkill = byId.get(`${REPO}/${PATH_A}`);
  assert.equal(alphaSkill.cause, "missing-evidence");
  assert.equal(alphaSkill.factSource, "skillFacts");
  assert.deepStrictEqual(alphaSkill.factPositions, []);
  assert.deepStrictEqual(alphaSkill.missingFields, ["skillFact"]);

  const betaSkill = byId.get(`${REPO}/${PATH_B}`);
  assert.equal(betaSkill.cause, "version-mismatch");
  assert.equal(betaSkill.factSource, "skillFacts");
  assert.deepStrictEqual(betaSkill.factPositions, [0]);
  assert.deepStrictEqual(betaSkill.disagreeingFields, ["commit"]);

  const alphaTool = byId.get("alpha/lookup");
  assert.equal(alphaTool.cause, "missing-evidence");
  assert.equal(alphaTool.factSource, "toolFacts");
  assert.deepStrictEqual(alphaTool.factPositions, [0]);
  assert.deepStrictEqual(alphaTool.missingFields, ["isNewItem", "scan"]);

  const betaTool = byId.get("beta/lookup");
  assert.equal(betaTool.cause, "version-mismatch");
  assert.equal(betaTool.factSource, "toolFacts");
  assert.deepStrictEqual(betaTool.factPositions, [1]);
  assert.deepStrictEqual(betaTool.disagreeingFields, ["fingerprint"]);
});

test("honest unknown cause is reported when no fact conflict or missing fact can be established", () => {
  const skillBelt = makeBelt([
    {
      kind: "skill",
      name: "alpha-skill",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT_A,
    },
  ]);

  // skill scope with never-ask is rejected by decideApproval even with valid facts.
  const input = freeze({
    belt: skillBelt,
    operation: "load",
    scope: "skill",
    scopeId: `${REPO}/${PATH_A}`,
    setting: "never-ask",
    skillFacts: [
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [],
  });

  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
  assert.equal(review.counts.unresolved, 1);
  assert.equal(review.counts.unknown, 1);
  assert.equal(review.unresolved[0].cause, "unknown");
  assert.equal(review.unresolved[0].outcome, "unverified");
  assert.deepStrictEqual(review.unresolved[0].factPositions, [0]);
  assert.deepStrictEqual(review.unresolved[0].disagreeingFields, []);
  assert.deepStrictEqual(review.unresolved[0].missingFields, []);

  // Duplicate server/name identity in belt itself cannot be blamed on toolFacts.
  const dupBelt = freeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [
          { name: "lookup", fingerprint: FP_A },
          { name: "lookup", fingerprint: FP_A },
        ],
      },
    ],
  });
  const dupInput = freeze({
    belt: dupBelt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [],
    toolFacts: [
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  const dupReview = reviewApprovalEvidenceConflicts(dupInput);
  assert.deepStrictEqual(dupReview.decisions, decideMixedBelt(dupInput));
  assert.equal(dupReview.counts.unresolved, 2);
  assert.equal(dupReview.counts.unknown, 2);
  assert.equal(dupReview.unresolved[0].cause, "unknown");
  assert.equal(dupReview.unresolved[1].cause, "unknown");
});

test("search reports matching duplicate tool facts", () => {
  const belt = defaultBelt();
  const base = {
    belt,
    operation: "search",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [],
  };

  for (const [facts, cause, fields] of [
    [
      [
        { server: "alpha", name: "lookup", fingerprint: FP_A, isNewItem: true },
        {
          server: "alpha",
          name: "lookup",
          fingerprint: FP_A,
          isNewItem: false,
        },
      ],
      "conflicting-facts",
      ["isNewItem"],
    ],
    [
      [
        { server: "alpha", name: "lookup", fingerprint: FP_A, isNewItem: true },
        { server: "alpha", name: "lookup", fingerprint: FP_A, isNewItem: true },
      ],
      "identical-duplicate-facts",
      [],
    ],
  ]) {
    const input = freeze({ ...base, toolFacts: facts });
    const review = reviewApprovalEvidenceConflicts(input);
    assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
    const entry = review.unresolved.find(
      (item) => item.itemId === "alpha/lookup",
    );
    assert.ok(entry);
    assert.equal(entry.cause, cause);
    assert.deepStrictEqual(entry.factPositions, [0, 1]);
    assert.equal(entry.competingFactCount, 2);
    assert.deepStrictEqual(entry.disagreeingFields, fields);
  }
});

test("load reports explicit missing scans for skills and tools", () => {
  const belt = defaultBelt();
  const input = freeze({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "missing",
      },
    ],
    toolFacts: [
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "missing",
      },
    ],
  });

  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
  const skill = review.unresolved.find(
    (item) => item.itemId === `${REPO}/${PATH_A}`,
  );
  const tool = review.unresolved.find((item) => item.itemId === "alpha/lookup");
  assert.equal(skill.cause, "missing-evidence");
  assert.deepStrictEqual(skill.missingFields, ["scan"]);
  assert.equal(tool.cause, "missing-evidence");
  assert.deepStrictEqual(tool.missingFields, ["scan"]);
  assert.equal(review.counts.missingEvidence, 4);
});

test("download does not report an expected missing scan as missing evidence", () => {
  const belt = defaultBelt();
  const input = freeze({
    belt,
    operation: "download",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [
      {
        repo: REPO,
        path: PATH_A,
        commit: COMMIT_A,
        isNewItem: false,
        scan: "missing",
        evidence: makeEvidence({
          setting: "one-time",
          operation: "download",
          itemId: `${REPO}/${PATH_A}`,
        }),
      },
    ],
    toolFacts: [
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "missing",
        evidence: makeEvidence({
          setting: "one-time",
          operation: "download",
          itemId: "alpha/lookup",
        }),
      },
    ],
  });

  const review = reviewApprovalEvidenceConflicts(input);
  assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
  const reviewedAlphaItems = review.unresolved.filter((entry) =>
    [`${REPO}/${PATH_A}`, "alpha/lookup"].includes(entry.itemId),
  );
  assert.equal(reviewedAlphaItems.length, 2);
  for (const entry of reviewedAlphaItems) {
    assert.equal(entry.outcome, "unverified");
    assert.equal(entry.cause, "unknown");
    assert.equal(entry.missingFields.includes("scan"), false);
  }
});

test("failed exact scan remains paused and never appears as unverified or granted", () => {
  const belt = makeBelt([
    {
      kind: "skill",
      name: "alpha-skill",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT_A,
    },
  ]);

  for (const setting of SETTINGS) {
    const input = freeze({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [
        {
          repo: REPO,
          path: PATH_A,
          commit: COMMIT_A,
          isNewItem: false,
          scan: "failed",
        },
        {
          repo: REPO,
          path: PATH_A,
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
        },
      ],
      toolFacts: [],
    });

    const review = reviewApprovalEvidenceConflicts(input);
    assert.deepStrictEqual(review.decisions, decideMixedBelt(input));
    assert.equal(review.decisions[0].outcome, "paused");
    assert.equal(review.decisions[0].requiresHumanApproval, true);
    assert.equal(review.counts.unresolved, 0);
  }
});

test("invalid input throws TypeError matching decideMixedBelt", () => {
  assert.throws(() => reviewApprovalEvidenceConflicts(null), {
    name: "TypeError",
  });
  assert.throws(() => reviewApprovalEvidenceConflicts({ belt: {} }), {
    name: "TypeError",
  });
});
