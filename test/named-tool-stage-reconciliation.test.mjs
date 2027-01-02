import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const SCOPE_ID = "belt:stage-reconciliation";

function evidence(
  itemId,
  operations = ["download", "load"],
  approvedVersion = FP_1,
) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    operations,
    itemId,
    approvedVersion,
  };
}

function belt(serverOrder, changedFingerprint = FP_1) {
  const servers = {
    alpha: [
      { name: "shared", fingerprint: FP_1 },
      { name: "detail", fingerprint: changedFingerprint },
    ],
    beta: [{ name: "shared", fingerprint: FP_3 }],
  };
  return {
    items: serverOrder.map((server) => ({
      kind: "tool",
      server,
      tools: servers[server],
    })),
  };
}

function factsFor(
  decision,
  operation,
  toolFacts,
  setting = "one-time-plus-updates",
) {
  const fact = toolFacts.find(
    (candidate) => `${candidate.server}/${candidate.name}` === decision.itemId,
  );
  assert.ok(fact, `facts exist for ${decision.itemId}`);
  return {
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    itemId: decision.itemId,
    currentVersion: decision.fingerprint,
    isNewItem: fact.isNewItem,
    scan: fact.scan,
    ...(Object.hasOwn(fact, "evidence") ? { evidence: fact.evidence } : {}),
  };
}

function stageItems(decisions, operation, toolFacts) {
  return decisions.map((decision) => {
    const facts = factsFor(decision, operation, toolFacts);
    return {
      kind: "tool",
      itemId: decision.itemId,
      version: decision.fingerprint,
      facts,
      decision: decideApproval(facts),
    };
  });
}

function decisionInputs(
  operation,
  stageBelt,
  toolFacts,
  setting = "one-time-plus-updates",
) {
  return decideNamedTools({
    belt: stageBelt,
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    toolFacts,
  });
}

test("named tool decisions reconcile across reordered download and load stages", () => {
  const downloadFacts = [
    {
      server: "alpha",
      name: "shared",
      isNewItem: false,
      scan: "missing",
      evidence: evidence("alpha/shared"),
    },
    {
      server: "alpha",
      name: "detail",
      isNewItem: false,
      scan: "missing",
      evidence: evidence("alpha/detail"),
    },
    {
      server: "beta",
      name: "shared",
      isNewItem: false,
      scan: "missing",
      evidence: evidence("beta/shared", ["download", "load"], FP_3),
    },
  ];
  const loadFacts = [
    {
      server: "beta",
      name: "shared",
      isNewItem: false,
      scan: "passed",
      evidence: evidence("beta/shared", ["download", "load"], FP_3),
    },
    {
      server: "alpha",
      name: "shared",
      isNewItem: false,
      scan: "passed",
      evidence: evidence("alpha/shared"),
    },
    // Evidence is explicitly absent for this different tool.
    {
      server: "alpha",
      name: "detail",
      isNewItem: false,
      scan: "passed",
      evidence: undefined,
    },
  ];

  const downloadDecisions = decisionInputs(
    "download",
    belt(["alpha", "beta"]),
    downloadFacts,
  );
  const loadDecisions = decisionInputs(
    "load",
    belt(["beta", "alpha"], FP_2),
    loadFacts,
  );
  const rows = compareApprovalDownloadLoadStages({
    download: stageItems(downloadDecisions, "download", downloadFacts),
    load: stageItems(loadDecisions, "load", loadFacts),
  });

  assert.deepEqual(
    downloadDecisions.map(({ itemId }) => itemId),
    ["alpha/shared", "alpha/detail", "beta/shared"],
  );
  assert.deepEqual(
    loadDecisions.map(({ itemId }) => itemId),
    ["beta/shared", "alpha/shared", "alpha/detail"],
  );
  assert.deepEqual(
    rows.map(({ itemId, version, match }) => [itemId, version, match]),
    [
      ["alpha/shared", FP_1, "paired"],
      ["alpha/detail", FP_1, "download-only"],
      ["beta/shared", FP_3, "paired"],
      ["alpha/detail", FP_2, "load-only"],
    ],
  );

  const shared = rows.find((row) => row.itemId === "alpha/shared");
  const unchangedShared = rows.find((row) => row.itemId === "beta/shared");
  const oldDetail = rows.find(
    (row) => row.itemId === "alpha/detail" && row.version === FP_1,
  );
  const changedDetail = rows.find(
    (row) => row.itemId === "alpha/detail" && row.version === FP_2,
  );
  assert.equal(shared.download.outcome, "allowed");
  assert.equal(shared.load.outcome, "allowed");
  assert.equal(unchangedShared.load.outcome, "allowed");
  assert.equal(oldDetail.download.outcome, "allowed");
  assert.equal(changedDetail.load.outcome, "approval-required");
  assert.equal(changedDetail.requiresHumanReviewAtLoad, true);
  assert.ok(rows.every((row) => row.downloadDecisionMatchesRule !== false));
  assert.ok(rows.every((row) => row.loadDecisionMatchesRule !== false));

  // A version update with explicit coverage keeps the one-time-plus-updates warning.
  const coveredUpdateFacts = loadFacts.map((fact) =>
    fact.server === "alpha" && fact.name === "detail"
      ? { ...fact, evidence: evidence("alpha/detail") }
      : fact,
  );
  const coveredLoadDecisions = decisionInputs(
    "load",
    belt(["beta", "alpha"], FP_2),
    coveredUpdateFacts,
  );
  const coveredRows = compareApprovalDownloadLoadStages({
    download: stageItems(downloadDecisions, "download", downloadFacts),
    load: stageItems(coveredLoadDecisions, "load", coveredUpdateFacts),
  });
  const warning = coveredRows.find(
    (row) => row.itemId === "alpha/detail" && row.version === FP_2,
  );
  assert.equal(warning.load.outcome, "soft-warning");
  assert.equal(warning.requiresHumanReviewAtLoad, false);
  assert.equal(warning.loadDecisionMatchesRule, true);
});

test("missing required identity evidence cannot reconcile to a positive decision", () => {
  const toolFacts = [
    { server: "alpha", name: "shared", isNewItem: false, scan: "passed" },
  ];
  const [named] = decisionInputs("load", belt(["alpha"]), toolFacts);
  const [row] = compareApprovalDownloadLoadStages({
    download: [],
    load: stageItems([named], "load", toolFacts),
  });

  assert.equal(named.itemId, "alpha/shared");
  assert.equal(named.outcome, "approval-required");
  assert.equal(row.load.outcome, "approval-required");
  assert.equal(row.loadDecisionMatchesRule, true);
  assert.equal(row.requiresHumanReviewAtLoad, true);
});

test("never-ask load coverage includes download without calling it explicit download coverage", () => {
  const toolFacts = [
    {
      server: "alpha",
      name: "shared",
      isNewItem: false,
      scan: "missing",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "alpha/shared", version: FP_1 }],
      },
    },
  ];
  const [named] = decisionInputs(
    "download",
    belt(["alpha"]),
    toolFacts,
    "never-ask",
  );
  const facts = {
    operation: "download",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    itemId: named.itemId,
    currentVersion: named.fingerprint,
    isNewItem: false,
    scan: "missing",
    evidence: toolFacts[0].evidence,
  };
  const [row] = compareApprovalDownloadLoadStages({
    download: [
      {
        kind: "tool",
        itemId: named.itemId,
        version: named.fingerprint,
        facts,
        decision: decideApproval(facts),
      },
    ],
    load: [],
  });

  assert.equal(named.outcome, "allowed");
  assert.equal(row.download.outcome, "allowed");
  assert.equal(row.downloadCoverage, "never-ask-download-inclusion");
  assert.notEqual(row.downloadCoverage, "explicit-operation");
  assert.equal(row.downloadDecisionMatchesRule, true);
});
