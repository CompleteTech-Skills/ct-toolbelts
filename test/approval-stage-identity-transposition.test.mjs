import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";

const vSkill =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const vAlpha =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const vBeta =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const beltScopeId = "belt:release-check";
const skillId = "skill:notes";
const toolAlphaId = "server-alpha/lint";
const toolBetaId = "server-beta/format";

function makeItem(kind, itemId, version, operation, factsOverrides = {}) {
  const facts = Object.freeze({
    operation,
    scope: "belt",
    scopeId: beltScopeId,
    setting: "one-time",
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    ...factsOverrides,
  });
  return Object.freeze({
    kind,
    itemId,
    version,
    facts,
    decision: decideApproval(facts),
  });
}

function outcomeTotals(items) {
  const counts = {};
  for (const item of items) {
    counts[item.decision.outcome] = (counts[item.decision.outcome] ?? 0) + 1;
  }
  return counts;
}

function rowKey(row) {
  return JSON.stringify([row.kind, row.itemId, row.version]);
}

function indexByKey(rows) {
  const map = new Map();
  for (const row of rows) {
    assert.equal(map.has(rowKey(row)), false, `duplicate row ${rowKey(row)}`);
    map.set(rowKey(row), row);
  }
  return map;
}

function assertMatchesDirect(actual, facts, label) {
  const expected = decideApproval(facts);
  assert.deepEqual(
    {
      outcome: actual.outcome,
      reason: actual.reason,
      requiresHumanApproval: actual.requiresHumanApproval,
    },
    expected,
    label,
  );
}

function buildDownloadStage() {
  // Each item has deliberately different operation coverage:
  // - skill:notes uses explicit ["download"] under one-time
  // - server-alpha/lint uses ["load"] under never-ask (download inclusion)
  // - server-beta/format uses ["download", "load"] under one-time-plus-updates
  const skill = makeItem("skill", skillId, vSkill, "download", {
    scope: "skill",
    scopeId: skillId,
    setting: "one-time",
    evidence: Object.freeze({
      valid: true,
      scope: "skill",
      scopeId: skillId,
      setting: "one-time",
      operations: Object.freeze(["download"]),
      itemId: skillId,
      approvedVersion: vSkill,
    }),
  });
  const toolAlpha = makeItem("tool", toolAlphaId, vAlpha, "download", {
    setting: "never-ask",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: beltScopeId,
      setting: "never-ask",
      operations: Object.freeze(["load"]),
      observedVersions: Object.freeze([
        Object.freeze({ itemId: toolAlphaId, version: vAlpha }),
      ]),
    }),
  });
  const toolBeta = makeItem("tool", toolBetaId, vBeta, "download", {
    setting: "one-time-plus-updates",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: beltScopeId,
      setting: "one-time-plus-updates",
      operations: Object.freeze(["download", "load"]),
      itemId: toolBetaId,
      approvedVersion: vAlpha,
    }),
  });
  return [skill, toolAlpha, toolBeta];
}

function buildLoadStage(alphaVersion, betaVersion, overrides = {}) {
  const skill = makeItem("skill", skillId, vSkill, "load", {
    scope: "skill",
    scopeId: skillId,
    setting: "one-time",
    evidence: Object.freeze({
      valid: true,
      scope: "skill",
      scopeId: skillId,
      setting: "one-time",
      operations: Object.freeze(["load"]),
      itemId: skillId,
      approvedVersion: vSkill,
    }),
  });
  const toolAlpha = makeItem("tool", toolAlphaId, alphaVersion, "load", {
    setting: "never-ask",
    scan: overrides.alphaScan ?? "passed",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: beltScopeId,
      setting: "never-ask",
      operations: Object.freeze(["load"]),
      observedVersions: Object.freeze([
        Object.freeze({ itemId: toolAlphaId, version: vAlpha }),
      ]),
    }),
  });
  const toolBeta = makeItem("tool", toolBetaId, betaVersion, "load", {
    setting: "one-time-plus-updates",
    scan: overrides.betaScan ?? "passed",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: beltScopeId,
      setting: "one-time-plus-updates",
      operations: Object.freeze(["load"]),
      itemId: toolBetaId,
      approvedVersion: vAlpha,
    }),
  });
  return [skill, toolAlpha, toolBeta];
}

test("transposed tool versions break exact pairings even when stage outcome totals match", () => {
  const download = buildDownloadStage();
  const transposedLoad = buildLoadStage(vBeta, vAlpha);

  const downloadTotals = outcomeTotals(download);
  const loadTotals = outcomeTotals(transposedLoad);
  assert.deepEqual(downloadTotals, { allowed: 2, "soft-warning": 1 });
  assert.deepEqual(loadTotals, downloadTotals);

  const rows = compareApprovalDownloadLoadStages({
    download,
    load: transposedLoad,
  });
  assert.equal(rows.length, 5);

  const byKey = indexByKey(rows);
  const expectedPairings = [
    ["skill", skillId, vSkill, "paired", "explicit-operation"],
    [
      "tool",
      toolAlphaId,
      vAlpha,
      "download-only",
      "never-ask-download-inclusion",
    ],
    ["tool", toolBetaId, vBeta, "download-only", "explicit-operation"],
    ["tool", toolAlphaId, vBeta, "load-only", null],
    ["tool", toolBetaId, vAlpha, "load-only", null],
  ];

  const downloadFactsByKey = new Map(
    download.map((item) => [rowKey(item), item.facts]),
  );
  const loadFactsByKey = new Map(
    transposedLoad.map((item) => [rowKey(item), item.facts]),
  );

  for (const [
    kind,
    itemId,
    version,
    match,
    expectedCoverage,
  ] of expectedPairings) {
    const k = JSON.stringify([kind, itemId, version]);
    const row = byKey.get(k);
    assert.ok(row, `missing row ${k}`);
    assert.equal(row.match, match, k);
    assert.equal(row.downloadCoverage, expectedCoverage, k);
    assert.equal(row.requiresHumanReviewAtLoad, false, k);

    const dlFacts = downloadFactsByKey.get(k);
    const ldFacts = loadFactsByKey.get(k);
    if (dlFacts) {
      assertMatchesDirect(row.download, dlFacts, `${k} download`);
      assert.equal(row.downloadDecisionMatchesRule, true, `${k} download rule`);
    } else {
      assert.equal(row.download, null, `${k} missing download counterpart`);
      assert.equal(row.downloadDecisionMatchesRule, null, `${k} download null`);
    }
    if (ldFacts) {
      assertMatchesDirect(row.load, ldFacts, `${k} load`);
      assert.equal(row.loadDecisionMatchesRule, true, `${k} load rule`);
    } else {
      assert.equal(row.load, null, `${k} missing load counterpart`);
      assert.equal(row.loadDecisionMatchesRule, null, `${k} load null`);
    }
  }
});

test("restoring original tool versions pairs all items with unchanged outcome totals", () => {
  const download = buildDownloadStage();
  const restoredLoad = buildLoadStage(vAlpha, vBeta);

  assert.deepEqual(outcomeTotals(download), { allowed: 2, "soft-warning": 1 });
  assert.deepEqual(outcomeTotals(restoredLoad), outcomeTotals(download));

  const rows = compareApprovalDownloadLoadStages({
    download,
    load: restoredLoad,
  });
  assert.equal(rows.length, 3);

  const byKey = indexByKey(rows);
  const expected = [
    ["skill", skillId, vSkill, "explicit-operation", "allowed", "allowed"],
    [
      "tool",
      toolAlphaId,
      vAlpha,
      "never-ask-download-inclusion",
      "allowed",
      "allowed",
    ],
    [
      "tool",
      toolBetaId,
      vBeta,
      "explicit-operation",
      "soft-warning",
      "soft-warning",
    ],
  ];

  for (const [
    kind,
    itemId,
    version,
    coverage,
    dlOutcome,
    ldOutcome,
  ] of expected) {
    const k = JSON.stringify([kind, itemId, version]);
    const row = byKey.get(k);
    assert.ok(row, `missing row ${k}`);
    assert.equal(row.match, "paired", k);
    assert.equal(row.downloadCoverage, coverage, k);
    assert.equal(row.download.outcome, dlOutcome, k);
    assert.equal(row.load.outcome, ldOutcome, k);
    assert.equal(row.requiresHumanReviewAtLoad, false, k);
    assert.equal(row.downloadDecisionMatchesRule, true, k);
    assert.equal(row.loadDecisionMatchesRule, true, k);
  }
});

test("failed load scan pauses the item and flags human review even under never-ask", () => {
  const download = buildDownloadStage();
  const failedLoad = buildLoadStage(vBeta, vAlpha, { alphaScan: "failed" });

  const rows = compareApprovalDownloadLoadStages({
    download,
    load: failedLoad,
  });
  const byKey = indexByKey(rows);
  const failedKey = JSON.stringify(["tool", toolAlphaId, vBeta]);
  const failedRow = byKey.get(failedKey);

  assert.ok(failedRow);
  assert.equal(failedRow.match, "load-only");
  assert.equal(failedRow.download, null);
  assert.equal(failedRow.load.outcome, "paused");
  assert.equal(failedRow.requiresHumanReviewAtLoad, true);
  assert.equal(failedRow.loadDecisionMatchesRule, true);
  assertMatchesDirect(failedRow.load, failedLoad[1].facts, "failed alpha load");

  // Sibling items keep their independent rule outcomes.
  const skillRow = byKey.get(JSON.stringify(["skill", skillId, vSkill]));
  assert.equal(skillRow.match, "paired");
  assert.equal(skillRow.load.outcome, "allowed");
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);
});

test("independent reordering of both stage lists yields identical pairings and decisions", () => {
  const download = buildDownloadStage();
  const load = buildLoadStage(vBeta, vAlpha);

  const baseline = compareApprovalDownloadLoadStages({ download, load });
  const baselineByKey = indexByKey(baseline);

  const downloadOrders = [
    [download[0], download[1], download[2]],
    [download[2], download[0], download[1]],
    [download[2], download[1], download[0]],
  ];
  const loadOrders = [
    [load[1], load[2], load[0]],
    [load[2], load[1], load[0]],
    [load[0], load[2], load[1]],
  ];

  for (const dlOrder of downloadOrders) {
    for (const ldOrder of loadOrders) {
      const reordered = compareApprovalDownloadLoadStages({
        download: dlOrder,
        load: ldOrder,
      });
      assert.equal(reordered.length, baseline.length);
      const reorderedByKey = indexByKey(reordered);
      assert.deepEqual(
        [...reorderedByKey.keys()].sort(),
        [...baselineByKey.keys()].sort(),
      );
      for (const [k, row] of reorderedByKey) {
        assert.deepEqual(row, baselineByKey.get(k), k);
      }
    }
  }
});

test("download-only missing coverage differs from explicit and never-ask inclusion", () => {
  const uncoveredDownload = makeItem("tool", toolBetaId, vBeta, "download", {
    setting: "one-time",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: beltScopeId,
      setting: "one-time",
      operations: Object.freeze(["load"]),
      itemId: toolBetaId,
      approvedVersion: vBeta,
    }),
  });
  const rows = compareApprovalDownloadLoadStages({
    download: [uncoveredDownload],
    load: [],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].match, "download-only");
  assert.equal(rows[0].downloadCoverage, "not-covered");
  assert.equal(rows[0].download.outcome, "approval-required");
  assert.equal(rows[0].load, null);
  assert.equal(rows[0].requiresHumanReviewAtLoad, false);
  assert.equal(rows[0].downloadDecisionMatchesRule, true);
  assert.equal(rows[0].loadDecisionMatchesRule, null);
  assertMatchesDirect(
    rows[0].download,
    uncoveredDownload.facts,
    "uncovered download",
  );
});
