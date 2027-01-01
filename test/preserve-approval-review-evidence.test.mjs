import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { reviewApprovalFactReassignment } from "../packages/core/src/approval-fact-reassignment-review.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_C = "2123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

const REPO = "github.com/example-org/sample-skills";
const SERVER_ONE = "server-one";
const SERVER_TWO = "server-two";

function skill(path, commit = COMMIT_A, repo = REPO) {
  return { kind: "skill", name: path, repo, path, commit };
}

function tool(server, name, fingerprint = FP_A) {
  return { kind: "tool", server, tools: [{ name, fingerprint }] };
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeEvidence({
  scope = "belt",
  scopeId = "belt:demo",
  setting = "never-ask",
  operations = ["search", "download", "load", "unload"],
  itemId,
  approvedVersion,
  observedVersions,
  valid = true,
} = {}) {
  return {
    valid,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined
      ? {}
      : { observedVersions: observedVersions.map((entry) => ({ ...entry })) }),
  };
}

test("mixed revision review detaches supplied facts and nested evidence across mutation and reuse", () => {
  const previousBelt = {
    items: [
      skill("kept", COMMIT_A),
      skill("removed", COMMIT_A),
      tool(SERVER_ONE, "lint", FP_A),
      tool(SERVER_ONE, "scan", FP_A),
    ],
  };
  const currentBelt = {
    items: [
      skill("kept", COMMIT_B),
      skill("added", COMMIT_C),
      tool(SERVER_ONE, "lint", FP_B),
      tool(SERVER_TWO, "scan", FP_A),
    ],
  };

  const skillFacts = [
    {
      repo: REPO,
      path: "kept",
      commit: COMMIT_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${REPO}/kept`,
        approvedVersion: COMMIT_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${REPO}/kept`, version: COMMIT_A }],
      }),
    },
    {
      repo: REPO,
      path: "removed",
      commit: COMMIT_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${REPO}/removed`,
        approvedVersion: COMMIT_A,
        operations: ["download", "load"],
        observedVersions: [{ itemId: `${REPO}/removed`, version: COMMIT_A }],
      }),
    },
  ];
  const toolFacts = [
    {
      server: SERVER_ONE,
      name: "lint",
      fingerprint: FP_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${SERVER_ONE}/lint`,
        approvedVersion: FP_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${SERVER_ONE}/lint`, version: FP_A }],
      }),
    },
    {
      server: SERVER_ONE,
      name: "scan",
      fingerprint: FP_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${SERVER_ONE}/scan`,
        approvedVersion: FP_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${SERVER_ONE}/scan`, version: FP_A }],
      }),
    },
  ];

  const first = reviewApprovalFactReassignment({
    previousBelt,
    currentBelt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts,
    toolFacts,
  });

  const snapshotBeforeMutation = cloneJson({
    previousOrphans: first.previous.orphanFacts,
    previousMismatches: first.previous.versionMismatches,
    currentOrphans: first.current.orphanFacts,
    currentMismatches: first.current.versionMismatches,
    facts: first.facts,
  });

  // Confirm caller owns different references and returned snapshots are frozen.
  assert.notEqual(first.facts[0].previous.fact, skillFacts[0]);
  assert.notEqual(first.facts[0].current.fact, skillFacts[0]);
  assert.notEqual(
    first.facts[0].previous.fact.evidence,
    skillFacts[0].evidence,
  );
  assert.notEqual(
    first.facts[0].previous.fact.evidence.operations,
    skillFacts[0].evidence.operations,
  );
  assert.notEqual(
    first.facts[0].previous.fact.evidence.observedVersions,
    skillFacts[0].evidence.observedVersions,
  );
  assert.notEqual(
    first.facts[0].previous.fact.evidence.observedVersions[0],
    skillFacts[0].evidence.observedVersions[0],
  );
  assert.throws(() => {
    first.facts[0].previous.fact.commit = COMMIT_C;
  }, TypeError);
  assert.throws(() => {
    first.facts[0].previous.fact.evidence.operations.push("unload");
  }, TypeError);
  assert.throws(() => {
    first.facts[0].previous.fact.evidence.observedVersions[0].version =
      COMMIT_C;
  }, TypeError);

  // Mutate the caller-supplied facts and every nested structure.
  skillFacts[0].commit = COMMIT_B;
  skillFacts[0].evidence.approvedVersion = COMMIT_B;
  skillFacts[0].evidence.operations.push("unload");
  skillFacts[0].evidence.observedVersions[0].version = COMMIT_B;
  skillFacts[0].evidence.observedVersions.push({
    itemId: `${REPO}/extra`,
    version: COMMIT_C,
  });
  skillFacts[1].path = "added";
  skillFacts[1].commit = COMMIT_C;
  skillFacts[1].scan = "failed";

  toolFacts[0].fingerprint = FP_B;
  toolFacts[0].evidence.approvedVersion = FP_B;
  toolFacts[0].evidence.operations.splice(0, 1, "unload");
  toolFacts[0].evidence.observedVersions[0].version = FP_B;
  toolFacts[1].server = SERVER_TWO;
  toolFacts[1].evidence.itemId = `${SERVER_TWO}/scan`;

  const second = reviewApprovalFactReassignment({
    previousBelt,
    currentBelt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts,
    toolFacts,
  });

  // Earlier review must retain its original pins, identities, evidence, and classifications.
  assert.deepEqual(
    cloneJson({
      previousOrphans: first.previous.orphanFacts,
      previousMismatches: first.previous.versionMismatches,
      currentOrphans: first.current.orphanFacts,
      currentMismatches: first.current.versionMismatches,
      facts: first.facts,
    }),
    snapshotBeforeMutation,
  );
  assert.deepEqual(
    first.facts.map(({ kind, index, previous, current, change }) => [
      kind,
      index,
      previous.classification,
      current.classification,
      change,
    ]),
    [
      ["skill", 0, "corresponding", "version-mismatch", "version-changed"],
      ["skill", 1, "corresponding", "orphan", "member-left"],
      ["tool", 0, "corresponding", "version-mismatch", "version-changed"],
      ["tool", 1, "corresponding", "orphan", "member-left"],
    ],
  );
  assert.deepEqual(
    second.facts.map(({ kind, index, previous, current, change }) => [
      kind,
      index,
      previous.classification,
      current.classification,
      change,
    ]),
    [
      ["skill", 0, "version-mismatch", "corresponding", "version-returned"],
      ["skill", 1, "orphan", "corresponding", "member-returned"],
      ["tool", 0, "version-mismatch", "corresponding", "version-returned"],
      ["tool", 1, "orphan", "corresponding", "member-returned"],
    ],
  );
});

test("reconciliation detaches nested evidence and keeps original positions and identity checks", () => {
  const belt = {
    items: [skill("kept", COMMIT_B), tool(SERVER_ONE, "lint", FP_B)],
  };
  const skillFacts = [
    {
      repo: REPO,
      path: "missing",
      commit: COMMIT_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${REPO}/missing`,
        approvedVersion: COMMIT_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${REPO}/missing`, version: COMMIT_A }],
      }),
    },
    {
      repo: REPO,
      path: "kept",
      commit: COMMIT_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${REPO}/kept`,
        approvedVersion: COMMIT_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${REPO}/kept`, version: COMMIT_A }],
      }),
    },
  ];
  const toolFacts = [
    {
      server: SERVER_TWO,
      name: "lint",
      fingerprint: FP_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${SERVER_TWO}/lint`,
        approvedVersion: FP_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${SERVER_TWO}/lint`, version: FP_A }],
      }),
    },
    {
      server: SERVER_ONE,
      name: "lint",
      fingerprint: FP_A,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        itemId: `${SERVER_ONE}/lint`,
        approvedVersion: FP_A,
        operations: ["load"],
        observedVersions: [{ itemId: `${SERVER_ONE}/lint`, version: FP_A }],
      }),
    },
  ];

  const reconciled = reconcileMixedBeltFacts({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts,
    toolFacts,
  });

  const before = cloneJson({
    orphanFacts: reconciled.orphanFacts,
    versionMismatches: reconciled.versionMismatches,
  });

  skillFacts[0].path = "kept";
  skillFacts[0].evidence.operations.push("search");
  skillFacts[0].evidence.observedVersions[0].version = COMMIT_B;
  skillFacts[1].commit = COMMIT_B;
  toolFacts[0].server = SERVER_ONE;
  toolFacts[0].evidence.operations.push("search");
  toolFacts[1].fingerprint = FP_B;
  toolFacts[1].evidence.observedVersions[0].version = FP_B;

  assert.deepEqual(
    cloneJson({
      orphanFacts: reconciled.orphanFacts,
      versionMismatches: reconciled.versionMismatches,
    }),
    before,
  );
  assert.deepEqual(
    reconciled.orphanFacts.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 0],
      ["tool", 0],
    ],
  );
  assert.deepEqual(
    reconciled.versionMismatches.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 1],
      ["tool", 1],
    ],
  );
});

test("all four operations match direct rules across allowed, missing evidence, ambiguity, and paused loads", () => {
  const operations = ["search", "download", "load", "unload"];
  const belt = {
    items: [skill("ok", COMMIT_A), tool(SERVER_ONE, "run", FP_A)],
  };

  for (const operation of operations) {
    const validSkillEvidence = makeEvidence({
      itemId: `${REPO}/ok`,
      approvedVersion: COMMIT_A,
      operations: [operation],
    });
    const validToolEvidence = makeEvidence({
      itemId: `${SERVER_ONE}/run`,
      approvedVersion: FP_A,
      operations: [operation],
    });
    const request = {
      belt,
      operation,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "never-ask",
      evidence: makeEvidence({ operations: [operation] }),
      skillFacts: [
        {
          repo: REPO,
          path: "ok",
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
          evidence: validSkillEvidence,
        },
      ],
      toolFacts: [
        {
          server: SERVER_ONE,
          name: "run",
          fingerprint: FP_A,
          isNewItem: false,
          scan: "passed",
          evidence: validToolEvidence,
        },
      ],
    };

    const reconciled = reconcileMixedBeltFacts(request);
    assert.deepEqual(reconciled.decisions, decideMixedBelt(request));
    assert.deepEqual(
      reconciled.decisions[0].outcome,
      decideApproval({
        operation,
        scope: "belt",
        scopeId: "belt:demo",
        setting: "never-ask",
        itemId: `${REPO}/ok`,
        currentVersion: COMMIT_A,
        isNewItem: false,
        scan: "passed",
        evidence: validSkillEvidence,
      }).outcome,
    );
    assert.deepEqual(
      reconciled.decisions[1].outcome,
      decideApproval({
        operation,
        scope: "belt",
        scopeId: "belt:demo",
        setting: "never-ask",
        itemId: `${SERVER_ONE}/run`,
        currentVersion: FP_A,
        isNewItem: false,
        scan: "passed",
        evidence: validToolEvidence,
      }).outcome,
    );

    const reviewResult = reviewApprovalFactReassignment({
      ...request,
      previousBelt: belt,
      currentBelt: belt,
    });
    assert.deepEqual(reviewResult.current.decisions, decideMixedBelt(request));

    // Missing evidence case.
    const missingRequest = {
      ...request,
      evidence: undefined,
      skillFacts: [
        {
          repo: REPO,
          path: "ok",
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
        },
      ],
      toolFacts: [
        {
          server: SERVER_ONE,
          name: "run",
          fingerprint: FP_A,
          isNewItem: false,
          scan: "passed",
        },
      ],
    };
    const missingReconciled = reconcileMixedBeltFacts(missingRequest);
    assert.deepEqual(
      missingReconciled.decisions,
      decideMixedBelt(missingRequest),
    );
    assert.equal(missingReconciled.decisions[0].outcome, "approval-required");
    assert.equal(missingReconciled.decisions[1].outcome, "approval-required");

    // Ambiguity case: duplicate observedVersions entries for the same itemId.
    const ambiguousEvidence = makeEvidence({
      itemId: `${REPO}/ok`,
      approvedVersion: COMMIT_A,
      operations: [operation],
      observedVersions: [
        { itemId: `${REPO}/ok`, version: COMMIT_A },
        { itemId: `${REPO}/ok`, version: COMMIT_B },
      ],
    });
    const ambiguousToolEvidence = makeEvidence({
      itemId: `${SERVER_ONE}/run`,
      approvedVersion: FP_A,
      operations: [operation],
      observedVersions: [
        { itemId: `${SERVER_ONE}/run`, version: FP_A },
        { itemId: `${SERVER_ONE}/run`, version: FP_B },
      ],
    });
    const ambiguousRequest = {
      ...request,
      skillFacts: [{ ...request.skillFacts[0], evidence: ambiguousEvidence }],
      toolFacts: [{ ...request.toolFacts[0], evidence: ambiguousToolEvidence }],
    };
    const ambiguousReconciled = reconcileMixedBeltFacts(ambiguousRequest);
    assert.deepEqual(
      ambiguousReconciled.decisions,
      decideMixedBelt(ambiguousRequest),
    );
    assert.equal(
      ambiguousReconciled.decisions[0].outcome,
      decideApproval({
        operation,
        scope: "belt",
        scopeId: "belt:demo",
        setting: "never-ask",
        itemId: `${REPO}/ok`,
        currentVersion: COMMIT_A,
        isNewItem: false,
        scan: "passed",
        evidence: ambiguousEvidence,
      }).outcome,
    );
    assert.equal(
      ambiguousReconciled.decisions[1].outcome,
      decideApproval({
        operation,
        scope: "belt",
        scopeId: "belt:demo",
        setting: "never-ask",
        itemId: `${SERVER_ONE}/run`,
        currentVersion: FP_A,
        isNewItem: false,
        scan: "passed",
        evidence: ambiguousToolEvidence,
      }).outcome,
    );
  }

  // Paused load case.
  const pausedRequest = {
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    skillFacts: [
      {
        repo: REPO,
        path: "ok",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "failed",
        evidence: makeEvidence({
          itemId: `${REPO}/ok`,
          approvedVersion: COMMIT_A,
          operations: ["load"],
        }),
      },
    ],
    toolFacts: [
      {
        server: SERVER_ONE,
        name: "run",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "failed",
        evidence: makeEvidence({
          itemId: `${SERVER_ONE}/run`,
          approvedVersion: FP_A,
          operations: ["load"],
        }),
      },
    ],
  };
  const pausedReconciled = reconcileMixedBeltFacts(pausedRequest);
  assert.deepEqual(pausedReconciled.decisions, decideMixedBelt(pausedRequest));
  assert.deepEqual(
    pausedReconciled.decisions.map(({ outcome }) => outcome),
    ["paused", "paused"],
  );
  assert.equal(
    pausedReconciled.decisions[0].outcome,
    decideApproval({
      operation: "load",
      scope: "belt",
      scopeId: "belt:demo",
      setting: "never-ask",
      itemId: `${REPO}/ok`,
      currentVersion: COMMIT_A,
      isNewItem: false,
      scan: "failed",
      evidence: pausedRequest.skillFacts[0].evidence,
    }).outcome,
  );
});
