import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { summarizeApprovalReviewChanges } from "../packages/core/src/approval-review-change-summary.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const SKILL_REPO = "github.com/acme/skills";
const SKILL_ALPHA_PATH = "skills/alpha";
const SKILL_BETA_PATH = "skills/beta";
const SKILL_GAMMA_PATH = "skills/gamma";
const SKILL_ALPHA_ID = `${SKILL_REPO}/${SKILL_ALPHA_PATH}`;
const SKILL_BETA_ID = `${SKILL_REPO}/${SKILL_BETA_PATH}`;
const SKILL_GAMMA_ID = `${SKILL_REPO}/${SKILL_GAMMA_PATH}`;

const SERVER = "acme-tools";
const TOOL_READ_ID = `${SERVER}/read`;
const TOOL_WRITE_ID = `${SERVER}/write`;

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    operations: ["search", "download", "load", "unload"],
    itemId: SKILL_ALPHA_ID,
    approvedVersion: COMMIT_A,
    ...overrides,
  };
}

function makeSkill(name, path, commit = COMMIT_A, repo = SKILL_REPO) {
  return {
    kind: "skill",
    name,
    repo,
    path,
    commit,
  };
}

function makeToolServer(tools, server = SERVER) {
  return {
    kind: "tool",
    server,
    tools,
  };
}

function makeSkillFact(overrides = {}) {
  return {
    repo: SKILL_REPO,
    path: SKILL_ALPHA_PATH,
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function makeToolFact(overrides = {}) {
  return {
    server: SERVER,
    name: "read",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function indexSingle(decisions, keyFn) {
  const map = new Map();
  for (const decision of decisions) {
    const key = keyFn(decision);
    assert.equal(map.has(key), false, `Expected unique key: ${key}`);
    map.set(key, decision);
  }
  return map;
}

function decisionKey(decision) {
  return decision.kind === "skill"
    ? `skill\0${decision.repo}\0${decision.path}`
    : `tool\0${decision.server}\0${decision.name}`;
}

function assertNoBeltPermission(summary) {
  for (const forbidden of [
    "outcome",
    "allowed",
    "approved",
    "beltDecision",
    "overallOutcome",
    "requiresHumanApproval",
    "permission",
  ]) {
    assert.equal(
      Object.hasOwn(summary, forbidden),
      false,
      `Summary must not expose belt-level field ${forbidden}`,
    );
  }
}

function assertOutcomesAgree(summary, previous, next) {
  const prevByKey = indexSingle(previous, decisionKey);
  const nextByKey = indexSingle(next, decisionKey);

  for (const entry of summary.added) {
    const original = nextByKey.get(entry.key);
    assert.ok(original, `Missing original next decision for ${entry.key}`);
    assert.equal(entry.decision.outcome, original.outcome);
    assert.equal(
      entry.decision.requiresHumanApproval,
      original.requiresHumanApproval,
    );
    assert.equal(entry.decision.version, original.version);
    assert.equal(entry.decision.reason, original.reason);
  }

  for (const entry of summary.removed) {
    const original = prevByKey.get(entry.key);
    assert.ok(original, `Missing original previous decision for ${entry.key}`);
    assert.equal(entry.decision.outcome, original.outcome);
    assert.equal(
      entry.decision.requiresHumanApproval,
      original.requiresHumanApproval,
    );
    assert.equal(entry.decision.version, original.version);
    assert.equal(entry.decision.reason, original.reason);
  }

  for (const entry of [...summary.changed, ...summary.unchanged]) {
    const originalPrev = prevByKey.get(entry.key);
    const originalNext = nextByKey.get(entry.key);
    assert.ok(originalPrev, `Missing previous decision for ${entry.key}`);
    assert.ok(originalNext, `Missing next decision for ${entry.key}`);
    assert.equal(entry.previous.outcome, originalPrev.outcome);
    assert.equal(
      entry.previous.requiresHumanApproval,
      originalPrev.requiresHumanApproval,
    );
    assert.equal(entry.previous.version, originalPrev.version);
    assert.equal(entry.previous.reason, originalPrev.reason);
    assert.equal(entry.next.outcome, originalNext.outcome);
    assert.equal(
      entry.next.requiresHumanApproval,
      originalNext.requiresHumanApproval,
    );
    assert.equal(entry.next.version, originalNext.version);
    assert.equal(entry.next.reason, originalNext.reason);
  }
}

test("reordered identical members produce no additions, removals, or changes", () => {
  const skillAlpha = makeSkill("alpha", SKILL_ALPHA_PATH, COMMIT_A);
  const skillBeta = makeSkill("beta", SKILL_BETA_PATH, COMMIT_A);
  const toolRead = { name: "read", fingerprint: FP_A };
  const toolWrite = { name: "write", fingerprint: FP_B };

  const skillFacts = [
    makeSkillFact({
      path: SKILL_ALPHA_PATH,
      evidence: makeEvidence({
        itemId: SKILL_ALPHA_ID,
        approvedVersion: COMMIT_A,
      }),
    }),
    makeSkillFact({
      path: SKILL_BETA_PATH,
      evidence: makeEvidence({
        itemId: SKILL_BETA_ID,
        approvedVersion: COMMIT_A,
      }),
    }),
  ];
  const toolFacts = [
    makeToolFact({
      name: "read",
      fingerprint: FP_A,
      evidence: makeEvidence({
        itemId: TOOL_READ_ID,
        approvedVersion: FP_A,
      }),
    }),
    makeToolFact({
      name: "write",
      fingerprint: FP_B,
      evidence: makeEvidence({
        itemId: TOOL_WRITE_ID,
        approvedVersion: FP_B,
      }),
    }),
  ];

  const previous = decideMixedBelt({
    belt: {
      items: [skillAlpha, makeToolServer([toolRead, toolWrite]), skillBeta],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts,
    toolFacts,
  });

  const next = decideMixedBelt({
    belt: {
      items: [skillBeta, makeToolServer([toolWrite, toolRead]), skillAlpha],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [...skillFacts].reverse(),
    toolFacts: [...toolFacts].reverse(),
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);
  assertOutcomesAgree(summary, previous, next);

  assert.equal(summary.added.length, 0);
  assert.equal(summary.removed.length, 0);
  assert.equal(summary.changed.length, 0);
  assert.equal(summary.unresolved.length, 0);
  assert.equal(summary.unchanged.length, 4);
  assert.deepEqual(summary.counts, {
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 4,
    unresolved: 0,
    versionChanged: 0,
    outcomeChanged: 0,
    humanReviewChanged: 0,
    nameChanged: 0,
    requiresDifferentDecision: 0,
  });
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.unchanged), true);
  assert.equal(Object.isFrozen(summary.unchanged[0]), true);
  assert.equal(Object.isFrozen(summary.unchanged[0].previous), true);
  assert.equal(Object.isFrozen(summary.unchanged[0].next), true);
  assert.equal(Object.isFrozen(summary.counts), true);
});

test("renamed skill at the same repo and folder pairs instead of appearing as removed and added", () => {
  const previous = decideMixedBelt({
    belt: {
      items: [makeSkill("alpha-old", SKILL_ALPHA_PATH, COMMIT_A)],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
    ],
    toolFacts: [],
  });

  const next = decideMixedBelt({
    belt: {
      items: [makeSkill("alpha-renamed", SKILL_ALPHA_PATH, COMMIT_A)],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
    ],
    toolFacts: [],
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);
  assertOutcomesAgree(summary, previous, next);

  assert.equal(summary.added.length, 0);
  assert.equal(summary.removed.length, 0);
  assert.equal(summary.unresolved.length, 0);
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.changed.length, 1);

  const entry = summary.changed[0];
  assert.equal(entry.kind, "skill");
  assert.equal(entry.repo, SKILL_REPO);
  assert.equal(entry.path, SKILL_ALPHA_PATH);
  assert.equal(entry.previous.name, "alpha-old");
  assert.equal(entry.next.name, "alpha-renamed");
  assert.equal(entry.nameChanged, true);
  assert.equal(entry.versionChanged, false);
  assert.equal(entry.outcomeChanged, false);
  assert.equal(entry.humanReviewChanged, false);
  assert.equal(entry.requiresDifferentDecision, false);
  assert.deepEqual(entry.changes, ["name"]);
  assert.equal(summary.counts.nameChanged, 1);
  assert.equal(summary.counts.requiresDifferentDecision, 0);
});

test("unchanged versions with different operation evidence report outcome and human-review changes", () => {
  const belt = {
    items: [
      makeSkill("alpha", SKILL_ALPHA_PATH, COMMIT_A),
      makeToolServer([{ name: "read", fingerprint: FP_A }]),
    ],
  };

  const previous = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
          operations: ["download", "load"],
        }),
      }),
    ],
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
          operations: ["download"],
        }),
      }),
    ],
  });

  const next = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
          operations: ["download"],
        }),
      }),
    ],
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
          operations: ["download", "load"],
        }),
      }),
    ],
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);
  assertOutcomesAgree(summary, previous, next);

  assert.equal(summary.added.length, 0);
  assert.equal(summary.removed.length, 0);
  assert.equal(summary.unresolved.length, 0);
  assert.equal(summary.changed.length, 2);

  const skillChange = summary.changed.find((entry) => entry.kind === "skill");
  const toolChange = summary.changed.find((entry) => entry.kind === "tool");
  assert.ok(skillChange);
  assert.ok(toolChange);

  assert.equal(skillChange.versionChanged, false);
  assert.equal(skillChange.outcomeChanged, true);
  assert.equal(skillChange.humanReviewChanged, true);
  assert.equal(skillChange.requiresDifferentDecision, true);
  assert.equal(skillChange.previous.outcome, "allowed");
  assert.equal(skillChange.next.outcome, "approval-required");
  assert.equal(skillChange.previous.requiresHumanApproval, false);
  assert.equal(skillChange.next.requiresHumanApproval, true);
  assert.deepEqual(skillChange.changes, ["outcome", "human-review", "reason"]);

  assert.equal(toolChange.versionChanged, false);
  assert.equal(toolChange.outcomeChanged, true);
  assert.equal(toolChange.humanReviewChanged, true);
  assert.equal(toolChange.requiresDifferentDecision, true);
  assert.equal(toolChange.previous.outcome, "approval-required");
  assert.equal(toolChange.next.outcome, "allowed");
  assert.equal(toolChange.previous.requiresHumanApproval, true);
  assert.equal(toolChange.next.requiresHumanApproval, false);

  assert.equal(summary.counts.versionChanged, 0);
  assert.equal(summary.counts.outcomeChanged, 2);
  assert.equal(summary.counts.humanReviewChanged, 2);
  assert.equal(summary.counts.requiresDifferentDecision, 2);
});

test("updated tool under one-time-plus-updates reports version, outcome, and human-review status separately", () => {
  const previous = decideMixedBelt({
    belt: {
      items: [makeToolServer([{ name: "read", fingerprint: FP_A }])],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time-plus-updates",
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
        }),
      }),
    ],
    skillFacts: [],
  });

  const next = decideMixedBelt({
    belt: {
      items: [makeToolServer([{ name: "read", fingerprint: FP_B }])],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time-plus-updates",
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_B,
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
        }),
      }),
    ],
    skillFacts: [],
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);
  assertOutcomesAgree(summary, previous, next);

  assert.equal(summary.added.length, 0);
  assert.equal(summary.removed.length, 0);
  assert.equal(summary.changed.length, 1);
  assert.equal(summary.unresolved.length, 0);

  const toolChange = summary.changed[0];
  assert.equal(toolChange.kind, "tool");
  assert.equal(toolChange.server, SERVER);
  assert.equal(toolChange.previous.name, "read");
  assert.equal(toolChange.next.name, "read");
  assert.equal(toolChange.previous.version, FP_A);
  assert.equal(toolChange.next.version, FP_B);
  assert.equal(toolChange.previous.outcome, "allowed");
  assert.equal(toolChange.next.outcome, "soft-warning");
  assert.equal(toolChange.previous.requiresHumanApproval, false);
  assert.equal(toolChange.next.requiresHumanApproval, false);
  assert.equal(toolChange.versionChanged, true);
  assert.equal(toolChange.outcomeChanged, true);
  assert.equal(toolChange.humanReviewChanged, false);
  assert.equal(toolChange.requiresDifferentDecision, true);
  assert.deepEqual(toolChange.changes, ["version", "outcome", "reason"]);
});

test("additions and removals are reported separately from changed members", () => {
  const previous = decideMixedBelt({
    belt: {
      items: [
        makeSkill("alpha", SKILL_ALPHA_PATH, COMMIT_A),
        makeSkill("beta", SKILL_BETA_PATH, COMMIT_A),
        makeToolServer([{ name: "read", fingerprint: FP_A }]),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
      makeSkillFact({
        path: SKILL_BETA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_BETA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
    ],
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
        }),
      }),
    ],
  });

  const next = decideMixedBelt({
    belt: {
      items: [
        makeSkill("alpha", SKILL_ALPHA_PATH, COMMIT_B),
        makeSkill("gamma", SKILL_GAMMA_PATH, COMMIT_A),
        makeToolServer([
          { name: "read", fingerprint: FP_A },
          { name: "write", fingerprint: FP_B },
        ]),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_B,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
      makeSkillFact({
        path: SKILL_GAMMA_PATH,
        commit: COMMIT_A,
        isNewItem: true,
        evidence: makeEvidence({
          itemId: SKILL_GAMMA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
    ],
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
        }),
      }),
      makeToolFact({
        name: "write",
        fingerprint: FP_B,
        isNewItem: true,
      }),
    ],
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);
  assertOutcomesAgree(summary, previous, next);

  assert.deepEqual(
    summary.added.map((entry) => entry.itemId),
    [SKILL_GAMMA_ID, TOOL_WRITE_ID],
  );
  assert.deepEqual(
    summary.removed.map((entry) => entry.itemId),
    [SKILL_BETA_ID],
  );
  assert.deepEqual(
    summary.changed.map((entry) => entry.itemId),
    [SKILL_ALPHA_ID],
  );
  assert.deepEqual(
    summary.unchanged.map((entry) => entry.itemId),
    [TOOL_READ_ID],
  );
  assert.equal(summary.unresolved.length, 0);
  assert.deepEqual(summary.counts, {
    added: 2,
    removed: 1,
    changed: 1,
    unchanged: 1,
    unresolved: 0,
    versionChanged: 1,
    outcomeChanged: 1,
    humanReviewChanged: 1,
    nameChanged: 0,
    requiresDifferentDecision: 1,
  });
});

test("missing facts yield unverified outcomes that remain preserved and distinct from allowed changes", () => {
  const belt = {
    items: [
      makeSkill("alpha", SKILL_ALPHA_PATH, COMMIT_A),
      makeToolServer([{ name: "read", fingerprint: FP_A }]),
    ],
  };

  const previous = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
    ],
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
        }),
      }),
    ],
  });

  const next = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [],
    toolFacts: [],
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);
  assertOutcomesAgree(summary, previous, next);

  assert.equal(summary.added.length, 0);
  assert.equal(summary.removed.length, 0);
  assert.equal(summary.unresolved.length, 0);
  assert.equal(summary.changed.length, 2);
  for (const entry of summary.changed) {
    assert.equal(entry.previous.outcome, "allowed");
    assert.equal(entry.next.outcome, "unverified");
    assert.equal(entry.previous.requiresHumanApproval, false);
    assert.equal(entry.next.requiresHumanApproval, true);
    assert.equal(entry.outcomeChanged, true);
    assert.equal(entry.humanReviewChanged, true);
    assert.equal(entry.requiresDifferentDecision, true);
  }
});

test("duplicate or malformed identities stay visibly unresolved and are never collapsed", () => {
  const duplicateBelt = {
    items: [
      makeSkill("alpha-first", SKILL_ALPHA_PATH, COMMIT_A),
      makeSkill("alpha-second", SKILL_ALPHA_PATH, COMMIT_B),
      makeToolServer([
        { name: "read", fingerprint: FP_A },
        { name: "read", fingerprint: FP_B },
      ]),
    ],
  };

  const previous = decideMixedBelt({
    belt: duplicateBelt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [],
    toolFacts: [],
  });

  const next = decideMixedBelt({
    belt: {
      items: [
        makeSkill("alpha-only", SKILL_ALPHA_PATH, COMMIT_A),
        makeToolServer([{ name: "read", fingerprint: FP_A }]),
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-demo",
    setting: "one-time",
    skillFacts: [
      makeSkillFact({
        path: SKILL_ALPHA_PATH,
        commit: COMMIT_A,
        evidence: makeEvidence({
          itemId: SKILL_ALPHA_ID,
          approvedVersion: COMMIT_A,
        }),
      }),
    ],
    toolFacts: [
      makeToolFact({
        name: "read",
        fingerprint: FP_A,
        evidence: makeEvidence({
          itemId: TOOL_READ_ID,
          approvedVersion: FP_A,
        }),
      }),
    ],
  });

  const summary = summarizeApprovalReviewChanges(previous, next);
  assertNoBeltPermission(summary);

  assert.equal(summary.added.length, 0);
  assert.equal(summary.removed.length, 0);
  assert.equal(summary.changed.length, 0);
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.unresolved.length, 2);

  const skillUnresolved = summary.unresolved.find((e) => e.kind === "skill");
  const toolUnresolved = summary.unresolved.find((e) => e.kind === "tool");
  assert.ok(skillUnresolved);
  assert.ok(toolUnresolved);
  assert.equal(skillUnresolved.previous.length, 2);
  assert.equal(skillUnresolved.next.length, 1);
  assert.equal(skillUnresolved.previous[0].outcome, "unverified");
  assert.equal(skillUnresolved.next[0].outcome, "allowed");
  assert.equal(toolUnresolved.previous.length, 2);
  assert.equal(toolUnresolved.next.length, 1);
  assert.equal(toolUnresolved.previous[0].outcome, "unverified");
  assert.equal(toolUnresolved.next[0].outcome, "allowed");

  // Also check malformed/missing-identity entries.
  const badSummary = summarizeApprovalReviewChanges(
    [
      {
        kind: "tool",
        itemId: "",
        name: "bad/name",
        version: FP_A,
        repo: null,
        path: null,
        server: SERVER,
        outcome: "unverified",
        reason: "Invalid tool name.",
        requiresHumanApproval: true,
      },
    ],
    [
      {
        kind: "skill",
        itemId: SKILL_ALPHA_ID,
        name: "alpha",
        version: COMMIT_A,
        repo: "   ",
        path: SKILL_ALPHA_PATH,
        server: null,
        outcome: "unverified",
        reason: "Blank repo.",
        requiresHumanApproval: true,
      },
    ],
  );
  assert.equal(badSummary.unresolved.length, 2);
  assert.equal(badSummary.added.length, 0);
  assert.equal(badSummary.removed.length, 0);
});

test("rejects non-array inputs without returning a summary", () => {
  assert.throws(() => summarizeApprovalReviewChanges(null, []), TypeError);
  assert.throws(() => summarizeApprovalReviewChanges([], undefined), TypeError);
});
