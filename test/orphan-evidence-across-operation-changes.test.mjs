import assert from "node:assert/strict";
import test from "node:test";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const SCOPE_ID = "belt:orphan-operation-check";
const REPO = "github.com/example-org/sample-skills";
const SKILL_PATH = "skills/check-site";
const SKILL_NAME = "Site Check";
const SKILL_ID = `${REPO}/${SKILL_PATH}`;

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "fedcba9876543210fedcba9876543210fedcba98";

const SHARED_TOOL_NAME = "run_check";
const SERVER_WRONG = "alpha-wrong-server";
const SERVER_RIGHT = "alpha-right-server";
const SERVER_OTHER = "beta-server";

const ALPHA_WRONG_ID = `${SERVER_WRONG}/${SHARED_TOOL_NAME}`;
const ALPHA_RIGHT_ID = `${SERVER_RIGHT}/${SHARED_TOOL_NAME}`;
const BETA_ID = `${SERVER_OTHER}/${SHARED_TOOL_NAME}`;

const FP_ALPHA = `sha256:${"1".repeat(64)}`;
const FP_BETA = `sha256:${"2".repeat(64)}`;

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

function makeEvidence(itemId, approvedVersion, operations) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations,
    itemId,
    approvedVersion,
  };
}

function makeBelt({ skillCommit, alphaServer }) {
  return {
    items: [
      {
        kind: "skill",
        name: SKILL_NAME,
        repo: REPO,
        path: SKILL_PATH,
        commit: skillCommit,
      },
      {
        kind: "tool",
        server: alphaServer,
        tools: [{ name: SHARED_TOOL_NAME, fingerprint: FP_ALPHA }],
      },
      {
        kind: "tool",
        server: SERVER_OTHER,
        tools: [{ name: SHARED_TOOL_NAME, fingerprint: FP_BETA }],
      },
    ],
  };
}

function makeSkillFact({ commit, evidence }) {
  return {
    repo: REPO,
    path: SKILL_PATH,
    commit,
    isNewItem: false,
    scan: "passed",
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function makeToolFact({ server, fingerprint, evidence }) {
  return {
    server,
    name: SHARED_TOOL_NAME,
    fingerprint,
    isNewItem: false,
    scan: "passed",
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function summarizeReconciliation(result) {
  return {
    decisions: Object.fromEntries(
      result.decisions.map((decision) => [
        decision.itemId,
        {
          outcome: decision.outcome,
          requiresHumanApproval: decision.requiresHumanApproval,
        },
      ]),
    ),
    orphanFacts: result.orphanFacts.map(({ kind, index, fact }) => ({
      kind,
      index,
      identity:
        kind === "skill"
          ? `${fact.repo}/${fact.path}`
          : `${fact.server}/${fact.name}`,
    })),
    versionMismatches: result.versionMismatches.map(
      ({ kind, index, fact }) => ({
        kind,
        index,
        identity:
          kind === "skill"
            ? `${fact.repo}/${fact.path}`
            : `${fact.server}/${fact.name}`,
        version: kind === "skill" ? fact.commit : fact.fingerprint,
      }),
    ),
  };
}

function summarizeJourney(gaps) {
  return {
    itemId: gaps.itemId,
    firstUnresolvedStep: gaps.firstUnresolvedStep,
    steps: gaps.steps.map((step) => ({
      index: step.index,
      operation: step.operation,
      outcome: step.outcome,
      requiresHumanApproval: step.requiresHumanApproval,
      status: step.status,
    })),
  };
}

function makeScenarioFacts({
  alphaServer,
  skillEvidenceDownload,
  skillEvidenceLoad,
}) {
  const alphaId = `${alphaServer}/${SHARED_TOOL_NAME}`;
  return {
    download: {
      skillFacts: [
        makeSkillFact({ commit: COMMIT_OLD, evidence: skillEvidenceDownload }),
      ],
      toolFacts: [
        makeToolFact({
          server: alphaServer,
          fingerprint: FP_ALPHA,
          evidence: makeEvidence(alphaId, FP_ALPHA, ["download"]),
        }),
        makeToolFact({
          server: SERVER_OTHER,
          fingerprint: FP_BETA,
          evidence: makeEvidence(BETA_ID, FP_BETA, ["download"]),
        }),
      ],
    },
    load: {
      skillFacts: [
        makeSkillFact({ commit: COMMIT_OLD, evidence: skillEvidenceLoad }),
      ],
      toolFacts: [
        makeToolFact({
          server: alphaServer,
          fingerprint: FP_ALPHA,
          evidence: makeEvidence(alphaId, FP_ALPHA, ["download"]),
        }),
        makeToolFact({
          server: SERVER_OTHER,
          fingerprint: FP_BETA,
          evidence: makeEvidence(BETA_ID, FP_BETA, ["load"]),
        }),
      ],
    },
  };
}

const RECONCILIATION_MATRIX = [
  {
    name: "before server correction, old skill revision, download",
    belt: makeBelt({ skillCommit: COMMIT_OLD, alphaServer: SERVER_RIGHT }),
    operation: "download",
    facts: makeScenarioFacts({
      alphaServer: SERVER_WRONG,
      skillEvidenceDownload: makeEvidence(SKILL_ID, COMMIT_OLD, ["download"]),
      skillEvidenceLoad: makeEvidence(SKILL_ID, COMMIT_OLD, ["load"]),
    }).download,
    expectedDecisions: {
      [SKILL_ID]: { outcome: "allowed", requiresHumanApproval: false },
      [ALPHA_RIGHT_ID]: { outcome: "unverified", requiresHumanApproval: true },
      [BETA_ID]: { outcome: "allowed", requiresHumanApproval: false },
    },
    expectedOrphans: [{ kind: "tool", identity: ALPHA_WRONG_ID }],
    expectedMismatches: [],
  },
  {
    name: "before server correction, old skill revision, load",
    belt: makeBelt({ skillCommit: COMMIT_OLD, alphaServer: SERVER_RIGHT }),
    operation: "load",
    facts: makeScenarioFacts({
      alphaServer: SERVER_WRONG,
      skillEvidenceDownload: makeEvidence(SKILL_ID, COMMIT_OLD, ["download"]),
      skillEvidenceLoad: makeEvidence(SKILL_ID, COMMIT_OLD, ["load"]),
    }).load,
    expectedDecisions: {
      [SKILL_ID]: { outcome: "allowed", requiresHumanApproval: false },
      [ALPHA_RIGHT_ID]: { outcome: "unverified", requiresHumanApproval: true },
      [BETA_ID]: { outcome: "allowed", requiresHumanApproval: false },
    },
    expectedOrphans: [{ kind: "tool", identity: ALPHA_WRONG_ID }],
    expectedMismatches: [],
  },
  {
    name: "after server correction and skill revision change, download",
    belt: makeBelt({ skillCommit: COMMIT_NEW, alphaServer: SERVER_RIGHT }),
    operation: "download",
    facts: makeScenarioFacts({
      alphaServer: SERVER_RIGHT,
      skillEvidenceDownload: makeEvidence(SKILL_ID, COMMIT_OLD, ["download"]),
      skillEvidenceLoad: makeEvidence(SKILL_ID, COMMIT_OLD, ["load"]),
    }).download,
    expectedDecisions: {
      [SKILL_ID]: { outcome: "unverified", requiresHumanApproval: true },
      [ALPHA_RIGHT_ID]: { outcome: "allowed", requiresHumanApproval: false },
      [BETA_ID]: { outcome: "allowed", requiresHumanApproval: false },
    },
    expectedOrphans: [],
    expectedMismatches: [
      { kind: "skill", identity: SKILL_ID, version: COMMIT_OLD },
    ],
  },
  {
    name: "after server correction and skill revision change, load",
    belt: makeBelt({ skillCommit: COMMIT_NEW, alphaServer: SERVER_RIGHT }),
    operation: "load",
    facts: makeScenarioFacts({
      alphaServer: SERVER_RIGHT,
      skillEvidenceDownload: makeEvidence(SKILL_ID, COMMIT_OLD, ["download"]),
      skillEvidenceLoad: makeEvidence(SKILL_ID, COMMIT_OLD, ["load"]),
    }).load,
    expectedDecisions: {
      [SKILL_ID]: { outcome: "unverified", requiresHumanApproval: true },
      [ALPHA_RIGHT_ID]: {
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
      [BETA_ID]: { outcome: "allowed", requiresHumanApproval: false },
    },
    expectedOrphans: [],
    expectedMismatches: [
      { kind: "skill", identity: SKILL_ID, version: COMMIT_OLD },
    ],
  },
  {
    name: "absent evidence for all members on load",
    belt: makeBelt({ skillCommit: COMMIT_NEW, alphaServer: SERVER_RIGHT }),
    operation: "load",
    facts: {
      skillFacts: [makeSkillFact({ commit: COMMIT_NEW, evidence: undefined })],
      toolFacts: [
        makeToolFact({
          server: SERVER_RIGHT,
          fingerprint: FP_ALPHA,
          evidence: undefined,
        }),
        makeToolFact({
          server: SERVER_OTHER,
          fingerprint: FP_BETA,
          evidence: undefined,
        }),
      ],
    },
    expectedDecisions: {
      [SKILL_ID]: {
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
      [ALPHA_RIGHT_ID]: {
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
      [BETA_ID]: {
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
    },
    expectedOrphans: [],
    expectedMismatches: [],
  },
];

test("reconciling mixed belt facts before and after server correction and skill revision change matches matrix in forward and reversed order", () => {
  for (const row of RECONCILIATION_MATRIX) {
    const forwardInput = freezeDeep({
      belt: row.belt,
      operation: row.operation,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time",
      skillFacts: row.facts.skillFacts,
      toolFacts: row.facts.toolFacts,
    });
    const forward = summarizeReconciliation(
      reconcileMixedBeltFacts(forwardInput),
    );
    assert.deepEqual(forward.decisions, row.expectedDecisions, row.name);
    assert.deepEqual(
      forward.orphanFacts.map(({ kind, identity }) => ({ kind, identity })),
      row.expectedOrphans,
      `${row.name} (orphans)`,
    );
    assert.deepEqual(
      forward.versionMismatches.map(({ kind, identity, version }) => ({
        kind,
        identity,
        version,
      })),
      row.expectedMismatches,
      `${row.name} (mismatches)`,
    );

    const reversedSkillFacts = [...row.facts.skillFacts].reverse();
    const reversedToolFacts = [...row.facts.toolFacts].reverse();
    const reversedInput = freezeDeep({
      belt: { items: [...row.belt.items].reverse() },
      operation: row.operation,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time",
      skillFacts: reversedSkillFacts,
      toolFacts: reversedToolFacts,
    });
    const reversed = summarizeReconciliation(
      reconcileMixedBeltFacts(reversedInput),
    );
    assert.deepEqual(
      reversed.decisions,
      row.expectedDecisions,
      `${row.name} (reversed decisions)`,
    );
    assert.deepEqual(
      reversed.orphanFacts.map(({ kind, identity }) => ({ kind, identity })),
      row.expectedOrphans,
      `${row.name} (reversed orphans)`,
    );
    assert.deepEqual(
      reversed.versionMismatches.map(({ kind, identity, version }) => ({
        kind,
        identity,
        version,
      })),
      row.expectedMismatches,
      `${row.name} (reversed mismatches)`,
    );
    if (row.expectedOrphans.length > 0 && row.facts.toolFacts.length === 2) {
      assert.equal(
        forward.orphanFacts[0].index,
        0,
        `${row.name} forward index`,
      );
      assert.equal(
        reversed.orphanFacts[0].index,
        1,
        `${row.name} reversed index`,
      );
    }
  }
});

test("individual journeys keep remaining questions visible and block cross-operation or cross-server evidence reuse", () => {
  const journeyMatrix = [
    {
      name: "skill before revision change has separate valid download and load facts",
      input: {
        itemId: SKILL_ID,
        steps: [
          {
            operation: "download",
            facts: {
              operation: "download",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: SKILL_ID,
              currentVersion: COMMIT_OLD,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(SKILL_ID, COMMIT_OLD, ["download"]),
            },
          },
          {
            operation: "load",
            facts: {
              operation: "load",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: SKILL_ID,
              currentVersion: COMMIT_OLD,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(SKILL_ID, COMMIT_OLD, ["load"]),
            },
          },
        ],
      },
      expected: {
        itemId: SKILL_ID,
        firstUnresolvedStep: null,
        steps: [
          {
            index: 0,
            operation: "download",
            outcome: "allowed",
            requiresHumanApproval: false,
            status: "completed",
          },
          {
            index: 1,
            operation: "load",
            outcome: "allowed",
            requiresHumanApproval: false,
            status: "completed",
          },
        ],
      },
    },
    {
      name: "skill after revision change requires approval for both operations and marks load hypothetical",
      input: {
        itemId: SKILL_ID,
        steps: [
          {
            operation: "download",
            facts: {
              operation: "download",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: SKILL_ID,
              currentVersion: COMMIT_NEW,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(SKILL_ID, COMMIT_OLD, ["download"]),
            },
          },
          {
            operation: "load",
            facts: {
              operation: "load",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: SKILL_ID,
              currentVersion: COMMIT_NEW,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(SKILL_ID, COMMIT_OLD, ["load"]),
            },
          },
        ],
      },
      expected: {
        itemId: SKILL_ID,
        firstUnresolvedStep: 0,
        steps: [
          {
            index: 0,
            operation: "download",
            outcome: "approval-required",
            requiresHumanApproval: true,
            status: "unresolved",
          },
          {
            index: 1,
            operation: "load",
            outcome: "approval-required",
            requiresHumanApproval: true,
            status: "hypothetical",
          },
        ],
      },
    },
    {
      name: "corrected alpha tool allows download but leaves load approval-required",
      input: {
        itemId: ALPHA_RIGHT_ID,
        steps: [
          {
            operation: "download",
            facts: {
              operation: "download",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: ALPHA_RIGHT_ID,
              currentVersion: FP_ALPHA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(ALPHA_RIGHT_ID, FP_ALPHA, ["download"]),
            },
          },
          {
            operation: "load",
            facts: {
              operation: "load",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: ALPHA_RIGHT_ID,
              currentVersion: FP_ALPHA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(ALPHA_RIGHT_ID, FP_ALPHA, ["download"]),
            },
          },
        ],
      },
      expected: {
        itemId: ALPHA_RIGHT_ID,
        firstUnresolvedStep: 1,
        steps: [
          {
            index: 0,
            operation: "download",
            outcome: "allowed",
            requiresHumanApproval: false,
            status: "completed",
          },
          {
            index: 1,
            operation: "load",
            outcome: "approval-required",
            requiresHumanApproval: true,
            status: "unresolved",
          },
        ],
      },
    },
    {
      name: "same display name on beta server cannot supply alpha server facts",
      input: {
        itemId: ALPHA_RIGHT_ID,
        steps: [
          {
            operation: "download",
            facts: {
              operation: "download",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: BETA_ID,
              currentVersion: FP_BETA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(BETA_ID, FP_BETA, ["download"]),
            },
          },
          {
            operation: "load",
            facts: {
              operation: "load",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: ALPHA_RIGHT_ID,
              currentVersion: FP_ALPHA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(BETA_ID, FP_BETA, ["load"]),
            },
          },
        ],
      },
      expected: {
        itemId: ALPHA_RIGHT_ID,
        firstUnresolvedStep: 0,
        steps: [
          {
            index: 0,
            operation: "download",
            outcome: "unverified",
            requiresHumanApproval: true,
            status: "unresolved",
          },
          {
            index: 1,
            operation: "load",
            outcome: "approval-required",
            requiresHumanApproval: true,
            status: "hypothetical",
          },
        ],
      },
    },
    {
      name: "wrong server facts and absent load facts remain unresolved",
      input: {
        itemId: ALPHA_RIGHT_ID,
        steps: [
          {
            operation: "download",
            facts: {
              operation: "download",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: ALPHA_WRONG_ID,
              currentVersion: FP_ALPHA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(ALPHA_WRONG_ID, FP_ALPHA, ["download"]),
            },
          },
          {
            operation: "load",
          },
        ],
      },
      expected: {
        itemId: ALPHA_RIGHT_ID,
        firstUnresolvedStep: 0,
        steps: [
          {
            index: 0,
            operation: "download",
            outcome: "unverified",
            requiresHumanApproval: true,
            status: "unresolved",
          },
          {
            index: 1,
            operation: "load",
            outcome: "unverified",
            requiresHumanApproval: true,
            status: "hypothetical",
          },
        ],
      },
    },
    {
      name: "beta server journey remains unaffected by alpha server correction",
      input: {
        itemId: BETA_ID,
        steps: [
          {
            operation: "download",
            facts: {
              operation: "download",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: BETA_ID,
              currentVersion: FP_BETA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(BETA_ID, FP_BETA, ["download"]),
            },
          },
          {
            operation: "load",
            facts: {
              operation: "load",
              scope: "belt",
              scopeId: SCOPE_ID,
              setting: "one-time",
              itemId: BETA_ID,
              currentVersion: FP_BETA,
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(BETA_ID, FP_BETA, ["load"]),
            },
          },
        ],
      },
      expected: {
        itemId: BETA_ID,
        firstUnresolvedStep: null,
        steps: [
          {
            index: 0,
            operation: "download",
            outcome: "allowed",
            requiresHumanApproval: false,
            status: "completed",
          },
          {
            index: 1,
            operation: "load",
            outcome: "allowed",
            requiresHumanApproval: false,
            status: "completed",
          },
        ],
      },
    },
  ];

  for (const row of journeyMatrix) {
    const actual = summarizeJourney(
      explainApprovalOperationGaps(freezeDeep(row.input)),
    );
    assert.deepEqual(actual, row.expected, row.name);
  }
});

test("reconcileMixedBeltFacts refuses malformed belt input without mutating facts", () => {
  assert.throws(
    () =>
      reconcileMixedBeltFacts(
        freezeDeep({
          belt: null,
          operation: "load",
          scope: "belt",
          scopeId: SCOPE_ID,
          setting: "one-time",
          skillFacts: [],
          toolFacts: [],
        }),
      ),
    TypeError,
  );
});
