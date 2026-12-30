import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";

const v1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const v2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const itemId = "skill:writer";

function evidence(setting, operation, overrides = {}) {
  const scope = setting === "never-ask" ? "belt" : "skill";
  const scopeId = setting === "never-ask" ? "belt:writing" : itemId;
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [operation],
    itemId,
    approvedVersion: v1,
    ...(setting === "never-ask" ? { operations: ["load"] } : {}),
    ...overrides,
  };
}

function stage(kind, id, version, operation, overrides = {}) {
  const setting = overrides.setting ?? "one-time";
  const baseEvidence = evidence(setting, operation, {
    ...(overrides.evidenceOverrides ?? {}),
  });
  const facts = {
    operation,
    scope: setting === "never-ask" ? "belt" : "skill",
    scopeId: setting === "never-ask" ? "belt:writing" : id,
    setting,
    itemId: id,
    currentVersion: version,
    isNewItem: overrides.isNewItem ?? false,
    scan: overrides.scan ?? (operation === "download" ? "missing" : "passed"),
    ...(overrides.includeEvidence === false ? {} : { evidence: baseEvidence }),
    ...(overrides.facts ?? {}),
  };
  return { kind, itemId: id, version, facts, decision: decideApproval(facts) };
}

test("pairs exact skill and named tool versions and marks load review", () => {
  const toolId = "docs/search";
  const download = [
    stage("skill", itemId, v1, "download"),
    stage("tool", toolId, v1, "download", {
      facts: { scopeId: "belt:writing", scope: "belt" },
      evidenceOverrides: {
        scope: "belt",
        scopeId: "belt:writing",
        itemId: toolId,
      },
    }),
  ];
  const load = [
    stage("skill", itemId, v1, "load", {
      evidenceOverrides: { operations: ["load"] },
    }),
    stage("tool", toolId, v1, "load", {
      facts: { scopeId: "belt:writing", scope: "belt" },
      evidenceOverrides: {
        scope: "belt",
        scopeId: "belt:writing",
        itemId: toolId,
        operations: ["load"],
      },
    }),
  ];
  const rows = compareApprovalDownloadLoadStages({ download, load });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.match === "paired"));
  assert.ok(rows.every((row) => row.download.outcome === "allowed"));
  assert.ok(rows.every((row) => row.load.outcome === "allowed"));
  assert.ok(rows.every((row) => row.downloadDecisionMatchesRule));
  assert.ok(rows.every((row) => row.loadDecisionMatchesRule));
  assert.ok(rows.every((row) => !row.requiresHumanReviewAtLoad));
});

test("missing evidence is expected before retrieval; load missing and failed facts need review", () => {
  const download = stage("skill", itemId, v1, "download", {
    scan: "missing",
    evidenceOverrides: { operations: ["download"] },
  });
  const loadMissing = stage("skill", itemId, v1, "load", { scan: "missing" });
  const loadFailed = stage("skill", itemId, "v-failed", "load", {
    scan: "failed",
  });
  const rows = compareApprovalDownloadLoadStages({
    download: [download],
    load: [loadMissing, loadFailed],
  });
  assert.equal(rows[0].download.outcome, "allowed");
  assert.equal(rows[0].load.outcome, "unverified");
  assert.equal(rows[0].requiresHumanReviewAtLoad, true);
  assert.equal(rows[1].match, "load-only");
  assert.equal(rows[1].load.outcome, "paused");
  assert.equal(rows[1].requiresHumanReviewAtLoad, true);
});

test("failed load scans pause under every approval setting", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const failed = stage("skill", itemId, v1, "load", {
      setting,
      scan: "failed",
      ...(setting === "never-ask"
        ? { facts: { scope: "belt", scopeId: "belt:writing" } }
        : {}),
    });
    const [row] = compareApprovalDownloadLoadStages({
      download: [],
      load: [failed],
    });
    assert.equal(row.load.outcome, "paused", setting);
    assert.equal(row.requiresHumanReviewAtLoad, true, setting);
  }
});

test("load evidence is evaluated independently from download evidence", () => {
  const downloadEvidence = evidence("one-time", "download");
  const download = stage("skill", itemId, v1, "download", {
    evidenceOverrides: downloadEvidence,
  });
  const load = stage("skill", itemId, v1, "load", { includeEvidence: false });
  const [row] = compareApprovalDownloadLoadStages({
    download: [download],
    load: [load],
  });
  assert.equal(row.download.outcome, "allowed");
  assert.equal(row.load.outcome, "approval-required");
  assert.equal(row.requiresHumanReviewAtLoad, true);
});

test("never ask distinguishes documented download inclusion from explicit coverage", () => {
  const download = stage("skill", itemId, v1, "download", {
    setting: "never-ask",
    evidenceOverrides: { operations: ["load"] },
  });
  const load = stage("skill", itemId, v1, "load", {
    setting: "never-ask",
    evidenceOverrides: { operations: ["load"] },
  });
  const [row] = compareApprovalDownloadLoadStages({
    download: [download],
    load: [load],
  });
  assert.equal(row.download.outcome, "allowed");
  assert.equal(row.downloadCoverage, "never-ask-download-inclusion");
  assert.equal(row.load.outcome, "allowed");
});

test("download coverage requires evidence that matches the direct approval rule", () => {
  const cases = [
    ["invalid evidence", { valid: false }],
    ["different item", { itemId: "skill:other" }],
    ["different scope id", { scopeId: "skill:other" }],
    [
      "never ask evidence with one-time facts",
      {
        setting: "never-ask",
        operations: ["load"],
      },
    ],
  ];

  for (const [name, evidenceOverrides] of cases) {
    const download = stage("skill", itemId, v1, "download", {
      evidenceOverrides,
    });
    const [row] = compareApprovalDownloadLoadStages({
      download: [download],
      load: [],
    });
    assert.equal(row.download.outcome, "approval-required", name);
    assert.equal(row.downloadCoverage, "not-covered", name);
  }
});

test("download coverage rejects sparse operation evidence", () => {
  const sparseOperations = ["download", "load"];
  delete sparseOperations[1];
  const download = stage("skill", itemId, v1, "download", {
    evidenceOverrides: { operations: sparseOperations },
  });
  const [row] = compareApprovalDownloadLoadStages({
    download: [download],
    load: [],
  });
  assert.equal(row.download.outcome, "approval-required");
  assert.equal(row.downloadCoverage, "not-covered");
});

test("changed pins stay unmatched and each stage follows the direct update and sibling rules", () => {
  const download = stage("skill", itemId, v1, "download", {
    evidenceOverrides: { operations: ["download", "load"] },
  });
  const changedPin = stage("skill", itemId, v2, "load", {
    evidenceOverrides: { operations: ["load"] },
  });
  const siblingId = "skill:reviewer";
  const siblingEvidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:writing",
    setting: "never-ask",
    operations: ["load"],
  };
  const sibling = stage("skill", siblingId, v1, "load", {
    setting: "never-ask",
    isNewItem: true,
    evidenceOverrides: siblingEvidence,
    facts: { scope: "belt", scopeId: "belt:writing" },
  });
  const rows = compareApprovalDownloadLoadStages({
    download: [download],
    load: [changedPin, sibling],
  });
  assert.deepEqual(
    rows.map((row) => row.match),
    ["download-only", "load-only", "load-only"],
  );
  assert.equal(rows[0].download.outcome, "allowed");
  assert.equal(rows[1].load.outcome, "approval-required");
  assert.equal(rows[2].load.outcome, "allowed");
  assert.ok(
    rows.filter((row) => row.load).every((row) => row.loadDecisionMatchesRule),
  );
});

test("one time plus updates warns on an updated pin and asks for a new sibling", () => {
  const updated = stage("skill", itemId, v2, "load", {
    setting: "one-time-plus-updates",
    evidenceOverrides: {
      operations: ["load"],
      approvedVersion: v1,
    },
  });
  const siblingId = "skill:reviewer";
  const sibling = stage("tool", "docs/search", v1, "load", {
    setting: "one-time-plus-updates",
    isNewItem: true,
    facts: { scope: "belt", scopeId: "belt:writing" },
    evidenceOverrides: {
      scope: "belt",
      scopeId: "belt:writing",
      itemId: siblingId,
      operations: ["load"],
    },
  });
  const rows = compareApprovalDownloadLoadStages({
    download: [],
    load: [updated, sibling],
  });
  assert.equal(rows[0].load.outcome, "soft-warning");
  assert.equal(rows[0].requiresHumanReviewAtLoad, false);
  assert.equal(rows[1].load.outcome, "approval-required");
  assert.equal(rows[1].requiresHumanReviewAtLoad, true);
  assert.ok(rows.every((row) => row.loadDecisionMatchesRule));
});

test("flags intermediate decisions that disagree with direct rules", () => {
  const download = stage("skill", itemId, v1, "download", {
    evidenceOverrides: { operations: ["download"] },
  });
  const tampered = {
    ...download,
    decision: { ...download.decision, outcome: "paused" },
  };
  const [row] = compareApprovalDownloadLoadStages({
    download: [tampered],
    load: [],
  });
  assert.equal(row.downloadDecisionMatchesRule, false);
});
