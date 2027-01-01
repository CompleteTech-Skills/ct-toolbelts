import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const BELT_SCOPE_ID = "belt:parity-check";
const SKILL_REPO_A = "github.com/example-org/skills-a";
const SKILL_REPO_B = "github.com/example-org/skills-b";
const SKILL_PATH_SHARED = "skills/lookup";
const SKILL_PATH_CHANGED = "skills/changed";
const SKILL_ID_SHARED = `${SKILL_REPO_A}/${SKILL_PATH_SHARED}`;
const SKILL_ID_CHANGED = `${SKILL_REPO_B}/${SKILL_PATH_CHANGED}`;

const COMMIT_V1 = "1111111111111111111111111111111111111111";
const COMMIT_V2 = "2222222222222222222222222222222222222222";
const FP_ALPHA_V1 =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_BETA_V1 =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_NEW_V1 =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const FP_WRONG =
  "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];

const REASONS = {
  allowedExact: "The exact approved version matches.",
  allowedNewScope: "The matching scope approval covers this new item.",
  approvalRequiredMissing:
    "No valid approval evidence matches this operation and scope.",
  approvalRequiredNew: "A new item needs approval under this setting.",
  approvalRequiredChanged:
    "This version differs from the exact approved version.",
  softWarningChanged:
    "The approved item changed; updates remain covered with a soft warning.",
  pausedFailedScan: "The security scan failed; the item is paused.",
  unverifiedScan: "Scan evidence is missing, ambiguous, or invalid.",
};

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function makeBelt() {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "lookup",
        repo: SKILL_REPO_A,
        path: SKILL_PATH_SHARED,
        commit: COMMIT_V1,
      },
      {
        kind: "skill",
        name: "changed",
        repo: SKILL_REPO_B,
        path: SKILL_PATH_CHANGED,
        commit: COMMIT_V2,
      },
      {
        kind: "tool",
        server: "alpha",
        package: "npm:@example-org/alpha-tools@1.0.0",
        tools: [
          { name: "lookup", fingerprint: FP_ALPHA_V1 },
          { name: "added", fingerprint: FP_NEW_V1 },
        ],
      },
      {
        kind: "tool",
        server: "beta",
        package: "npm:@example-org/beta-tools@1.0.0",
        tools: [{ name: "lookup", fingerprint: FP_BETA_V1 }],
      },
    ],
  });
}

function makeEvidence({
  setting,
  operations,
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function directFactsFromMixed(operation, setting, itemId, version, fact) {
  return deepFreeze({
    operation,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    itemId,
    currentVersion: version,
    isNewItem: fact.isNewItem,
    scan: fact.scan,
    ...(Object.hasOwn(fact, "evidence") ? { evidence: fact.evidence } : {}),
  });
}

function decisionFields(decision) {
  return {
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  };
}

function toStageItems(beltDecisions, operation, setting, directFactsByItemId) {
  return beltDecisions.map((entry) => ({
    kind: entry.kind,
    itemId: entry.itemId,
    version: entry.version,
    facts: directFactsByItemId.get(entry.itemId),
    decision: decisionFields(entry),
  }));
}

function assertRowParity(row, downloadDecision, loadDecision, expected) {
  assert.equal(row.kind, expected.kind, `${expected.itemId} kind`);
  assert.equal(row.itemId, expected.itemId, `${expected.itemId} itemId`);
  assert.equal(row.version, expected.version, `${expected.itemId} version`);
  assert.equal(row.match, expected.match, `${expected.itemId} match`);
  assert.equal(
    row.downloadCoverage,
    expected.downloadCoverage,
    `${expected.itemId} downloadCoverage`,
  );
  assert.equal(
    row.requiresHumanReviewAtLoad,
    expected.requiresHumanReviewAtLoad,
    `${expected.itemId} requiresHumanReviewAtLoad`,
  );
  assert.equal(
    row.downloadDecisionMatchesRule,
    expected.download ? true : null,
    `${expected.itemId} downloadDecisionMatchesRule`,
  );
  assert.equal(
    row.loadDecisionMatchesRule,
    expected.load ? true : null,
    `${expected.itemId} loadDecisionMatchesRule`,
  );

  if (expected.download) {
    assert.deepEqual(
      row.download,
      expected.download,
      `${expected.itemId} expected download`,
    );
    assert.deepEqual(
      decisionFields(downloadDecision),
      row.download,
      `${expected.itemId} mixed download parity`,
    );
  } else {
    assert.equal(row.download, null, `${expected.itemId} download null`);
  }

  if (expected.load) {
    assert.deepEqual(
      row.load,
      expected.load,
      `${expected.itemId} expected load`,
    );
    assert.deepEqual(
      decisionFields(loadDecision),
      row.load,
      `${expected.itemId} mixed load parity`,
    );
  } else {
    assert.equal(row.load, null, `${expected.itemId} load null`);
  }
}

test("one-time complete pairs match mixed belt decisions with reordered facts, shared names, changed version, new member, and single-operation evidence", () => {
  const belt = makeBelt();
  const setting = "one-time";

  const skillFacts = deepFreeze([
    {
      repo: SKILL_REPO_B,
      path: SKILL_PATH_CHANGED,
      commit: COMMIT_V2,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting,
        operations: ["download", "load"],
        itemId: SKILL_ID_CHANGED,
        approvedVersion: COMMIT_V1,
      }),
    },
    {
      repo: SKILL_REPO_A,
      path: SKILL_PATH_SHARED,
      commit: COMMIT_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting,
        operations: ["download", "load"],
        itemId: SKILL_ID_SHARED,
        approvedVersion: COMMIT_V1,
      }),
    },
  ]);

  const toolFactsDownload = deepFreeze([
    {
      server: "beta",
      name: "lookup",
      fingerprint: FP_BETA_V1,
      isNewItem: false,
      scan: "missing",
      evidence: makeEvidence({
        setting,
        operations: ["download"],
        itemId: "beta/lookup",
        approvedVersion: FP_BETA_V1,
      }),
    },
    {
      server: "alpha",
      name: "added",
      fingerprint: FP_NEW_V1,
      isNewItem: true,
      scan: "missing",
    },
    {
      server: "alpha",
      name: "lookup",
      fingerprint: FP_ALPHA_V1,
      isNewItem: false,
      scan: "missing",
      evidence: makeEvidence({
        setting,
        operations: ["download", "load"],
        itemId: "alpha/lookup",
        approvedVersion: FP_ALPHA_V1,
      }),
    },
  ]);

  const toolFactsLoad = deepFreeze([
    {
      server: "alpha",
      name: "lookup",
      fingerprint: FP_ALPHA_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting,
        operations: ["download", "load"],
        itemId: "alpha/lookup",
        approvedVersion: FP_ALPHA_V1,
      }),
    },
    {
      server: "beta",
      name: "lookup",
      fingerprint: FP_BETA_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting,
        operations: ["download"],
        itemId: "beta/lookup",
        approvedVersion: FP_BETA_V1,
      }),
    },
    {
      server: "alpha",
      name: "added",
      fingerprint: FP_NEW_V1,
      isNewItem: true,
      scan: "passed",
    },
  ]);

  const downloadDecisions = decideMixedBelt({
    belt,
    operation: "download",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    skillFacts: [...skillFacts].reverse(),
    toolFacts: toolFactsDownload,
  });

  const loadDecisions = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    skillFacts,
    toolFacts: toolFactsLoad,
  });

  const downloadFactsById = new Map([
    [
      SKILL_ID_SHARED,
      directFactsFromMixed(
        "download",
        setting,
        SKILL_ID_SHARED,
        COMMIT_V1,
        skillFacts[1],
      ),
    ],
    [
      SKILL_ID_CHANGED,
      directFactsFromMixed(
        "download",
        setting,
        SKILL_ID_CHANGED,
        COMMIT_V2,
        skillFacts[0],
      ),
    ],
    [
      "alpha/lookup",
      directFactsFromMixed(
        "download",
        setting,
        "alpha/lookup",
        FP_ALPHA_V1,
        toolFactsDownload[2],
      ),
    ],
    [
      "alpha/added",
      directFactsFromMixed(
        "download",
        setting,
        "alpha/added",
        FP_NEW_V1,
        toolFactsDownload[1],
      ),
    ],
    [
      "beta/lookup",
      directFactsFromMixed(
        "download",
        setting,
        "beta/lookup",
        FP_BETA_V1,
        toolFactsDownload[0],
      ),
    ],
  ]);

  const loadFactsById = new Map([
    [
      SKILL_ID_SHARED,
      directFactsFromMixed(
        "load",
        setting,
        SKILL_ID_SHARED,
        COMMIT_V1,
        skillFacts[1],
      ),
    ],
    [
      SKILL_ID_CHANGED,
      directFactsFromMixed(
        "load",
        setting,
        SKILL_ID_CHANGED,
        COMMIT_V2,
        skillFacts[0],
      ),
    ],
    [
      "alpha/lookup",
      directFactsFromMixed(
        "load",
        setting,
        "alpha/lookup",
        FP_ALPHA_V1,
        toolFactsLoad[0],
      ),
    ],
    [
      "alpha/added",
      directFactsFromMixed(
        "load",
        setting,
        "alpha/added",
        FP_NEW_V1,
        toolFactsLoad[2],
      ),
    ],
    [
      "beta/lookup",
      directFactsFromMixed(
        "load",
        setting,
        "beta/lookup",
        FP_BETA_V1,
        toolFactsLoad[1],
      ),
    ],
  ]);

  const rows = compareApprovalDownloadLoadStages({
    download: toStageItems(
      downloadDecisions,
      "download",
      setting,
      downloadFactsById,
    ),
    load: toStageItems(loadDecisions, "load", setting, loadFactsById),
  });

  const expectedRows = [
    {
      kind: "skill",
      itemId: SKILL_ID_SHARED,
      version: COMMIT_V1,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "skill",
      itemId: SKILL_ID_CHANGED,
      version: COMMIT_V2,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: true,
      download: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredChanged,
        requiresHumanApproval: true,
      },
      load: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredChanged,
        requiresHumanApproval: true,
      },
    },
    {
      kind: "tool",
      itemId: "alpha/lookup",
      version: FP_ALPHA_V1,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "tool",
      itemId: "alpha/added",
      version: FP_NEW_V1,
      match: "paired",
      downloadCoverage: "not-covered",
      requiresHumanReviewAtLoad: true,
      download: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredMissing,
        requiresHumanApproval: true,
      },
      load: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredMissing,
        requiresHumanApproval: true,
      },
    },
    {
      kind: "tool",
      itemId: "beta/lookup",
      version: FP_BETA_V1,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: true,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredMissing,
        requiresHumanApproval: true,
      },
    },
  ];

  assert.equal(rows.length, expectedRows.length);
  for (let i = 0; i < expectedRows.length; i += 1) {
    assertRowParity(
      rows[i],
      downloadDecisions[i],
      loadDecisions[i],
      expectedRows[i],
    );
  }
});

test("one-time-plus-updates and never-ask complete pairs agree between decideMixedBelt and compareApprovalDownloadLoadStages", () => {
  const belt = makeBelt();

  // one-time-plus-updates: changed version gets soft-warning, new member asks,
  // load-only evidence leaves download not-covered.
  const updatesSetting = "one-time-plus-updates";
  const updatesSkillFacts = deepFreeze([
    {
      repo: SKILL_REPO_B,
      path: SKILL_PATH_CHANGED,
      commit: COMMIT_V2,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting: updatesSetting,
        operations: ["download", "load"],
        itemId: SKILL_ID_CHANGED,
        approvedVersion: COMMIT_V1,
      }),
    },
    {
      repo: SKILL_REPO_A,
      path: SKILL_PATH_SHARED,
      commit: COMMIT_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting: updatesSetting,
        operations: ["download", "load"],
        itemId: SKILL_ID_SHARED,
        approvedVersion: COMMIT_V1,
      }),
    },
  ]);

  const updatesToolFacts = deepFreeze([
    {
      server: "beta",
      name: "lookup",
      fingerprint: FP_BETA_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting: updatesSetting,
        operations: ["load"],
        itemId: "beta/lookup",
        approvedVersion: FP_BETA_V1,
      }),
    },
    {
      server: "alpha",
      name: "lookup",
      fingerprint: FP_ALPHA_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting: updatesSetting,
        operations: ["download", "load"],
        itemId: "alpha/lookup",
        approvedVersion: FP_ALPHA_V1,
      }),
    },
    {
      server: "alpha",
      name: "added",
      fingerprint: FP_NEW_V1,
      isNewItem: true,
      scan: "passed",
      evidence: makeEvidence({
        setting: updatesSetting,
        operations: ["download", "load"],
        itemId: "alpha/added",
        approvedVersion: FP_BETA_V1,
      }),
    },
  ]);

  const updatesDownload = decideMixedBelt({
    belt,
    operation: "download",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: updatesSetting,
    skillFacts: updatesSkillFacts,
    toolFacts: updatesToolFacts,
  });
  const updatesLoad = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: updatesSetting,
    skillFacts: [...updatesSkillFacts].reverse(),
    toolFacts: [...updatesToolFacts].reverse(),
  });

  const updatesFacts = (op) =>
    new Map([
      [
        SKILL_ID_SHARED,
        directFactsFromMixed(
          op,
          updatesSetting,
          SKILL_ID_SHARED,
          COMMIT_V1,
          updatesSkillFacts[1],
        ),
      ],
      [
        SKILL_ID_CHANGED,
        directFactsFromMixed(
          op,
          updatesSetting,
          SKILL_ID_CHANGED,
          COMMIT_V2,
          updatesSkillFacts[0],
        ),
      ],
      [
        "alpha/lookup",
        directFactsFromMixed(
          op,
          updatesSetting,
          "alpha/lookup",
          FP_ALPHA_V1,
          updatesToolFacts[1],
        ),
      ],
      [
        "alpha/added",
        directFactsFromMixed(
          op,
          updatesSetting,
          "alpha/added",
          FP_NEW_V1,
          updatesToolFacts[2],
        ),
      ],
      [
        "beta/lookup",
        directFactsFromMixed(
          op,
          updatesSetting,
          "beta/lookup",
          FP_BETA_V1,
          updatesToolFacts[0],
        ),
      ],
    ]);

  const updatesRows = compareApprovalDownloadLoadStages({
    download: toStageItems(
      updatesDownload,
      "download",
      updatesSetting,
      updatesFacts("download"),
    ),
    load: toStageItems(
      updatesLoad,
      "load",
      updatesSetting,
      updatesFacts("load"),
    ),
  });

  const expectedUpdates = [
    {
      kind: "skill",
      itemId: SKILL_ID_SHARED,
      version: COMMIT_V1,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "skill",
      itemId: SKILL_ID_CHANGED,
      version: COMMIT_V2,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "soft-warning",
        reason: REASONS.softWarningChanged,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "soft-warning",
        reason: REASONS.softWarningChanged,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "tool",
      itemId: "alpha/lookup",
      version: FP_ALPHA_V1,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "tool",
      itemId: "alpha/added",
      version: FP_NEW_V1,
      match: "paired",
      downloadCoverage: "explicit-operation",
      requiresHumanReviewAtLoad: true,
      download: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredNew,
        requiresHumanApproval: true,
      },
      load: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredNew,
        requiresHumanApproval: true,
      },
    },
    {
      kind: "tool",
      itemId: "beta/lookup",
      version: FP_BETA_V1,
      match: "paired",
      downloadCoverage: "not-covered",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "approval-required",
        reason: REASONS.approvalRequiredMissing,
        requiresHumanApproval: true,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
  ];

  assert.equal(updatesRows.length, expectedUpdates.length);
  for (let i = 0; i < expectedUpdates.length; i += 1) {
    assertRowParity(
      updatesRows[i],
      updatesDownload[i],
      updatesLoad[i],
      expectedUpdates[i],
    );
  }

  // never-ask: load-only scope grant includes download, new item is allowed,
  // changed version produces soft-warning.
  const neverSetting = "never-ask";
  const neverEvidence = makeEvidence({
    setting: neverSetting,
    operations: ["load"],
    observedVersions: [
      { itemId: SKILL_ID_SHARED, version: COMMIT_V1 },
      { itemId: SKILL_ID_CHANGED, version: COMMIT_V1 },
      { itemId: "alpha/lookup", version: FP_ALPHA_V1 },
      { itemId: "beta/lookup", version: FP_BETA_V1 },
    ],
  });
  const neverSkillFacts = deepFreeze([
    {
      repo: SKILL_REPO_B,
      path: SKILL_PATH_CHANGED,
      commit: COMMIT_V2,
      isNewItem: false,
      scan: "passed",
    },
    {
      repo: SKILL_REPO_A,
      path: SKILL_PATH_SHARED,
      commit: COMMIT_V1,
      isNewItem: false,
      scan: "passed",
    },
  ]);
  const neverToolFacts = deepFreeze([
    {
      server: "beta",
      name: "lookup",
      fingerprint: FP_BETA_V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      server: "alpha",
      name: "added",
      fingerprint: FP_NEW_V1,
      isNewItem: true,
      scan: "passed",
    },
    {
      server: "alpha",
      name: "lookup",
      fingerprint: FP_ALPHA_V1,
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const neverDownload = decideMixedBelt({
    belt,
    operation: "download",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: neverSetting,
    evidence: neverEvidence,
    skillFacts: neverSkillFacts,
    toolFacts: neverToolFacts,
  });
  const neverLoad = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: neverSetting,
    evidence: neverEvidence,
    skillFacts: [...neverSkillFacts].reverse(),
    toolFacts: [...neverToolFacts].reverse(),
  });

  const neverFacts = (op) =>
    new Map([
      [
        SKILL_ID_SHARED,
        directFactsFromMixed(op, neverSetting, SKILL_ID_SHARED, COMMIT_V1, {
          ...neverSkillFacts[1],
          evidence: neverEvidence,
        }),
      ],
      [
        SKILL_ID_CHANGED,
        directFactsFromMixed(op, neverSetting, SKILL_ID_CHANGED, COMMIT_V2, {
          ...neverSkillFacts[0],
          evidence: neverEvidence,
        }),
      ],
      [
        "alpha/lookup",
        directFactsFromMixed(op, neverSetting, "alpha/lookup", FP_ALPHA_V1, {
          ...neverToolFacts[2],
          evidence: neverEvidence,
        }),
      ],
      [
        "alpha/added",
        directFactsFromMixed(op, neverSetting, "alpha/added", FP_NEW_V1, {
          ...neverToolFacts[1],
          evidence: neverEvidence,
        }),
      ],
      [
        "beta/lookup",
        directFactsFromMixed(op, neverSetting, "beta/lookup", FP_BETA_V1, {
          ...neverToolFacts[0],
          evidence: neverEvidence,
        }),
      ],
    ]);

  const neverRows = compareApprovalDownloadLoadStages({
    download: toStageItems(
      neverDownload,
      "download",
      neverSetting,
      neverFacts("download"),
    ),
    load: toStageItems(neverLoad, "load", neverSetting, neverFacts("load")),
  });

  const expectedNever = [
    {
      kind: "skill",
      itemId: SKILL_ID_SHARED,
      version: COMMIT_V1,
      match: "paired",
      downloadCoverage: "never-ask-download-inclusion",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "skill",
      itemId: SKILL_ID_CHANGED,
      version: COMMIT_V2,
      match: "paired",
      downloadCoverage: "never-ask-download-inclusion",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "soft-warning",
        reason: REASONS.softWarningChanged,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "soft-warning",
        reason: REASONS.softWarningChanged,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "tool",
      itemId: "alpha/lookup",
      version: FP_ALPHA_V1,
      match: "paired",
      downloadCoverage: "never-ask-download-inclusion",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "tool",
      itemId: "alpha/added",
      version: FP_NEW_V1,
      match: "paired",
      downloadCoverage: "never-ask-download-inclusion",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedNewScope,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedNewScope,
        requiresHumanApproval: false,
      },
    },
    {
      kind: "tool",
      itemId: "beta/lookup",
      version: FP_BETA_V1,
      match: "paired",
      downloadCoverage: "never-ask-download-inclusion",
      requiresHumanReviewAtLoad: false,
      download: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
      load: {
        outcome: "allowed",
        reason: REASONS.allowedExact,
        requiresHumanApproval: false,
      },
    },
  ];

  assert.equal(neverRows.length, expectedNever.length);
  for (let i = 0; i < expectedNever.length; i += 1) {
    assertRowParity(
      neverRows[i],
      neverDownload[i],
      neverLoad[i],
      expectedNever[i],
    );
  }
});

test("download-only and load-only stage entries remain unpaired without borrowing evidence", () => {
  const setting = "one-time";
  const downloadOnlyBelt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        package: "npm:@example-org/alpha-tools@1.0.0",
        tools: [{ name: "lookup", fingerprint: FP_ALPHA_V1 }],
      },
    ],
  });
  const loadOnlyBelt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "beta",
        package: "npm:@example-org/beta-tools@1.0.0",
        tools: [{ name: "lookup", fingerprint: FP_BETA_V1 }],
      },
    ],
  });

  const alphaFact = deepFreeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_ALPHA_V1,
    isNewItem: false,
    scan: "missing",
    evidence: makeEvidence({
      setting,
      operations: ["download"],
      itemId: "alpha/lookup",
      approvedVersion: FP_ALPHA_V1,
    }),
  });
  const betaFact = deepFreeze({
    server: "beta",
    name: "lookup",
    fingerprint: FP_BETA_V1,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      operations: ["load"],
      itemId: "beta/lookup",
      approvedVersion: FP_BETA_V1,
    }),
  });

  const [alphaDecision] = decideMixedBelt({
    belt: downloadOnlyBelt,
    operation: "download",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    skillFacts: [],
    toolFacts: [alphaFact],
  });
  const [betaDecision] = decideMixedBelt({
    belt: loadOnlyBelt,
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    skillFacts: [],
    toolFacts: [betaFact],
  });

  const rows = compareApprovalDownloadLoadStages({
    download: [
      {
        kind: "tool",
        itemId: "alpha/lookup",
        version: FP_ALPHA_V1,
        facts: directFactsFromMixed(
          "download",
          setting,
          "alpha/lookup",
          FP_ALPHA_V1,
          alphaFact,
        ),
        decision: decisionFields(alphaDecision),
      },
    ],
    load: [
      {
        kind: "tool",
        itemId: "beta/lookup",
        version: FP_BETA_V1,
        facts: directFactsFromMixed(
          "load",
          setting,
          "beta/lookup",
          FP_BETA_V1,
          betaFact,
        ),
        decision: decisionFields(betaDecision),
      },
    ],
  });

  assert.equal(rows.length, 2);
  assertRowParity(rows[0], alphaDecision, null, {
    kind: "tool",
    itemId: "alpha/lookup",
    version: FP_ALPHA_V1,
    match: "download-only",
    downloadCoverage: "explicit-operation",
    requiresHumanReviewAtLoad: false,
    download: {
      outcome: "allowed",
      reason: REASONS.allowedExact,
      requiresHumanApproval: false,
    },
    load: null,
  });
  assertRowParity(rows[1], null, betaDecision, {
    kind: "tool",
    itemId: "beta/lookup",
    version: FP_BETA_V1,
    match: "load-only",
    downloadCoverage: null,
    requiresHumanReviewAtLoad: false,
    download: null,
    load: {
      outcome: "allowed",
      reason: REASONS.allowedExact,
      requiresHumanApproval: false,
    },
  });
});

test("missing and conflicting facts stay unverified separately from complete pairs", () => {
  const belt = makeBelt();
  const setting = "one-time";

  const skillFacts = deepFreeze([
    // Missing SKILL_ID_SHARED completely.
    // Conflicting version for SKILL_ID_CHANGED (commit mismatch).
    {
      repo: SKILL_REPO_B,
      path: SKILL_PATH_CHANGED,
      commit: COMMIT_V1,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting,
        operations: ["download", "load"],
        itemId: SKILL_ID_CHANGED,
        approvedVersion: COMMIT_V1,
      }),
    },
  ]);

  const toolFacts = deepFreeze([
    // Duplicate/conflicting facts for alpha/lookup.
    {
      server: "alpha",
      name: "lookup",
      fingerprint: FP_ALPHA_V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      server: "alpha",
      name: "lookup",
      fingerprint: FP_ALPHA_V1,
      isNewItem: true,
      scan: "passed",
    },
    // Wrong fingerprint for alpha/added.
    {
      server: "alpha",
      name: "added",
      fingerprint: FP_WRONG,
      isNewItem: true,
      scan: "passed",
    },
    // Missing scan evidence for beta/lookup at load.
    {
      server: "beta",
      name: "lookup",
      fingerprint: FP_BETA_V1,
      isNewItem: false,
    },
  ]);

  const loadDecisions = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    skillFacts,
    toolFacts,
  });

  assert.equal(loadDecisions.length, 5);
  for (const decision of loadDecisions) {
    assert.equal(
      decision.outcome,
      "unverified",
      `${decision.itemId} should be unverified`,
    );
    assert.equal(
      decision.requiresHumanApproval,
      true,
      `${decision.itemId} must require human approval`,
    );
  }
  assert.equal(
    loadDecisions[0].reason,
    "Skill evidence is missing for this repository and path.",
  );
  assert.equal(
    loadDecisions[1].reason,
    "Skill commit evidence does not match the exact belt commit.",
  );
  assert.equal(
    loadDecisions[2].reason,
    "More than one tool fact matches this server and tool.",
  );
  assert.equal(
    loadDecisions[3].reason,
    "Tool fingerprint evidence does not match the exact belt fingerprint.",
  );
  assert.equal(
    loadDecisions[4].reason,
    "Scan evidence is missing for this named tool.",
  );

  // Separate comparison check for missing scan at load versus valid download scan.
  const betaDownloadFact = deepFreeze({
    operation: "download",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    itemId: "beta/lookup",
    currentVersion: FP_BETA_V1,
    isNewItem: false,
    scan: "missing",
    evidence: makeEvidence({
      setting,
      operations: ["download"],
      itemId: "beta/lookup",
      approvedVersion: FP_BETA_V1,
    }),
  });
  const betaLoadFact = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    itemId: "beta/lookup",
    currentVersion: FP_BETA_V1,
    isNewItem: false,
    scan: "missing",
    evidence: makeEvidence({
      setting,
      operations: ["load"],
      itemId: "beta/lookup",
      approvedVersion: FP_BETA_V1,
    }),
  });
  const [betaRow] = compareApprovalDownloadLoadStages({
    download: [
      {
        kind: "tool",
        itemId: "beta/lookup",
        version: FP_BETA_V1,
        facts: betaDownloadFact,
        decision: decideApproval(betaDownloadFact),
      },
    ],
    load: [
      {
        kind: "tool",
        itemId: "beta/lookup",
        version: FP_BETA_V1,
        facts: betaLoadFact,
        decision: decideApproval(betaLoadFact),
      },
    ],
  });
  assert.equal(betaRow.match, "paired");
  assert.equal(betaRow.download.outcome, "allowed");
  assert.equal(betaRow.load.outcome, "unverified");
  assert.equal(betaRow.load.reason, REASONS.unverifiedScan);
  assert.equal(betaRow.requiresHumanReviewAtLoad, true);
  assert.equal(betaRow.downloadDecisionMatchesRule, true);
  assert.equal(betaRow.loadDecisionMatchesRule, true);
});

test("failed scan pauses every identified item under every applicable setting, even with duplicate facts or valid evidence", () => {
  const belt = makeBelt();

  for (const setting of SETTINGS) {
    const sharedEvidence =
      setting === "never-ask"
        ? makeEvidence({
            setting,
            operations: ["load"],
            observedVersions: [
              { itemId: SKILL_ID_SHARED, version: COMMIT_V1 },
              { itemId: SKILL_ID_CHANGED, version: COMMIT_V2 },
              { itemId: "alpha/lookup", version: FP_ALPHA_V1 },
              { itemId: "alpha/added", version: FP_NEW_V1 },
              { itemId: "beta/lookup", version: FP_BETA_V1 },
            ],
          })
        : undefined;

    const itemEvidence = (itemId, version) =>
      sharedEvidence ??
      makeEvidence({
        setting,
        operations: ["download", "load"],
        itemId,
        approvedVersion: version,
      });

    const skillFacts = deepFreeze([
      {
        repo: SKILL_REPO_B,
        path: SKILL_PATH_CHANGED,
        commit: COMMIT_V2,
        isNewItem: false,
        scan: "failed",
        evidence: itemEvidence(SKILL_ID_CHANGED, COMMIT_V2),
      },
      // Duplicate skill fact where one exact-version fact has scan: "failed".
      {
        repo: SKILL_REPO_A,
        path: SKILL_PATH_SHARED,
        commit: COMMIT_V1,
        isNewItem: false,
        scan: "passed",
        evidence: itemEvidence(SKILL_ID_SHARED, COMMIT_V1),
      },
      {
        repo: SKILL_REPO_A,
        path: SKILL_PATH_SHARED,
        commit: COMMIT_V1,
        isNewItem: false,
        scan: "failed",
        evidence: itemEvidence(SKILL_ID_SHARED, COMMIT_V1),
      },
    ]);

    const toolFacts = deepFreeze([
      {
        server: "beta",
        name: "lookup",
        fingerprint: FP_BETA_V1,
        isNewItem: false,
        scan: "failed",
        evidence: itemEvidence("beta/lookup", FP_BETA_V1),
      },
      {
        server: "alpha",
        name: "added",
        fingerprint: FP_NEW_V1,
        isNewItem: true,
        scan: "failed",
        evidence: itemEvidence("alpha/added", FP_NEW_V1),
      },
      // Duplicate tool fact where one exact-version fact has scan: "failed".
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_ALPHA_V1,
        isNewItem: false,
        scan: "passed",
        evidence: itemEvidence("alpha/lookup", FP_ALPHA_V1),
      },
      {
        server: "alpha",
        name: "lookup",
        fingerprint: FP_ALPHA_V1,
        isNewItem: false,
        scan: "failed",
        evidence: itemEvidence("alpha/lookup", FP_ALPHA_V1),
      },
    ]);

    const downloadDecisions = decideMixedBelt({
      belt,
      operation: "download",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting,
      skillFacts,
      toolFacts,
    });
    const loadDecisions = decideMixedBelt({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting,
      skillFacts: [...skillFacts].reverse(),
      toolFacts: [...toolFacts].reverse(),
    });

    const expectedDownloadCoverage =
      setting === "never-ask"
        ? "never-ask-download-inclusion"
        : "explicit-operation";

    const buildFacts = (op) =>
      new Map([
        [
          SKILL_ID_SHARED,
          directFactsFromMixed(op, setting, SKILL_ID_SHARED, COMMIT_V1, {
            isNewItem: false,
            scan: "failed",
            evidence: itemEvidence(SKILL_ID_SHARED, COMMIT_V1),
          }),
        ],
        [
          SKILL_ID_CHANGED,
          directFactsFromMixed(op, setting, SKILL_ID_CHANGED, COMMIT_V2, {
            isNewItem: false,
            scan: "failed",
            evidence: itemEvidence(SKILL_ID_CHANGED, COMMIT_V2),
          }),
        ],
        [
          "alpha/lookup",
          directFactsFromMixed(op, setting, "alpha/lookup", FP_ALPHA_V1, {
            isNewItem: false,
            scan: "failed",
            evidence: itemEvidence("alpha/lookup", FP_ALPHA_V1),
          }),
        ],
        [
          "alpha/added",
          directFactsFromMixed(op, setting, "alpha/added", FP_NEW_V1, {
            isNewItem: true,
            scan: "failed",
            evidence: itemEvidence("alpha/added", FP_NEW_V1),
          }),
        ],
        [
          "beta/lookup",
          directFactsFromMixed(op, setting, "beta/lookup", FP_BETA_V1, {
            isNewItem: false,
            scan: "failed",
            evidence: itemEvidence("beta/lookup", FP_BETA_V1),
          }),
        ],
      ]);

    const rows = compareApprovalDownloadLoadStages({
      download: toStageItems(
        downloadDecisions,
        "download",
        setting,
        buildFacts("download"),
      ),
      load: toStageItems(loadDecisions, "load", setting, buildFacts("load")),
    });

    const expectedIds = [
      { kind: "skill", itemId: SKILL_ID_SHARED, version: COMMIT_V1 },
      { kind: "skill", itemId: SKILL_ID_CHANGED, version: COMMIT_V2 },
      { kind: "tool", itemId: "alpha/lookup", version: FP_ALPHA_V1 },
      { kind: "tool", itemId: "alpha/added", version: FP_NEW_V1 },
      { kind: "tool", itemId: "beta/lookup", version: FP_BETA_V1 },
    ];

    assert.equal(rows.length, expectedIds.length, setting);
    for (let i = 0; i < expectedIds.length; i += 1) {
      assertRowParity(rows[i], downloadDecisions[i], loadDecisions[i], {
        ...expectedIds[i],
        match: "paired",
        downloadCoverage: expectedDownloadCoverage,
        requiresHumanReviewAtLoad: true,
        download: {
          outcome: "paused",
          reason: REASONS.pausedFailedScan,
          requiresHumanApproval: true,
        },
        load: {
          outcome: "paused",
          reason: REASONS.pausedFailedScan,
          requiresHumanApproval: true,
        },
      });
    }
  }
});

test("comparison flags a supplied decision that disagrees with the direct rule", () => {
  const facts = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "one-time",
    itemId: "beta/lookup",
    currentVersion: FP_BETA_V1,
    isNewItem: false,
    scan: "failed",
  });
  const [row] = compareApprovalDownloadLoadStages({
    download: [],
    load: [
      {
        kind: "tool",
        itemId: "beta/lookup",
        version: FP_BETA_V1,
        facts,
        decision: {
          outcome: "allowed",
          reason: "stale caller claim",
          requiresHumanApproval: false,
        },
      },
    ],
  });
  assert.equal(row.match, "load-only");
  assert.equal(row.loadDecisionMatchesRule, false);
  assert.equal(row.requiresHumanReviewAtLoad, true);
  assert.deepEqual(row.load, {
    outcome: "paused",
    reason: REASONS.pausedFailedScan,
    requiresHumanApproval: true,
  });
});
