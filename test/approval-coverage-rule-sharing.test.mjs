import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalEvidenceCoversOperation,
  decideApproval,
} from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";

const v1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const v2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const skillId = "skill:outline-helper";
const otherSkillId = "skill:summary-helper";
const beltId = "belt:docs-kit";
const toolA = "docs-server/find_section";
const toolB = "docs-server/check_links";

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: beltId,
    setting: "one-time",
    operations: ["load"],
    itemId: skillId,
    approvedVersion: v1,
    ...overrides,
  };
}

function makeFacts(operation, overrides = {}) {
  const base = {
    operation,
    scope: "belt",
    scopeId: beltId,
    setting: "one-time",
    ...overrides,
  };
  if (operation === "search") return base;
  return {
    itemId: skillId,
    currentVersion: v1,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    ...base,
  };
}

function makeStage(kind, id, version, operation, overrides = {}) {
  const facts = makeFacts(operation, {
    itemId: id,
    currentVersion: version,
    ...overrides,
  });
  return {
    kind,
    itemId: id,
    version,
    facts,
    decision: decideApproval(facts),
  };
}

test("shares coverage predicate across all four operations without collapsing stage boundaries", () => {
  for (const operation of ["search", "download", "load", "unload"]) {
    const matching = makeFacts(operation, {
      evidence: makeEvidence({ operations: [operation] }),
    });
    assert.equal(approvalEvidenceCoversOperation(matching), true, operation);
    assert.equal(decideApproval(matching).outcome, "allowed", operation);

    const wrongOperation = operation === "load" ? "unload" : "load";
    const mismatch = makeFacts(operation, {
      evidence: makeEvidence({ operations: [wrongOperation] }),
    });
    assert.equal(approvalEvidenceCoversOperation(mismatch), false, operation);
    assert.equal(
      decideApproval(mismatch).outcome,
      "approval-required",
      operation,
    );
  }

  const downloadStage = makeStage("skill", skillId, v1, "download", {
    evidence: makeEvidence({ operations: ["download"] }),
  });
  const loadStage = makeStage("skill", skillId, v1, "load", {
    evidence: makeEvidence({ operations: ["load"] }),
  });
  const [row] = compareApprovalDownloadLoadStages({
    download: [downloadStage],
    load: [loadStage],
  });
  assert.equal(row.match, "paired");
  assert.equal(row.downloadCoverage, "explicit-operation");
  assert.deepEqual(row.download, decideApproval(downloadStage.facts));
  assert.deepEqual(row.load, decideApproval(loadStage.facts));
  assert.equal(row.downloadDecisionMatchesRule, true);
  assert.equal(row.loadDecisionMatchesRule, true);

  assert.throws(
    () =>
      compareApprovalDownloadLoadStages({
        download: [
          {
            kind: "skill",
            itemId: skillId,
            version: v1,
            facts: makeFacts("search"),
            decision: decideApproval(makeFacts("search")),
          },
        ],
        load: [],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      compareApprovalDownloadLoadStages({
        download: [],
        load: [
          {
            kind: "skill",
            itemId: skillId,
            version: v1,
            facts: makeFacts("unload"),
            decision: decideApproval(makeFacts("unload")),
          },
        ],
      }),
    TypeError,
  );
});

test("keeps coverage distinct from pause, ask, and unverified decisions", () => {
  const failedDownload = makeStage("skill", skillId, v1, "download", {
    scan: "failed",
    evidence: makeEvidence({ operations: ["download"] }),
  });
  const failedLoad = makeStage("skill", skillId, v1, "load", {
    scan: "failed",
    evidence: makeEvidence({ operations: ["load"] }),
  });
  const [failedRow] = compareApprovalDownloadLoadStages({
    download: [failedDownload],
    load: [failedLoad],
  });
  assert.equal(approvalEvidenceCoversOperation(failedDownload.facts), true);
  assert.equal(failedRow.downloadCoverage, "explicit-operation");
  assert.equal(failedRow.download.outcome, "paused");
  assert.equal(approvalEvidenceCoversOperation(failedLoad.facts), true);
  assert.equal(failedRow.load.outcome, "paused");
  assert.equal(failedRow.requiresHumanReviewAtLoad, true);

  const changedVersion = makeStage("skill", skillId, v2, "load", {
    setting: "one-time",
    evidence: makeEvidence({
      setting: "one-time",
      operations: ["load"],
      approvedVersion: v1,
    }),
  });
  assert.equal(approvalEvidenceCoversOperation(changedVersion.facts), true);
  assert.equal(
    decideApproval(changedVersion.facts).outcome,
    "approval-required",
  );

  const missingLoadScan = makeStage("skill", skillId, v1, "load", {
    scan: "missing",
    evidence: makeEvidence({ operations: ["load"] }),
  });
  assert.equal(approvalEvidenceCoversOperation(missingLoadScan.facts), true);
  assert.equal(decideApproval(missingLoadScan.facts).outcome, "unverified");
});

test("preserves decision check order when checks fail before or after coverage", () => {
  const failedWithInvalidSetting = makeFacts("load", {
    scan: "failed",
    setting: "invalid-setting",
  });
  assert.equal(decideApproval(failedWithInvalidSetting).outcome, "paused");

  const missingEvidenceOnInvalidSkillNeverAsk = makeFacts("load", {
    scope: "skill",
    scopeId: skillId,
    setting: "never-ask",
    evidence: undefined,
  });
  assert.equal(
    decideApproval(missingEvidenceOnInvalidSkillNeverAsk).outcome,
    "unverified",
  );
  assert.match(
    decideApproval(missingEvidenceOnInvalidSkillNeverAsk).reason,
    /Never ask is not an available setting/,
  );

  const blankVersionWithValidEvidence = makeFacts("load", {
    currentVersion: "   ",
    evidence: makeEvidence({ operations: ["load"] }),
  });
  assert.equal(
    approvalEvidenceCoversOperation(blankVersionWithValidEvidence),
    true,
  );
  assert.equal(
    decideApproval(blankVersionWithValidEvidence).outcome,
    "unverified",
  );
});

test("evaluates exact versions and update policies consistently across direct and stage paths", () => {
  const exactDownload = makeStage("skill", skillId, v1, "download", {
    setting: "one-time",
    evidence: makeEvidence({ setting: "one-time", operations: ["download"] }),
  });
  const exactLoad = makeStage("skill", skillId, v1, "load", {
    setting: "one-time",
    evidence: makeEvidence({ setting: "one-time", operations: ["load"] }),
  });
  const updatedOneTime = makeStage("skill", skillId, v2, "load", {
    setting: "one-time",
    evidence: makeEvidence({ setting: "one-time", operations: ["load"] }),
  });
  const updatedPlus = makeStage("skill", skillId, v2, "load", {
    setting: "one-time-plus-updates",
    evidence: makeEvidence({
      setting: "one-time-plus-updates",
      operations: ["load"],
    }),
  });
  const updatedNeverAsk = makeStage("skill", skillId, v2, "load", {
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: skillId, version: v1 }],
    }),
  });

  const rows = compareApprovalDownloadLoadStages({
    download: [exactDownload],
    load: [exactLoad, updatedOneTime, updatedPlus, updatedNeverAsk],
  });
  assert.equal(rows[0].match, "paired");
  assert.equal(rows[0].download.outcome, "allowed");
  assert.equal(rows[0].load.outcome, "allowed");

  assert.equal(rows[1].match, "load-only");
  assert.equal(rows[1].load.outcome, "approval-required");
  assert.equal(rows[2].load.outcome, "soft-warning");
  assert.equal(rows[3].load.outcome, "soft-warning");
  assert.equal(rows[1].loadDecisionMatchesRule, true);
  assert.equal(rows[2].loadDecisionMatchesRule, true);
  assert.equal(rows[3].loadDecisionMatchesRule, true);
});

test("handles new belt members and separate named tools according to setting", () => {
  const newOneTime = makeStage("skill", otherSkillId, v1, "load", {
    setting: "one-time",
    isNewItem: true,
    evidence: makeEvidence({
      setting: "one-time",
      operations: ["load"],
      itemId: skillId,
    }),
  });
  const newPlus = makeStage("skill", otherSkillId, v1, "load", {
    setting: "one-time-plus-updates",
    isNewItem: true,
    evidence: makeEvidence({
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId: skillId,
    }),
  });
  const newNeverAsk = makeStage("skill", otherSkillId, v1, "load", {
    setting: "never-ask",
    isNewItem: true,
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
      itemId: undefined,
      approvedVersion: undefined,
    }),
  });

  const toolADownload = makeStage("tool", toolA, v1, "download", {
    setting: "one-time",
    evidence: makeEvidence({
      setting: "one-time",
      operations: ["download"],
      itemId: toolA,
    }),
  });
  const toolBDownload = makeStage("tool", toolB, v1, "download", {
    setting: "one-time",
    evidence: makeEvidence({
      setting: "one-time",
      operations: ["download"],
      itemId: toolA,
    }),
  });

  assert.equal(approvalEvidenceCoversOperation(toolADownload.facts), true);
  assert.equal(approvalEvidenceCoversOperation(toolBDownload.facts), false);
  assert.equal(approvalEvidenceCoversOperation(newOneTime.facts), false);
  assert.equal(approvalEvidenceCoversOperation(newPlus.facts), false);
  assert.equal(approvalEvidenceCoversOperation(newNeverAsk.facts), true);

  const rows = compareApprovalDownloadLoadStages({
    download: [toolADownload, toolBDownload],
    load: [newOneTime, newPlus, newNeverAsk],
  });
  assert.equal(rows[0].downloadCoverage, "explicit-operation");
  assert.equal(rows[0].download.outcome, "allowed");
  assert.equal(rows[1].downloadCoverage, "not-covered");
  assert.equal(rows[1].download.outcome, "approval-required");
  assert.equal(rows[2].load.outcome, "approval-required");
  assert.equal(rows[3].load.outcome, "approval-required");
  assert.equal(rows[4].load.outcome, "allowed");
});

test("limits download inclusion strictly to never-ask evidence that includes load", () => {
  const neverAskLoadOnly = makeEvidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: skillId, version: v1 }],
  });

  const downloadNeverAsk = makeStage("skill", skillId, v1, "download", {
    setting: "never-ask",
    evidence: neverAskLoadOnly,
  });
  const unloadNeverAsk = makeFacts("unload", {
    setting: "never-ask",
    evidence: neverAskLoadOnly,
  });
  const searchNeverAsk = makeFacts("search", {
    setting: "never-ask",
    evidence: neverAskLoadOnly,
  });
  const downloadOneTime = makeStage("skill", skillId, v1, "download", {
    setting: "one-time",
    evidence: makeEvidence({ setting: "one-time", operations: ["load"] }),
  });
  const downloadPlus = makeStage("skill", skillId, v1, "download", {
    setting: "one-time-plus-updates",
    evidence: makeEvidence({
      setting: "one-time-plus-updates",
      operations: ["load"],
    }),
  });
  const downloadNeverAskExplicit = makeStage("skill", skillId, v1, "download", {
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["download", "load"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: skillId, version: v1 }],
    }),
  });

  assert.equal(approvalEvidenceCoversOperation(downloadNeverAsk.facts), true);
  assert.equal(approvalEvidenceCoversOperation(unloadNeverAsk), false);
  assert.equal(approvalEvidenceCoversOperation(searchNeverAsk), false);
  assert.equal(approvalEvidenceCoversOperation(downloadOneTime.facts), false);
  assert.equal(approvalEvidenceCoversOperation(downloadPlus.facts), false);

  const rows = compareApprovalDownloadLoadStages({
    download: [
      downloadNeverAsk,
      downloadOneTime,
      downloadPlus,
      downloadNeverAskExplicit,
    ],
    load: [],
  });
  assert.equal(rows[0].downloadCoverage, "never-ask-download-inclusion");
  assert.equal(rows[0].download.outcome, "allowed");
  assert.equal(rows[1].downloadCoverage, "not-covered");
  assert.equal(rows[1].download.outcome, "approval-required");
  assert.equal(rows[2].downloadCoverage, "not-covered");
  assert.equal(rows[2].download.outcome, "approval-required");
  assert.equal(rows[3].downloadCoverage, "explicit-operation");
  assert.equal(rows[3].download.outcome, "allowed");
});

test("supports only one-time and one-time-plus-updates for a single skill", () => {
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const dl = makeStage("skill", skillId, v1, "download", {
      scope: "skill",
      scopeId: skillId,
      setting,
      evidence: makeEvidence({
        scope: "skill",
        scopeId: skillId,
        setting,
        operations: ["download"],
      }),
    });
    const ld = makeStage("skill", skillId, v1, "load", {
      scope: "skill",
      scopeId: skillId,
      setting,
      evidence: makeEvidence({
        scope: "skill",
        scopeId: skillId,
        setting,
        operations: ["load"],
      }),
    });
    const [row] = compareApprovalDownloadLoadStages({
      download: [dl],
      load: [ld],
    });
    assert.equal(row.downloadCoverage, "explicit-operation", setting);
    assert.equal(row.download.outcome, "allowed", setting);
    assert.equal(row.load.outcome, "allowed", setting);
  }

  const skillNeverAskEvidence = makeEvidence({
    scope: "skill",
    scopeId: skillId,
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const skillNeverAskDownload = makeStage("skill", skillId, v1, "download", {
    scope: "skill",
    scopeId: skillId,
    setting: "never-ask",
    evidence: skillNeverAskEvidence,
  });
  const skillNeverAskLoad = makeStage("skill", skillId, v1, "load", {
    scope: "skill",
    scopeId: skillId,
    setting: "never-ask",
    evidence: skillNeverAskEvidence,
  });
  assert.equal(
    approvalEvidenceCoversOperation(skillNeverAskDownload.facts),
    true,
  );
  const [row] = compareApprovalDownloadLoadStages({
    download: [skillNeverAskDownload],
    load: [skillNeverAskLoad],
  });
  assert.equal(row.downloadCoverage, "never-ask-download-inclusion");
  assert.equal(row.download.outcome, "unverified");
  assert.equal(row.load.outcome, "unverified");
  assert.equal(row.requiresHumanReviewAtLoad, true);
});

test("rejects missing, invalid, mismatched, and sparse evidence without side effects", () => {
  const sparseOps = ["download", "load"];
  delete sparseOps[1];

  const cases = [
    ["absent evidence", undefined],
    ["invalid flag", makeEvidence({ valid: false, operations: ["download"] })],
    [
      "wrong scope",
      makeEvidence({ scope: "source", operations: ["download"] }),
    ],
    [
      "wrong scopeId",
      makeEvidence({ scopeId: "belt:other", operations: ["download"] }),
    ],
    [
      "wrong setting",
      makeEvidence({ setting: "never-ask", operations: ["download"] }),
    ],
    [
      "wrong itemId",
      makeEvidence({ itemId: otherSkillId, operations: ["download"] }),
    ],
    ["sparse operations", makeEvidence({ operations: sparseOps })],
    [
      "unknown operation entry",
      makeEvidence({ operations: ["download", "approve"] }),
    ],
  ];

  for (const [label, evidence] of cases) {
    const dl = makeStage("skill", skillId, v1, "download", { evidence });
    const snapshot = JSON.stringify(dl.facts);
    assert.equal(approvalEvidenceCoversOperation(dl.facts), false, label);
    const [row] = compareApprovalDownloadLoadStages({
      download: [dl],
      load: [],
    });
    assert.equal(row.downloadCoverage, "not-covered", label);
    assert.equal(row.download.outcome, "approval-required", label);
    assert.equal(JSON.stringify(dl.facts), snapshot, label);
  }
});

test("failed scan pauses under every setting for both download and load", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const evidence = makeEvidence({
      setting,
      operations: ["load"],
      ...(setting === "never-ask"
        ? { itemId: undefined, approvedVersion: undefined }
        : {}),
    });
    const download = makeStage("skill", skillId, v1, "download", {
      setting,
      scan: "failed",
      evidence,
    });
    const load = makeStage("skill", skillId, v1, "load", {
      setting,
      scan: "failed",
      evidence,
    });
    const [row] = compareApprovalDownloadLoadStages({
      download: [download],
      load: [load],
    });
    assert.equal(row.download.outcome, "paused", setting);
    assert.equal(row.load.outcome, "paused", setting);
    assert.equal(row.requiresHumanReviewAtLoad, true, setting);
  }
});
