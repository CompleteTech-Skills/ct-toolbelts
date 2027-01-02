import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalFactReassignment } from "../packages/core/src/approval-fact-reassignment-review.ts";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/synthetic";
const SCOPE_ID = "belt:fact-return";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_TWO = `sha256:${"c".repeat(64)}`;

function approval(operation, itemId, version) {
  return Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    operations: Object.freeze([operation]),
    observedVersions: Object.freeze([Object.freeze({ itemId, version })]),
  });
}

function skill(name, path, commit) {
  return Object.freeze({
    kind: "skill",
    name,
    repo: REPO,
    path,
    commit,
  });
}

function tool(server, name, fingerprint) {
  return Object.freeze({
    kind: "tool",
    server,
    tools: Object.freeze([Object.freeze({ name, fingerprint })]),
  });
}

function skillFact(
  path,
  commit,
  operation,
  scan = "passed",
  withEvidence = true,
) {
  const itemId = `${REPO}/${path}`;
  return Object.freeze({
    repo: REPO,
    path,
    commit,
    isNewItem: false,
    scan,
    ...(withEvidence ? { evidence: approval(operation, itemId, commit) } : {}),
  });
}

function toolFact(
  server,
  name,
  fingerprint,
  operation,
  scan = "passed",
  withEvidence = true,
) {
  const itemId = `${server}/${name}`;
  return Object.freeze({
    server,
    name,
    fingerprint,
    isNewItem: false,
    scan,
    ...(withEvidence
      ? { evidence: approval(operation, itemId, fingerprint) }
      : {}),
  });
}

function buildRevisions() {
  const alphaA = skill("alpha", "skills/alpha", COMMIT_A);
  const alphaB = skill("alpha", "skills/alpha", COMMIT_B);
  const betaA = skill("beta", "skills/beta", COMMIT_A);
  const serverOneA = tool("server-one", "check_links", FP_A);
  const serverOneB = tool("server-one", "check_links", FP_B);
  const serverTwo = tool("server-two", "check_links", FP_TWO);

  return [
    {
      name: "baseline",
      items: Object.freeze([alphaA, betaA, serverOneA, serverTwo]),
    },
    {
      name: "skill-removed-tool-changed",
      items: Object.freeze([betaA, serverOneB, serverTwo]),
    },
    {
      name: "skill-returned-at-new-commit",
      items: Object.freeze([alphaB, betaA, serverOneB, serverTwo]),
    },
    {
      name: "both-pins-restored-reordered",
      items: Object.freeze([serverTwo, serverOneA, betaA, alphaA]),
    },
  ];
}

function buildFactsFor(operation) {
  return {
    skillFacts: Object.freeze([
      skillFact("skills/alpha", COMMIT_A, operation),
      skillFact("skills/beta", COMMIT_A, operation),
    ]),
    toolFacts: Object.freeze([
      toolFact("server-one", "check_links", FP_A, operation),
      toolFact("server-two", "check_links", FP_TWO, operation),
    ]),
  };
}

function independentRequest(belt, operation, skillFacts, toolFacts) {
  return {
    belt,
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts,
    toolFacts,
  };
}

function decisionSummary(decisions) {
  return decisions.map((decision) => [
    decision.kind,
    decision.itemId,
    decision.version,
    decision.outcome,
    decision.requiresHumanApproval,
    decision.reason,
  ]);
}

test("tracks the same facts across removal, version return, and reordered restore for download and load", () => {
  const revisions = buildRevisions();
  const expectedTransitions = [
    [
      ["skill", 0, "corresponding", "orphan", "member-left"],
      ["skill", 1, "corresponding", "corresponding", "unchanged"],
      ["tool", 0, "corresponding", "version-mismatch", "version-changed"],
      ["tool", 1, "corresponding", "corresponding", "unchanged"],
    ],
    [
      [
        "skill",
        0,
        "orphan",
        "version-mismatch",
        "member-returned-at-different-version",
      ],
      ["skill", 1, "corresponding", "corresponding", "unchanged"],
      ["tool", 0, "version-mismatch", "version-mismatch", "unchanged"],
      ["tool", 1, "corresponding", "corresponding", "unchanged"],
    ],
    [
      ["skill", 0, "version-mismatch", "corresponding", "version-returned"],
      ["skill", 1, "corresponding", "corresponding", "unchanged"],
      ["tool", 0, "version-mismatch", "corresponding", "version-returned"],
      ["tool", 1, "corresponding", "corresponding", "unchanged"],
    ],
  ];

  const expectedDecisionsByRevision = [
    [
      [
        "skill",
        `${REPO}/skills/alpha`,
        COMMIT_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "skill",
        `${REPO}/skills/beta`,
        COMMIT_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "tool",
        "server-one/check_links",
        FP_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "tool",
        "server-two/check_links",
        FP_TWO,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
    ],
    [
      [
        "skill",
        `${REPO}/skills/beta`,
        COMMIT_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "tool",
        "server-one/check_links",
        FP_B,
        "unverified",
        true,
        "Tool fingerprint evidence does not match the exact belt fingerprint.",
      ],
      [
        "tool",
        "server-two/check_links",
        FP_TWO,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
    ],
    [
      [
        "skill",
        `${REPO}/skills/alpha`,
        COMMIT_B,
        "unverified",
        true,
        "Skill commit evidence does not match the exact belt commit.",
      ],
      [
        "skill",
        `${REPO}/skills/beta`,
        COMMIT_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "tool",
        "server-one/check_links",
        FP_B,
        "unverified",
        true,
        "Tool fingerprint evidence does not match the exact belt fingerprint.",
      ],
      [
        "tool",
        "server-two/check_links",
        FP_TWO,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
    ],
    [
      [
        "tool",
        "server-two/check_links",
        FP_TWO,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "tool",
        "server-one/check_links",
        FP_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "skill",
        `${REPO}/skills/beta`,
        COMMIT_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
      [
        "skill",
        `${REPO}/skills/alpha`,
        COMMIT_A,
        "allowed",
        false,
        "The exact approved version matches.",
      ],
    ],
  ];

  for (const operation of ["download", "load"]) {
    const { skillFacts, toolFacts } = buildFactsFor(operation);
    const snapshot = structuredClone({ skillFacts, toolFacts });

    for (let step = 0; step < expectedTransitions.length; step += 1) {
      const previousBelt = { items: revisions[step].items };
      const currentBelt = { items: revisions[step + 1].items };

      const review = reviewApprovalFactReassignment({
        previousBelt,
        currentBelt,
        operation,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting: "never-ask",
        skillFacts,
        toolFacts,
      });

      assert.deepEqual(
        review.facts.map(({ kind, index, previous, current, change }) => [
          kind,
          index,
          previous.classification,
          current.classification,
          change,
        ]),
        expectedTransitions[step],
        `${operation} step ${step}: ${revisions[step].name} -> ${revisions[step + 1].name}`,
      );

      for (const entry of review.facts) {
        const sourceFact =
          entry.kind === "skill"
            ? skillFacts[entry.index]
            : toolFacts[entry.index];
        assert.equal(entry.previous.fact, sourceFact);
        assert.equal(entry.current.fact, sourceFact);
      }

      const independentPrev = reconcileMixedBeltFacts(
        independentRequest(previousBelt, operation, skillFacts, toolFacts),
      );
      const independentCurr = reconcileMixedBeltFacts(
        independentRequest(currentBelt, operation, skillFacts, toolFacts),
      );
      assert.deepEqual(review.previous, independentPrev);
      assert.deepEqual(review.current, independentCurr);
      assert.deepEqual(
        review.previous.decisions,
        decideMixedBelt(
          independentRequest(previousBelt, operation, skillFacts, toolFacts),
        ),
      );
      assert.deepEqual(
        review.current.decisions,
        decideMixedBelt(
          independentRequest(currentBelt, operation, skillFacts, toolFacts),
        ),
      );
      assert.deepEqual(
        decisionSummary(review.previous.decisions),
        expectedDecisionsByRevision[step],
      );
      assert.deepEqual(
        decisionSummary(review.current.decisions),
        expectedDecisionsByRevision[step + 1],
      );
    }

    assert.deepEqual({ skillFacts, toolFacts }, snapshot);
  }
});

test("keeps download and load evidence separate for namesake tools across servers", () => {
  const belt = {
    items: Object.freeze([
      skill("alpha", "skills/alpha", COMMIT_A),
      tool("server-one", "check_links", FP_A),
      tool("server-two", "check_links", FP_TWO),
    ]),
  };
  const downloadOnly = buildFactsFor("download");
  const loadOnly = buildFactsFor("load");

  const loadWithDownloadEvidence = reviewApprovalFactReassignment({
    previousBelt: belt,
    currentBelt: belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: downloadOnly.skillFacts.slice(0, 1),
    toolFacts: downloadOnly.toolFacts,
  });

  assert.deepEqual(
    loadWithDownloadEvidence.current.decisions.map(
      ({ itemId, outcome, requiresHumanApproval, reason }) => [
        itemId,
        outcome,
        requiresHumanApproval,
        reason,
      ],
    ),
    [
      [
        `${REPO}/skills/alpha`,
        "approval-required",
        true,
        "No valid approval evidence matches this operation and scope.",
      ],
      [
        "server-one/check_links",
        "approval-required",
        true,
        "No valid approval evidence matches this operation and scope.",
      ],
      [
        "server-two/check_links",
        "approval-required",
        true,
        "No valid approval evidence matches this operation and scope.",
      ],
    ],
  );
  assert.deepEqual(
    loadWithDownloadEvidence.current.decisions,
    decideMixedBelt(
      independentRequest(
        belt,
        "load",
        downloadOnly.skillFacts.slice(0, 1),
        downloadOnly.toolFacts,
      ),
    ),
  );

  const loadWithOwnEvidence = reviewApprovalFactReassignment({
    previousBelt: belt,
    currentBelt: belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: loadOnly.skillFacts.slice(0, 1),
    toolFacts: loadOnly.toolFacts,
  });

  assert.deepEqual(
    loadWithOwnEvidence.current.decisions.map(({ itemId, outcome }) => [
      itemId,
      outcome,
    ]),
    [
      [`${REPO}/skills/alpha`, "allowed"],
      ["server-one/check_links", "allowed"],
      ["server-two/check_links", "allowed"],
    ],
  );
});

test("compares missing evidence and failed scans independently across both servers", () => {
  const previousBelt = {
    items: Object.freeze([
      skill("alpha", "skills/alpha", COMMIT_A),
      tool("server-one", "check_links", FP_A),
      tool("server-two", "check_links", FP_TWO),
    ]),
  };
  const currentBelt = {
    items: Object.freeze([
      skill("alpha", "skills/alpha", COMMIT_B),
      tool("server-one", "check_links", FP_B),
      tool("server-two", "check_links", FP_TWO),
    ]),
  };

  for (const operation of ["download", "load"]) {
    const missingSkillEvidence = Object.freeze([
      skillFact("skills/alpha", COMMIT_B, operation, "passed", false),
    ]);
    const failedToolAndHealthyNamesake = Object.freeze([
      toolFact("server-one", "check_links", FP_B, operation, "failed"),
      toolFact("server-two", "check_links", FP_TWO, operation, "passed"),
    ]);

    const review = reviewApprovalFactReassignment({
      previousBelt,
      currentBelt,
      operation,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      skillFacts: missingSkillEvidence,
      toolFacts: failedToolAndHealthyNamesake,
    });

    assert.deepEqual(
      review.facts.map(({ kind, index, previous, current, change }) => [
        kind,
        index,
        previous.classification,
        current.classification,
        change,
      ]),
      [
        ["skill", 0, "version-mismatch", "corresponding", "version-returned"],
        ["tool", 0, "version-mismatch", "corresponding", "version-returned"],
        ["tool", 1, "corresponding", "corresponding", "unchanged"],
      ],
    );

    const independentPrev = decideMixedBelt(
      independentRequest(
        previousBelt,
        operation,
        missingSkillEvidence,
        failedToolAndHealthyNamesake,
      ),
    );
    const independentCurr = decideMixedBelt(
      independentRequest(
        currentBelt,
        operation,
        missingSkillEvidence,
        failedToolAndHealthyNamesake,
      ),
    );
    assert.deepEqual(review.previous.decisions, independentPrev);
    assert.deepEqual(review.current.decisions, independentCurr);

    assert.deepEqual(
      review.current.decisions.map(
        ({ itemId, outcome, requiresHumanApproval, reason }) => [
          itemId,
          outcome,
          requiresHumanApproval,
          reason,
        ],
      ),
      [
        [
          `${REPO}/skills/alpha`,
          "approval-required",
          true,
          "No valid approval evidence matches this operation and scope.",
        ],
        [
          "server-one/check_links",
          "paused",
          true,
          "The security scan failed; the item is paused.",
        ],
        [
          "server-two/check_links",
          "allowed",
          false,
          "The exact approved version matches.",
        ],
      ],
    );
  }
});
