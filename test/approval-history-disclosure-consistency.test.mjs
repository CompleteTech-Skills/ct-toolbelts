import assert from "node:assert/strict";
import test from "node:test";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const VERSION = "sha256:" + "a".repeat(64);
const OTHER_VERSION = "sha256:" + "b".repeat(64);
const scopeId = "belt:review";

function evidence({
  scope = "belt",
  scopeId: evidenceScopeId = scope === "skill" ? "skill:writer" : scopeId,
  setting = "never-ask",
  operations = ["load"],
  itemId,
  approvedVersion,
  observedVersions = [],
} = {}) {
  return {
    valid: true,
    scope,
    scopeId: evidenceScopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(setting === "never-ask" ? { observedVersions } : {}),
  };
}

function facts(operation, itemId, overrides = {}) {
  return {
    operation,
    scope: "belt",
    scopeId,
    setting: "never-ask",
    itemId,
    currentVersion: VERSION,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: evidence({
      itemId,
      approvedVersion: OTHER_VERSION,
      observedVersions: [{ itemId, version: VERSION }],
    }),
    ...overrides,
  };
}

function disclosed(input) {
  return Object.fromEntries(
    discloseApprovalOperations(input).map(({ operation, status }) => [
      operation,
      status,
    ]),
  );
}

test("same-named tools on distinct servers keep history and disclosure item-specific", () => {
  for (const itemId of ["alpha/inspect", "beta/inspect"]) {
    const load = facts("load", itemId);
    const download = facts("download", itemId, {
      evidence: evidence({
        itemId,
        approvedVersion: OTHER_VERSION,
        observedVersions: [{ itemId, version: VERSION }],
        operations: ["load"],
      }),
    });

    const loadCoverage = explainApprovalVersionCoverage(load);
    assert.deepEqual(loadCoverage.decision, decideApproval(load));
    assert.equal(loadCoverage.decision.outcome, "allowed");
    assert.deepEqual(loadCoverage.matchingHistoryVersions, [VERSION]);
    assert.equal(loadCoverage.explicitApprovalVersion, null);
    assert.equal(loadCoverage.operationExplicitlyListed, true);

    const downloadCoverage = explainApprovalVersionCoverage(download);
    assert.deepEqual(downloadCoverage.decision, decideApproval(download));
    assert.equal(downloadCoverage.decision.outcome, "allowed");
    assert.deepEqual(downloadCoverage.matchingHistoryVersions, [VERSION]);
    assert.equal(downloadCoverage.explicitApprovalVersion, null);
    assert.equal(downloadCoverage.operationExplicitlyListed, false);
    assert.deepEqual(disclosed({ download, load }), {
      search: "not-assessed",
      download: "allowed",
      load: "allowed",
      unload: "not-assessed",
    });
  }

  const alphaOnlyHistory = facts("load", "beta/inspect", {
    evidence: evidence({
      itemId: "alpha/inspect",
      approvedVersion: OTHER_VERSION,
      observedVersions: [{ itemId: "alpha/inspect", version: VERSION }],
    }),
  });
  const explanation = explainApprovalVersionCoverage(alphaOnlyHistory);
  assert.equal(explanation.decision.outcome, "unverified");
  assert.deepEqual(explanation.matchingHistoryVersions, []);
  assert.equal(explanation.explicitApprovalVersion, null);
});

test("explicit download listing and never-ask load-implied download remain distinguishable", () => {
  const itemId = "gamma/fetch";
  const explicitlyListed = facts("download", itemId, {
    evidence: evidence({
      itemId,
      approvedVersion: OTHER_VERSION,
      observedVersions: [{ itemId, version: VERSION }],
      operations: ["download", "load"],
    }),
  });
  const implied = facts("download", itemId, {
    evidence: evidence({
      itemId,
      approvedVersion: OTHER_VERSION,
      observedVersions: [{ itemId, version: VERSION }],
      operations: ["load"],
    }),
  });

  for (const [input, listed] of [
    [explicitlyListed, true],
    [implied, false],
  ]) {
    const coverage = explainApprovalVersionCoverage(input);
    assert.deepEqual(coverage.decision, decideApproval(input));
    assert.equal(coverage.decision.outcome, "allowed");
    assert.equal(coverage.operationExplicitlyListed, listed);
    assert.equal(coverage.explicitApprovalVersion, null);
    assert.deepEqual(coverage.matchingHistoryVersions, [VERSION]);
    assert.equal(disclosed({ download: input }).download, "allowed");
  }
});

test("skill decisions expose operation-specific approval and never treat history as explicit", () => {
  const skillId = "skill:writer";
  const skillEvidence = evidence({
    scope: "skill",
    setting: "one-time-plus-updates",
    operations: ["load"],
    itemId: skillId,
    approvedVersion: OTHER_VERSION,
  });
  const load = {
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    setting: "one-time-plus-updates",
    itemId: skillId,
    currentVersion: VERSION,
    isNewItem: false,
    scan: "passed",
    evidence: skillEvidence,
  };
  const download = {
    ...load,
    operation: "download",
    scan: "missing",
  };

  const loadCoverage = explainApprovalVersionCoverage(load);
  assert.deepEqual(loadCoverage.decision, decideApproval(load));
  assert.equal(loadCoverage.decision.outcome, "soft-warning");
  assert.deepEqual(loadCoverage.matchingHistoryVersions, []);
  assert.equal(loadCoverage.explicitApprovalVersion, OTHER_VERSION);
  assert.equal(loadCoverage.operationExplicitlyListed, true);
  const downloadCoverage = explainApprovalVersionCoverage(download);
  assert.deepEqual(downloadCoverage.decision, decideApproval(download));
  assert.equal(downloadCoverage.decision.outcome, "approval-required");
  assert.equal(downloadCoverage.explicitApprovalVersion, null);
  assert.equal(downloadCoverage.operationExplicitlyListed, false);
  assert.deepEqual(disclosed({ download, load }), {
    search: "not-assessed",
    download: "approval-required",
    load: "update-warning",
    unload: "not-assessed",
  });
});

test("missing, uncertain and failed assessments stay visible to reviewers", () => {
  assert.deepEqual(disclosed({}), {
    search: "not-assessed",
    download: "not-assessed",
    load: "not-assessed",
    unload: "not-assessed",
  });

  const incomplete = facts("load", "delta/scan", { scan: "ambiguous" });
  assert.equal(
    explainApprovalVersionCoverage(incomplete).decision.outcome,
    "unverified",
  );
  assert.equal(disclosed({ load: incomplete }).load, "uncertain");

  const failed = facts("load", "delta/scan", { scan: "failed" });
  assert.equal(
    explainApprovalVersionCoverage(failed).decision.outcome,
    "paused",
  );
  assert.equal(disclosed({ load: failed }).load, "paused");

  const differentVersions = {
    download: facts("download", "delta/scan", { currentVersion: VERSION }),
    load: facts("load", "delta/scan", { currentVersion: OTHER_VERSION }),
  };
  assert.deepEqual(disclosed(differentVersions), {
    search: "not-assessed",
    download: "uncertain",
    load: "uncertain",
    unload: "not-assessed",
  });
});
