import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/synthetic-skills";
const SCOPE_ID = "belt:operation-split";
const SERVER_ONE = "server-one";
const SERVER_TWO = "server-two";
const SHARED_SKILL_LABEL = "Shared Skill";
const SHARED_TOOL_NAME = "inspect";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_CURRENT = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_DOWNLOAD_HISTORY = "2123456789abcdef0123456789abcdef01234567";
const COMMIT_LOAD_HISTORY = "3123456789abcdef0123456789abcdef01234567";

const FP_OLD = `sha256:${"a".repeat(64)}`;
const FP_CURRENT = `sha256:${"b".repeat(64)}`;
const FP_DOWNLOAD_HISTORY = `sha256:${"c".repeat(64)}`;
const FP_LOAD_HISTORY = `sha256:${"d".repeat(64)}`;

const SKILL_ALPHA_PATH = "skills/alpha";
const SKILL_BETA_PATH = "skills/beta";
const SKILL_GAMMA_PATH = "skills/gamma";

const SKILL_ALPHA_ID = `${REPO}/${SKILL_ALPHA_PATH}`;
const SKILL_BETA_ID = `${REPO}/${SKILL_BETA_PATH}`;
const SKILL_GAMMA_ID = `${REPO}/${SKILL_GAMMA_PATH}`;
const TOOL_ONE_ID = `${SERVER_ONE}/${SHARED_TOOL_NAME}`;
const TOOL_TWO_ID = `${SERVER_TWO}/${SHARED_TOOL_NAME}`;

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function skillItem(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: REPO,
    path,
    commit,
  };
}

function toolServerItem(server, name, fingerprint) {
  return {
    kind: "tool",
    server,
    tools: [{ name, fingerprint }],
  };
}

/**
 * One revised belt derived from an earlier belt that had:
 * - sibling skills skills/alpha ("Shared Skill") and skills/beta ("Helper")
 * - equally named tool "inspect" on server-one and server-two
 *
 * In this revision, skills/alpha is replaced by skills/gamma while keeping the
 * display label "Shared Skill", and server-two/inspect is removed while
 * server-one/inspect keeps the tool name "inspect".
 */
function revisedBelt() {
  return {
    items: [
      skillItem(SHARED_SKILL_LABEL, SKILL_GAMMA_PATH, COMMIT_CURRENT),
      skillItem("Helper", SKILL_BETA_PATH, COMMIT_CURRENT),
      toolServerItem(SERVER_ONE, SHARED_TOOL_NAME, FP_CURRENT),
    ],
  };
}

function scopeEvidence({
  operation,
  setting = "never-ask",
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  };
}

function skillFact(path, commit, overrides = {}) {
  return {
    repo: REPO,
    path,
    commit,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function toolFact(server, name, fingerprint, overrides = {}) {
  return {
    server,
    name,
    fingerprint,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function approvalSummary(decision) {
  return {
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  };
}

test("download and load reconcile the same revised belt with distinct histories and isolate orphaned facts", () => {
  const belt = revisedBelt();

  const downloadEvidenceById = {
    [SKILL_GAMMA_ID]: scopeEvidence({
      operation: "download",
      observedVersions: [{ itemId: SKILL_GAMMA_ID, version: COMMIT_CURRENT }],
    }),
    [SKILL_BETA_ID]: scopeEvidence({
      operation: "download",
      observedVersions: [
        { itemId: SKILL_BETA_ID, version: COMMIT_DOWNLOAD_HISTORY },
      ],
    }),
    [TOOL_ONE_ID]: scopeEvidence({
      operation: "download",
      observedVersions: [{ itemId: TOOL_ONE_ID, version: FP_CURRENT }],
    }),
  };

  const loadEvidenceById = {
    [SKILL_GAMMA_ID]: scopeEvidence({
      operation: "load",
      observedVersions: [
        { itemId: SKILL_GAMMA_ID, version: COMMIT_LOAD_HISTORY },
      ],
    }),
    [SKILL_BETA_ID]: scopeEvidence({
      operation: "load",
      observedVersions: [{ itemId: SKILL_BETA_ID, version: COMMIT_CURRENT }],
    }),
    [TOOL_ONE_ID]: scopeEvidence({
      operation: "load",
      observedVersions: [{ itemId: TOOL_ONE_ID, version: FP_LOAD_HISTORY }],
    }),
  };

  const buildInput = (operation, evidenceById) =>
    freeze({
      belt,
      operation,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      skillFacts: [
        skillFact(SKILL_ALPHA_PATH, COMMIT_OLD, {
          evidence: scopeEvidence({
            operation,
            observedVersions: [{ itemId: SKILL_ALPHA_ID, version: COMMIT_OLD }],
          }),
        }),
        skillFact(SKILL_GAMMA_PATH, COMMIT_CURRENT, {
          evidence: evidenceById[SKILL_GAMMA_ID],
        }),
        skillFact(SKILL_BETA_PATH, COMMIT_CURRENT, {
          evidence: evidenceById[SKILL_BETA_ID],
        }),
      ],
      toolFacts: [
        toolFact(SERVER_TWO, SHARED_TOOL_NAME, FP_OLD, {
          evidence: scopeEvidence({
            operation,
            observedVersions: [{ itemId: TOOL_TWO_ID, version: FP_OLD }],
          }),
        }),
        toolFact(SERVER_ONE, SHARED_TOOL_NAME, FP_CURRENT, {
          evidence: evidenceById[TOOL_ONE_ID],
        }),
      ],
    });

  const downloadInput = buildInput("download", downloadEvidenceById);
  const loadInput = buildInput("load", loadEvidenceById);

  const downloadRecon = reconcileMixedBeltFacts(downloadInput);
  const loadRecon = reconcileMixedBeltFacts(loadInput);

  assert.deepEqual(
    downloadRecon.orphanFacts.map(({ kind, index, fact }) => [
      kind,
      index,
      kind === "skill"
        ? `${fact.repo}/${fact.path}`
        : `${fact.server}/${fact.name}`,
    ]),
    [
      ["skill", 0, SKILL_ALPHA_ID],
      ["tool", 0, TOOL_TWO_ID],
    ],
  );
  assert.deepEqual(downloadRecon.versionMismatches, []);
  assert.deepEqual(
    loadRecon.orphanFacts.map(({ kind, index, fact }) => [
      kind,
      index,
      kind === "skill"
        ? `${fact.repo}/${fact.path}`
        : `${fact.server}/${fact.name}`,
    ]),
    [
      ["skill", 0, SKILL_ALPHA_ID],
      ["tool", 0, TOOL_TWO_ID],
    ],
  );
  assert.deepEqual(loadRecon.versionMismatches, []);

  assert.deepEqual(downloadRecon.decisions, decideMixedBelt(downloadInput));
  assert.deepEqual(loadRecon.decisions, decideMixedBelt(loadInput));

  assert.deepEqual(
    downloadRecon.decisions.map(({ itemId, name, outcome }) => [
      itemId,
      name,
      outcome,
    ]),
    [
      [SKILL_GAMMA_ID, SHARED_SKILL_LABEL, "allowed"],
      [SKILL_BETA_ID, "Helper", "soft-warning"],
      [TOOL_ONE_ID, SHARED_TOOL_NAME, "allowed"],
    ],
  );
  assert.deepEqual(
    loadRecon.decisions.map(({ itemId, name, outcome }) => [
      itemId,
      name,
      outcome,
    ]),
    [
      [SKILL_GAMMA_ID, SHARED_SKILL_LABEL, "soft-warning"],
      [SKILL_BETA_ID, "Helper", "allowed"],
      [TOOL_ONE_ID, SHARED_TOOL_NAME, "soft-warning"],
    ],
  );

  // Compare each surviving item against explainApprovalVersionCoverage and decideApproval.
  const expectedHistories = [
    {
      itemId: SKILL_GAMMA_ID,
      currentVersion: COMMIT_CURRENT,
      downloadHistory: [COMMIT_CURRENT],
      loadHistory: [COMMIT_LOAD_HISTORY],
    },
    {
      itemId: SKILL_BETA_ID,
      currentVersion: COMMIT_CURRENT,
      downloadHistory: [COMMIT_DOWNLOAD_HISTORY],
      loadHistory: [COMMIT_CURRENT],
    },
    {
      itemId: TOOL_ONE_ID,
      currentVersion: FP_CURRENT,
      downloadHistory: [FP_CURRENT],
      loadHistory: [FP_LOAD_HISTORY],
    },
  ];

  expectedHistories.forEach((entry, idx) => {
    const downloadFacts = freeze({
      operation: "download",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      itemId: entry.itemId,
      currentVersion: entry.currentVersion,
      isNewItem: false,
      scan: "passed",
      evidence: downloadEvidenceById[entry.itemId],
    });
    const loadFacts = freeze({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      itemId: entry.itemId,
      currentVersion: entry.currentVersion,
      isNewItem: false,
      scan: "passed",
      evidence: loadEvidenceById[entry.itemId],
    });

    const downloadCoverage = explainApprovalVersionCoverage(downloadFacts);
    const loadCoverage = explainApprovalVersionCoverage(loadFacts);

    assert.deepEqual(downloadCoverage.decision, decideApproval(downloadFacts));
    assert.deepEqual(loadCoverage.decision, decideApproval(loadFacts));
    assert.deepEqual(
      approvalSummary(downloadRecon.decisions[idx]),
      approvalSummary(downloadCoverage.decision),
    );
    assert.deepEqual(
      approvalSummary(loadRecon.decisions[idx]),
      approvalSummary(loadCoverage.decision),
    );

    assert.equal(downloadCoverage.currentVersion, entry.currentVersion);
    assert.equal(loadCoverage.currentVersion, entry.currentVersion);
    assert.deepEqual(
      downloadCoverage.matchingHistoryVersions,
      entry.downloadHistory,
    );
    assert.deepEqual(loadCoverage.matchingHistoryVersions, entry.loadHistory);
    assert.equal(downloadCoverage.explicitApprovalVersion, null);
    assert.equal(loadCoverage.explicitApprovalVersion, null);
    assert.equal(downloadCoverage.operationExplicitlyListed, true);
    assert.equal(loadCoverage.operationExplicitlyListed, true);
  });
});

test("replaces and removes stale facts separately from surviving version mismatches", () => {
  const input = freeze({
    belt: revisedBelt(),
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: [
      skillFact(SKILL_ALPHA_PATH, COMMIT_OLD),
      skillFact(SKILL_BETA_PATH, COMMIT_OLD),
      skillFact(SKILL_GAMMA_PATH, COMMIT_CURRENT, {
        evidence: scopeEvidence({
          operation: "load",
          observedVersions: [
            { itemId: SKILL_GAMMA_ID, version: COMMIT_CURRENT },
          ],
        }),
      }),
    ],
    toolFacts: [
      toolFact(SERVER_TWO, SHARED_TOOL_NAME, FP_OLD),
      toolFact(SERVER_ONE, SHARED_TOOL_NAME, FP_OLD),
    ],
  });

  const recon = reconcileMixedBeltFacts(input);
  assert.deepEqual(
    recon.orphanFacts.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 0],
      ["tool", 0],
    ],
  );
  assert.deepEqual(
    recon.versionMismatches.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 1],
      ["tool", 1],
    ],
  );
  assert.deepEqual(
    recon.decisions.map(({ itemId, outcome, requiresHumanApproval }) => [
      itemId,
      outcome,
      requiresHumanApproval,
    ]),
    [
      [SKILL_GAMMA_ID, "allowed", false],
      [SKILL_BETA_ID, "unverified", true],
      [TOOL_ONE_ID, "unverified", true],
    ],
  );
  assert.deepEqual(recon.decisions, decideMixedBelt(input));
});

test("stale observations never stand in for explicit approval across operations and settings", () => {
  const staleDownloadEvidence = scopeEvidence({
    operation: "download",
    observedVersions: [
      { itemId: SKILL_ALPHA_ID, version: COMMIT_CURRENT },
      { itemId: TOOL_TWO_ID, version: FP_CURRENT },
      { itemId: SKILL_GAMMA_ID, version: COMMIT_DOWNLOAD_HISTORY },
    ],
  });

  // 1. Disabled scanner: stale history cannot authorize unscanned surviving item.
  const disabledFacts = freeze({
    operation: "download",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    itemId: SKILL_GAMMA_ID,
    currentVersion: COMMIT_CURRENT,
    isNewItem: false,
    scan: "disabled",
    evidence: staleDownloadEvidence,
  });
  const disabledCoverage = explainApprovalVersionCoverage(disabledFacts);
  assert.deepEqual(disabledCoverage.decision, decideApproval(disabledFacts));
  assert.equal(disabledCoverage.decision.outcome, "approval-required");
  assert.equal(disabledCoverage.decision.requiresHumanApproval, true);
  assert.equal(disabledCoverage.explicitApprovalVersion, null);
  assert.deepEqual(disabledCoverage.matchingHistoryVersions, [
    COMMIT_DOWNLOAD_HISTORY,
  ]);

  // 2. Disabled scanner with load-only explicit approval cannot cover download.
  const loadOnlyDisabled = freeze({
    operation: "download",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    itemId: TOOL_ONE_ID,
    currentVersion: FP_CURRENT,
    isNewItem: false,
    scan: "disabled",
    evidence: scopeEvidence({
      operation: "load",
      itemId: TOOL_ONE_ID,
      approvedVersion: FP_CURRENT,
      observedVersions: [{ itemId: TOOL_ONE_ID, version: FP_CURRENT }],
    }),
  });
  const loadOnlyCoverage = explainApprovalVersionCoverage(loadOnlyDisabled);
  assert.deepEqual(loadOnlyCoverage.decision, decideApproval(loadOnlyDisabled));
  assert.equal(loadOnlyCoverage.decision.outcome, "approval-required");
  assert.equal(loadOnlyCoverage.operationExplicitlyListed, false);
  assert.equal(loadOnlyCoverage.explicitApprovalVersion, null);

  // 3. Explicit approval tied to replaced folder or removed tool does not cover surviving row.
  for (const [itemId, version, staleItemId, staleVersion] of [
    [SKILL_GAMMA_ID, COMMIT_CURRENT, SKILL_ALPHA_ID, COMMIT_CURRENT],
    [TOOL_ONE_ID, FP_CURRENT, TOOL_TWO_ID, FP_CURRENT],
  ]) {
    const facts = freeze({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time",
      itemId,
      currentVersion: version,
      isNewItem: false,
      scan: "passed",
      evidence: scopeEvidence({
        operation: "load",
        setting: "one-time",
        itemId: staleItemId,
        approvedVersion: staleVersion,
        observedVersions: [{ itemId, version }],
      }),
    });
    const coverage = explainApprovalVersionCoverage(facts);
    assert.deepEqual(coverage.decision, decideApproval(facts));
    assert.equal(coverage.decision.outcome, "approval-required");
    assert.equal(coverage.decision.requiresHumanApproval, true);
    assert.equal(coverage.explicitApprovalVersion, null);
    assert.deepEqual(coverage.matchingHistoryVersions, []);
  }
});

test("matches decideApproval for missing evidence, pending checks, and failed scans", () => {
  const belt = revisedBelt();

  // Missing evidence for surviving rows under load.
  const missingEvidenceInput = freeze({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: [
      skillFact(SKILL_ALPHA_PATH, COMMIT_OLD),
      skillFact(SKILL_GAMMA_PATH, COMMIT_CURRENT),
      skillFact(SKILL_BETA_PATH, COMMIT_CURRENT),
    ],
    toolFacts: [
      toolFact(SERVER_TWO, SHARED_TOOL_NAME, FP_OLD),
      toolFact(SERVER_ONE, SHARED_TOOL_NAME, FP_CURRENT),
    ],
  });
  const missingRecon = reconcileMixedBeltFacts(missingEvidenceInput);
  assert.deepEqual(
    missingRecon.orphanFacts.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 0],
      ["tool", 0],
    ],
  );
  for (const decision of missingRecon.decisions) {
    const directFacts = freeze({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      itemId: decision.itemId,
      currentVersion: decision.version,
      isNewItem: false,
      scan: "passed",
      evidence: undefined,
    });
    const coverage = explainApprovalVersionCoverage(directFacts);
    assert.deepEqual(coverage.decision, decideApproval(directFacts));
    assert.deepEqual(
      approvalSummary(decision),
      approvalSummary(coverage.decision),
    );
    assert.equal(coverage.decision.outcome, "approval-required");
    assert.equal(coverage.explicitApprovalVersion, null);
    assert.deepEqual(coverage.matchingHistoryVersions, []);
  }

  // Pending check (scan: "missing"): download runs before local scan, load stays unverified.
  for (const operation of ["download", "load"]) {
    const opEvidence = scopeEvidence({
      operation,
      observedVersions: [
        { itemId: SKILL_GAMMA_ID, version: COMMIT_CURRENT },
        { itemId: SKILL_BETA_ID, version: COMMIT_CURRENT },
        { itemId: TOOL_ONE_ID, version: FP_CURRENT },
      ],
    });
    const pendingInput = freeze({
      belt,
      operation,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      evidence: opEvidence,
      skillFacts: [
        skillFact(SKILL_GAMMA_PATH, COMMIT_CURRENT, { scan: "missing" }),
        skillFact(SKILL_BETA_PATH, COMMIT_CURRENT, { scan: "missing" }),
      ],
      toolFacts: [
        toolFact(SERVER_ONE, SHARED_TOOL_NAME, FP_CURRENT, { scan: "missing" }),
      ],
    });
    const pendingRecon = reconcileMixedBeltFacts(pendingInput);
    const expectedOutcome = operation === "download" ? "allowed" : "unverified";
    for (const decision of pendingRecon.decisions) {
      const directFacts = freeze({
        operation,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting: "never-ask",
        itemId: decision.itemId,
        currentVersion: decision.version,
        isNewItem: false,
        scan: "missing",
        evidence: opEvidence,
      });
      const coverage = explainApprovalVersionCoverage(directFacts);
      assert.deepEqual(coverage.decision, decideApproval(directFacts));
      assert.deepEqual(
        approvalSummary(decision),
        approvalSummary(coverage.decision),
      );
      assert.equal(coverage.decision.outcome, expectedOutcome);
      assert.equal(coverage.explicitApprovalVersion, null);
      assert.equal(
        coverage.decision.requiresHumanApproval,
        operation === "load",
      );
    }
  }

  // Failed scan pauses surviving members even when orphan facts and stale history exist.
  const failedInput = freeze({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: [
      skillFact(SKILL_ALPHA_PATH, COMMIT_OLD),
      skillFact(SKILL_GAMMA_PATH, COMMIT_CURRENT, { scan: "failed" }),
      skillFact(SKILL_BETA_PATH, COMMIT_CURRENT, { scan: "failed" }),
    ],
    toolFacts: [
      toolFact(SERVER_TWO, SHARED_TOOL_NAME, FP_OLD),
      toolFact(SERVER_ONE, SHARED_TOOL_NAME, FP_CURRENT, { scan: "failed" }),
    ],
  });
  const failedRecon = reconcileMixedBeltFacts(failedInput);
  assert.deepEqual(
    failedRecon.orphanFacts.map(({ kind, index }) => [kind, index]),
    [
      ["skill", 0],
      ["tool", 0],
    ],
  );
  for (const decision of failedRecon.decisions) {
    const directFacts = freeze({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      itemId: decision.itemId,
      currentVersion: decision.version,
      isNewItem: false,
      scan: "failed",
      evidence: scopeEvidence({
        operation: "load",
        observedVersions: [
          { itemId: decision.itemId, version: decision.version },
        ],
      }),
    });
    const coverage = explainApprovalVersionCoverage(directFacts);
    assert.deepEqual(coverage.decision, decideApproval(directFacts));
    assert.deepEqual(
      approvalSummary(decision),
      approvalSummary(coverage.decision),
    );
    assert.equal(coverage.decision.outcome, "paused");
    assert.equal(coverage.decision.requiresHumanApproval, true);
  }
});
