import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_A1 = "1111111111111111111111111111111111111111";
const COMMIT_A2 = "2222222222222222222222222222222222222222";
const COMMIT_B1 = "3333333333333333333333333333333333333333";

const FP_A1 =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_A2 =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_B1 =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const FP_B2 =
  "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

function makeSkillItem(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function makeToolServer(server, pkg, tools) {
  return { kind: "tool", server, package: pkg, tools };
}

function makeNeverAskEvidence(scopeId, operations, observedVersions) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "never-ask",
    operations,
    observedVersions,
  };
}

function makeOneTimeEvidence(scopeId, itemId, approvedVersion, operations) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "one-time",
    itemId,
    approvedVersion,
    operations,
  };
}

function assertFrozenDecisionList(list) {
  assert.equal(Object.isFrozen(list), true);
  for (const entry of list) {
    assert.equal(Object.isFrozen(entry), true);
  }
}

test("decideApproval retains snapshot across observedVersions, operations, missing evidence, ambiguous history, and one-time version change", () => {
  // Generation 1: never-ask matching observed version -> allowed.
  const observedVersions = [
    { itemId: "skill:alpha", version: COMMIT_A1 },
    { itemId: "skill:other", version: COMMIT_B1 },
  ];
  const operations = ["download", "load"];
  const evidence = makeNeverAskEvidence(
    "belt:retention",
    operations,
    observedVersions,
  );
  const facts = {
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "never-ask",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A1,
    isNewItem: false,
    scan: "passed",
    evidence,
  };

  const first = decideApproval(facts);
  const firstSnapshot = structuredClone(first);
  assert.equal(Object.isFrozen(first), true);
  assert.deepEqual(first, {
    outcome: "allowed",
    reason: "The exact approved version matches.",
    requiresHumanApproval: false,
  });

  // Mutate caller working data: reorder and duplicate observedVersions (ambiguous history).
  observedVersions.reverse();
  observedVersions.push({ itemId: "skill:alpha", version: COMMIT_A2 });
  const ambiguous = decideApproval(facts);
  const ambiguousSnapshot = structuredClone(ambiguous);
  assert.deepEqual(ambiguous, {
    outcome: "unverified",
    reason: "Observed item versions are ambiguous.",
    requiresHumanApproval: true,
  });

  // Mutate caller working data: remove load from operations.
  operations.splice(0, operations.length, "search");
  const missingOp = decideApproval(facts);
  const missingOpSnapshot = structuredClone(missingOp);
  assert.deepEqual(missingOp, {
    outcome: "approval-required",
    reason: "No valid approval evidence matches this operation and scope.",
    requiresHumanApproval: true,
  });

  // Separate missing evidence case.
  const missingEvidence = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "one-time",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A1,
    isNewItem: false,
    scan: "passed",
  });

  // Separate changed version under one-time approval case.
  const oneTimeOps = ["load"];
  const oneTimeEvidence = makeOneTimeEvidence(
    "belt:retention",
    "skill:alpha",
    COMMIT_A1,
    oneTimeOps,
  );
  const oneTimeFacts = {
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "one-time",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A1,
    isNewItem: false,
    scan: "passed",
    evidence: oneTimeEvidence,
  };
  const oneTimeFirst = decideApproval(oneTimeFacts);
  const oneTimeFirstSnapshot = structuredClone(oneTimeFirst);
  oneTimeFacts.currentVersion = COMMIT_A2;
  const oneTimeChanged = decideApproval(oneTimeFacts);
  const oneTimeChangedSnapshot = structuredClone(oneTimeChanged);

  // Fresh independent inputs reproduce each generation accurately.
  const freshFirst = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "never-ask",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A1,
    isNewItem: false,
    scan: "passed",
    evidence: makeNeverAskEvidence(
      "belt:retention",
      ["download", "load"],
      [
        { itemId: "skill:alpha", version: COMMIT_A1 },
        { itemId: "skill:other", version: COMMIT_B1 },
      ],
    ),
  });
  const freshAmbiguous = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "never-ask",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A1,
    isNewItem: false,
    scan: "passed",
    evidence: makeNeverAskEvidence(
      "belt:retention",
      ["download", "load"],
      [
        { itemId: "skill:other", version: COMMIT_B1 },
        { itemId: "skill:alpha", version: COMMIT_A1 },
        { itemId: "skill:alpha", version: COMMIT_A2 },
      ],
    ),
  });
  const freshMissingOp = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "never-ask",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A1,
    isNewItem: false,
    scan: "passed",
    evidence: makeNeverAskEvidence(
      "belt:retention",
      ["search"],
      [
        { itemId: "skill:other", version: COMMIT_B1 },
        { itemId: "skill:alpha", version: COMMIT_A1 },
        { itemId: "skill:alpha", version: COMMIT_A2 },
      ],
    ),
  });
  const freshOneTimeChanged = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:retention",
    setting: "one-time",
    itemId: "skill:alpha",
    currentVersion: COMMIT_A2,
    isNewItem: false,
    scan: "passed",
    evidence: makeOneTimeEvidence("belt:retention", "skill:alpha", COMMIT_A1, [
      "load",
    ]),
  });

  // Earlier captured snapshots remain intact.
  assert.deepEqual(first, firstSnapshot);
  assert.deepEqual(first, freshFirst);
  assert.deepEqual(ambiguous, ambiguousSnapshot);
  assert.deepEqual(ambiguous, freshAmbiguous);
  assert.deepEqual(missingOp, missingOpSnapshot);
  assert.deepEqual(missingOp, freshMissingOp);
  assert.deepEqual(missingEvidence, {
    outcome: "approval-required",
    reason: "No valid approval evidence matches this operation and scope.",
    requiresHumanApproval: true,
  });
  assert.deepEqual(oneTimeFirst, oneTimeFirstSnapshot);
  assert.equal(oneTimeFirst.outcome, "allowed");
  assert.equal(oneTimeFirst.requiresHumanApproval, false);
  assert.deepEqual(oneTimeChanged, oneTimeChangedSnapshot);
  assert.deepEqual(oneTimeChanged, freshOneTimeChanged);
  assert.deepEqual(oneTimeChanged, {
    outcome: "approval-required",
    reason: "This version differs from the exact approved version.",
    requiresHumanApproval: true,
  });

  assert.throws(() => {
    first.outcome = "paused";
  }, TypeError);
});

test("decideNamedTools retains earlier identities, reasons, and human review flags when caller mutates item order, observed versions, and operation list", () => {
  const observedVersions = [
    { itemId: "srv-a/read", version: FP_A1 },
    { itemId: "srv-b/write", version: FP_B1 },
  ];
  const sharedOperations = ["download", "load"];
  const sharedEvidence = makeNeverAskEvidence(
    "belt:tools-retention",
    sharedOperations,
    observedVersions,
  );
  const oneTimeToolEvidence = makeOneTimeEvidence(
    "belt:tools-retention",
    "srv-c/deploy",
    FP_B1,
    ["load"],
  );
  const belt = {
    items: [
      makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
        { name: "read", fingerprint: FP_A1 },
        { name: "missing", fingerprint: FP_A1 },
      ]),
      makeToolServer("srv-b", "npm:@example/srv-b@1.0.0", [
        { name: "write", fingerprint: FP_B1 },
      ]),
      makeToolServer("srv-c", "npm:@example/srv-c@1.0.0", [
        { name: "deploy", fingerprint: FP_B1 },
      ]),
    ],
  };
  const toolFacts = [
    { server: "srv-a", name: "read", isNewItem: false, scan: "passed" },
    { server: "srv-b", name: "write", isNewItem: false, scan: "passed" },
    {
      server: "srv-c",
      name: "deploy",
      isNewItem: false,
      scan: "passed",
      evidence: oneTimeToolEvidence,
    },
  ];
  const input = {
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:tools-retention",
    setting: "never-ask",
    evidence: sharedEvidence,
    toolFacts,
  };

  const first = decideNamedTools(input);
  const firstSnapshot = structuredClone(first);
  assertFrozenDecisionList(first);
  assert.deepEqual(
    first.map((entry) => ({
      itemId: entry.itemId,
      outcome: entry.outcome,
      requiresHumanApproval: entry.requiresHumanApproval,
    })),
    [
      {
        itemId: "srv-a/read",
        outcome: "allowed",
        requiresHumanApproval: false,
      },
      {
        itemId: "srv-a/missing",
        outcome: "unverified",
        requiresHumanApproval: true,
      },
      {
        itemId: "srv-b/write",
        outcome: "allowed",
        requiresHumanApproval: false,
      },
      {
        itemId: "srv-c/deploy",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
    ],
  );

  // Mutate caller working data for a new belt revision:
  // 1) Reorder servers and tools
  belt.items.reverse();
  belt.items[2].tools.reverse();
  // 2) Create ambiguous history for srv-a/read and change observed version for srv-b/write
  observedVersions.reverse();
  observedVersions.push({ itemId: "srv-a/read", version: FP_A2 });
  observedVersions[0].version = FP_B2;
  // 3) Update shared operation list to drop "load"
  sharedOperations.splice(0, sharedOperations.length, "search");
  // 4) Change toolFacts order
  toolFacts.reverse();

  const second = decideNamedTools(input);
  const secondSnapshot = structuredClone(second);
  assertFrozenDecisionList(second);

  // Compare generation 1 against a separate fresh input.
  const freshFirst = decideNamedTools({
    belt: {
      items: [
        makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
          { name: "read", fingerprint: FP_A1 },
          { name: "missing", fingerprint: FP_A1 },
        ]),
        makeToolServer("srv-b", "npm:@example/srv-b@1.0.0", [
          { name: "write", fingerprint: FP_B1 },
        ]),
        makeToolServer("srv-c", "npm:@example/srv-c@1.0.0", [
          { name: "deploy", fingerprint: FP_B1 },
        ]),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:tools-retention",
    setting: "never-ask",
    evidence: makeNeverAskEvidence(
      "belt:tools-retention",
      ["download", "load"],
      [
        { itemId: "srv-a/read", version: FP_A1 },
        { itemId: "srv-b/write", version: FP_B1 },
      ],
    ),
    toolFacts: [
      { server: "srv-a", name: "read", isNewItem: false, scan: "passed" },
      { server: "srv-b", name: "write", isNewItem: false, scan: "passed" },
      {
        server: "srv-c",
        name: "deploy",
        isNewItem: false,
        scan: "passed",
        evidence: makeOneTimeEvidence(
          "belt:tools-retention",
          "srv-c/deploy",
          FP_B1,
          ["load"],
        ),
      },
    ],
  });

  // Compare generation 2 against a separate fresh input matching the mutated data.
  const freshSecond = decideNamedTools({
    belt: {
      items: [
        makeToolServer("srv-c", "npm:@example/srv-c@1.0.0", [
          { name: "deploy", fingerprint: FP_B1 },
        ]),
        makeToolServer("srv-b", "npm:@example/srv-b@1.0.0", [
          { name: "write", fingerprint: FP_B1 },
        ]),
        makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
          { name: "missing", fingerprint: FP_A1 },
          { name: "read", fingerprint: FP_A1 },
        ]),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:tools-retention",
    setting: "never-ask",
    evidence: makeNeverAskEvidence(
      "belt:tools-retention",
      ["search"],
      [
        { itemId: "srv-b/write", version: FP_B2 },
        { itemId: "srv-a/read", version: FP_A1 },
        { itemId: "srv-a/read", version: FP_A2 },
      ],
    ),
    toolFacts: [
      {
        server: "srv-c",
        name: "deploy",
        isNewItem: false,
        scan: "passed",
        evidence: makeOneTimeEvidence(
          "belt:tools-retention",
          "srv-c/deploy",
          FP_B1,
          ["load"],
        ),
      },
      { server: "srv-b", name: "write", isNewItem: false, scan: "passed" },
      { server: "srv-a", name: "read", isNewItem: false, scan: "passed" },
    ],
  });

  assert.deepEqual(first, firstSnapshot);
  assert.deepEqual(first, freshFirst);
  assert.deepEqual(second, secondSnapshot);
  assert.deepEqual(second, freshSecond);
  assert.deepEqual(
    second.map((entry) => ({
      itemId: entry.itemId,
      outcome: entry.outcome,
      requiresHumanApproval: entry.requiresHumanApproval,
    })),
    [
      {
        itemId: "srv-c/deploy",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
      {
        itemId: "srv-b/write",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
      {
        itemId: "srv-a/missing",
        outcome: "unverified",
        requiresHumanApproval: true,
      },
      {
        itemId: "srv-a/read",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
    ],
  );
  assert.throws(() => {
    first[0].reason = "overwritten";
  }, TypeError);
});

test("decideMixedBelt retains earlier historical snapshot across item order, observed version, operation list, missing evidence, ambiguous history, and one-time update", () => {
  const skillAId = "github.com/example-org/skills/skills/alpha";
  const observedVersions = [
    { itemId: skillAId, version: COMMIT_A1 },
    { itemId: "srv-a/read", version: FP_A1 },
  ];
  const operations = ["download", "load"];
  const sharedEvidence = makeNeverAskEvidence(
    "belt:mixed-retention",
    operations,
    observedVersions,
  );
  const belt = {
    items: [
      makeSkillItem(
        "alpha",
        "github.com/example-org/skills",
        "skills/alpha",
        COMMIT_A1,
      ),
      makeSkillItem(
        "missing-skill",
        "github.com/example-org/skills",
        "skills/missing",
        COMMIT_B1,
      ),
      makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
        { name: "read", fingerprint: FP_A1 },
      ]),
    ],
  };
  const skillFacts = [
    {
      repo: "github.com/example-org/skills",
      path: "skills/alpha",
      commit: COMMIT_A1,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const toolFacts = [
    {
      server: "srv-a",
      name: "read",
      fingerprint: FP_A1,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const input = {
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:mixed-retention",
    setting: "never-ask",
    evidence: sharedEvidence,
    skillFacts,
    toolFacts,
  };

  // Generation 1: never-ask mixed belt.
  const first = decideMixedBelt(input);
  const firstSnapshot = structuredClone(first);
  assertFrozenDecisionList(first);
  assert.deepEqual(
    first.map((entry) => ({
      kind: entry.kind,
      itemId: entry.itemId,
      version: entry.version,
      outcome: entry.outcome,
      requiresHumanApproval: entry.requiresHumanApproval,
    })),
    [
      {
        kind: "skill",
        itemId: skillAId,
        version: COMMIT_A1,
        outcome: "allowed",
        requiresHumanApproval: false,
      },
      {
        kind: "skill",
        itemId: "github.com/example-org/skills/skills/missing",
        version: COMMIT_B1,
        outcome: "unverified",
        requiresHumanApproval: true,
      },
      {
        kind: "tool",
        itemId: "srv-a/read",
        version: FP_A1,
        outcome: "allowed",
        requiresHumanApproval: false,
      },
    ],
  );

  // Generation 2: mutate caller item order, observed versions (changed + ambiguous), and keep missing evidence.
  belt.items.reverse();
  observedVersions[0].version = COMMIT_A2;
  observedVersions.push({ itemId: "srv-a/read", version: FP_A2 });
  const second = decideMixedBelt(input);
  const secondSnapshot = structuredClone(second);
  assertFrozenDecisionList(second);

  // Generation 3: mutate operation list so load is no longer granted.
  operations.splice(0, operations.length, "search");
  const third = decideMixedBelt(input);
  const thirdSnapshot = structuredClone(third);
  assertFrozenDecisionList(third);

  // Separate one-time mixed belt revision where a previously approved skill updates commit.
  const oneTimeOps = ["load"];
  const oneTimeEvidence = makeOneTimeEvidence(
    "belt:mixed-one-time",
    skillAId,
    COMMIT_A1,
    oneTimeOps,
  );
  const oneTimeBelt = {
    items: [
      makeSkillItem(
        "alpha",
        "github.com/example-org/skills",
        "skills/alpha",
        COMMIT_A1,
      ),
    ],
  };
  const oneTimeSkillFacts = [
    {
      repo: "github.com/example-org/skills",
      path: "skills/alpha",
      commit: COMMIT_A1,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const oneTimeInput = {
    belt: oneTimeBelt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:mixed-one-time",
    setting: "one-time",
    evidence: oneTimeEvidence,
    skillFacts: oneTimeSkillFacts,
    toolFacts: [],
  };
  const oneTimeFirst = decideMixedBelt(oneTimeInput);
  const oneTimeFirstSnapshot = structuredClone(oneTimeFirst);
  assertFrozenDecisionList(oneTimeFirst);

  oneTimeBelt.items[0].commit = COMMIT_A2;
  oneTimeSkillFacts[0].commit = COMMIT_A2;
  const oneTimeSecond = decideMixedBelt(oneTimeInput);
  const oneTimeSecondSnapshot = structuredClone(oneTimeSecond);
  assertFrozenDecisionList(oneTimeSecond);

  // Separate fresh independent baselines for every generation.
  const freshFirst = decideMixedBelt({
    belt: {
      items: [
        makeSkillItem(
          "alpha",
          "github.com/example-org/skills",
          "skills/alpha",
          COMMIT_A1,
        ),
        makeSkillItem(
          "missing-skill",
          "github.com/example-org/skills",
          "skills/missing",
          COMMIT_B1,
        ),
        makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
          { name: "read", fingerprint: FP_A1 },
        ]),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:mixed-retention",
    setting: "never-ask",
    evidence: makeNeverAskEvidence(
      "belt:mixed-retention",
      ["download", "load"],
      [
        { itemId: skillAId, version: COMMIT_A1 },
        { itemId: "srv-a/read", version: FP_A1 },
      ],
    ),
    skillFacts: [
      {
        repo: "github.com/example-org/skills",
        path: "skills/alpha",
        commit: COMMIT_A1,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: "srv-a",
        name: "read",
        fingerprint: FP_A1,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  const freshSecond = decideMixedBelt({
    belt: {
      items: [
        makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
          { name: "read", fingerprint: FP_A1 },
        ]),
        makeSkillItem(
          "missing-skill",
          "github.com/example-org/skills",
          "skills/missing",
          COMMIT_B1,
        ),
        makeSkillItem(
          "alpha",
          "github.com/example-org/skills",
          "skills/alpha",
          COMMIT_A1,
        ),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:mixed-retention",
    setting: "never-ask",
    evidence: makeNeverAskEvidence(
      "belt:mixed-retention",
      ["download", "load"],
      [
        { itemId: skillAId, version: COMMIT_A2 },
        { itemId: "srv-a/read", version: FP_A1 },
        { itemId: "srv-a/read", version: FP_A2 },
      ],
    ),
    skillFacts: [
      {
        repo: "github.com/example-org/skills",
        path: "skills/alpha",
        commit: COMMIT_A1,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: "srv-a",
        name: "read",
        fingerprint: FP_A1,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  const freshThird = decideMixedBelt({
    belt: {
      items: [
        makeToolServer("srv-a", "npm:@example/srv-a@1.0.0", [
          { name: "read", fingerprint: FP_A1 },
        ]),
        makeSkillItem(
          "missing-skill",
          "github.com/example-org/skills",
          "skills/missing",
          COMMIT_B1,
        ),
        makeSkillItem(
          "alpha",
          "github.com/example-org/skills",
          "skills/alpha",
          COMMIT_A1,
        ),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:mixed-retention",
    setting: "never-ask",
    evidence: makeNeverAskEvidence(
      "belt:mixed-retention",
      ["search"],
      [
        { itemId: skillAId, version: COMMIT_A2 },
        { itemId: "srv-a/read", version: FP_A1 },
        { itemId: "srv-a/read", version: FP_A2 },
      ],
    ),
    skillFacts: [
      {
        repo: "github.com/example-org/skills",
        path: "skills/alpha",
        commit: COMMIT_A1,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: "srv-a",
        name: "read",
        fingerprint: FP_A1,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  const freshOneTimeSecond = decideMixedBelt({
    belt: {
      items: [
        makeSkillItem(
          "alpha",
          "github.com/example-org/skills",
          "skills/alpha",
          COMMIT_A2,
        ),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:mixed-one-time",
    setting: "one-time",
    evidence: makeOneTimeEvidence("belt:mixed-one-time", skillAId, COMMIT_A1, [
      "load",
    ]),
    skillFacts: [
      {
        repo: "github.com/example-org/skills",
        path: "skills/alpha",
        commit: COMMIT_A2,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [],
  });

  // Verify every generation matches both its snapshot and fresh baseline.
  assert.deepEqual(first, firstSnapshot);
  assert.deepEqual(first, freshFirst);
  assert.deepEqual(second, secondSnapshot);
  assert.deepEqual(second, freshSecond);
  assert.deepEqual(third, thirdSnapshot);
  assert.deepEqual(third, freshThird);

  assert.deepEqual(
    second.map((entry) => ({
      itemId: entry.itemId,
      outcome: entry.outcome,
      requiresHumanApproval: entry.requiresHumanApproval,
    })),
    [
      {
        itemId: "srv-a/read",
        outcome: "unverified",
        requiresHumanApproval: true,
      },
      {
        itemId: "github.com/example-org/skills/skills/missing",
        outcome: "unverified",
        requiresHumanApproval: true,
      },
      {
        itemId: skillAId,
        outcome: "soft-warning",
        requiresHumanApproval: false,
      },
    ],
  );
  assert.equal(second[0].reason, "Observed item versions are ambiguous.");
  assert.equal(
    second[1].reason,
    "Skill evidence is missing for this repository and path.",
  );
  assert.equal(
    second[2].reason,
    "The approved item changed; updates remain covered with a soft warning.",
  );

  assert.deepEqual(
    third.map((entry) => ({
      itemId: entry.itemId,
      outcome: entry.outcome,
      requiresHumanApproval: entry.requiresHumanApproval,
    })),
    [
      {
        itemId: "srv-a/read",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
      {
        itemId: "github.com/example-org/skills/skills/missing",
        outcome: "unverified",
        requiresHumanApproval: true,
      },
      {
        itemId: skillAId,
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
    ],
  );

  assert.deepEqual(oneTimeFirst, oneTimeFirstSnapshot);
  assert.equal(oneTimeFirst[0].outcome, "allowed");
  assert.equal(oneTimeFirst[0].requiresHumanApproval, false);
  assert.equal(oneTimeFirst[0].version, COMMIT_A1);

  assert.deepEqual(oneTimeSecond, oneTimeSecondSnapshot);
  assert.deepEqual(oneTimeSecond, freshOneTimeSecond);
  assert.equal(oneTimeSecond[0].outcome, "approval-required");
  assert.equal(oneTimeSecond[0].requiresHumanApproval, true);
  assert.equal(oneTimeSecond[0].version, COMMIT_A2);
  assert.equal(
    oneTimeSecond[0].reason,
    "This version differs from the exact approved version.",
  );

  assert.throws(() => {
    first.push(first[0]);
  }, TypeError);
  assert.throws(() => {
    first[0].requiresHumanApproval = true;
  }, TypeError);
});
