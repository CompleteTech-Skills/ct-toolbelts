import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const scopeId = "belt:docs";
const server = "docs-server";
const toolName = "lookup";
const v1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const v2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

function beltWithTool(fingerprint) {
  return {
    items: [
      {
        kind: "tool",
        server,
        package: "npm:@example/docs-server@1.0.0",
        tools: [{ name: toolName, fingerprint }],
      },
    ],
  };
}

function namedToolDecision(operation, fingerprint, setting, factOverrides) {
  const [decision] = decideNamedTools({
    belt: beltWithTool(fingerprint),
    operation,
    scope: "belt",
    scopeId,
    setting,
    toolFacts: [
      {
        server,
        name: toolName,
        isNewItem: false,
        scan: operation === "download" ? "missing" : "passed",
        ...factOverrides,
      },
    ],
  });
  return decision;
}

function stageItem(kind, itemId, version, facts, displayedDecision) {
  return {
    kind,
    itemId,
    version,
    facts,
    decision: displayedDecision ?? decideApproval(facts),
  };
}

function rowKey(row) {
  return `${row.kind}|${row.itemId}|${row.version}`;
}

function byKey(rows) {
  return new Map(rows.map((row) => [rowKey(row), row]));
}

test("colliding skill and named-tool IDs stay paired separately at the same version", () => {
  const toolDownloadDecision = namedToolDecision("download", v1, "one-time", {
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time",
      operations: ["download"],
      itemId: `${server}/${toolName}`,
      approvedVersion: v1,
    },
  });
  const collidingId = toolDownloadDecision.itemId;
  assert.equal(collidingId, `${server}/${toolName}`);

  const toolDownloadFacts = {
    operation: "download",
    scope: "belt",
    scopeId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time",
      operations: ["download"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };
  const toolLoadFacts = {
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time",
      operations: ["load"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };
  const skillDownloadFacts = {
    operation: "download",
    scope: "skill",
    scopeId: collidingId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: undefined,
  };
  const skillLoadFacts = {
    operation: "load",
    scope: "skill",
    scopeId: collidingId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: collidingId,
      setting: "one-time",
      operations: ["load"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };

  assert.deepEqual(
    {
      outcome: toolDownloadDecision.outcome,
      reason: toolDownloadDecision.reason,
      requiresHumanApproval: toolDownloadDecision.requiresHumanApproval,
    },
    decideApproval(toolDownloadFacts),
  );

  const rows = compareApprovalDownloadLoadStages({
    download: [
      stageItem("skill", collidingId, v1, skillDownloadFacts),
      stageItem(
        "tool",
        collidingId,
        v1,
        toolDownloadFacts,
        toolDownloadDecision,
      ),
    ],
    load: [
      stageItem("tool", collidingId, v1, toolLoadFacts),
      stageItem("skill", collidingId, v1, skillLoadFacts),
    ],
  });

  assert.equal(rows.length, 2);
  const indexed = byKey(rows);
  const skillRow = indexed.get(`skill|${collidingId}|${v1}`);
  const toolRow = indexed.get(`tool|${collidingId}|${v1}`);

  assert.ok(skillRow);
  assert.ok(toolRow);
  assert.equal(skillRow.match, "paired");
  assert.equal(toolRow.match, "paired");

  assert.deepEqual(skillRow.download, decideApproval(skillDownloadFacts));
  assert.deepEqual(skillRow.load, decideApproval(skillLoadFacts));
  assert.equal(skillRow.download.outcome, "approval-required");
  assert.equal(skillRow.downloadCoverage, "not-covered");
  assert.equal(skillRow.load.outcome, "allowed");
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);
  assert.equal(skillRow.downloadDecisionMatchesRule, true);
  assert.equal(skillRow.loadDecisionMatchesRule, true);

  assert.deepEqual(toolRow.download, decideApproval(toolDownloadFacts));
  assert.deepEqual(toolRow.load, decideApproval(toolLoadFacts));
  assert.equal(toolRow.download.outcome, "allowed");
  assert.equal(toolRow.downloadCoverage, "explicit-operation");
  assert.equal(toolRow.load.outcome, "allowed");
  assert.equal(toolRow.requiresHumanReviewAtLoad, false);
  assert.equal(toolRow.downloadDecisionMatchesRule, true);
  assert.equal(toolRow.loadDecisionMatchesRule, true);
});

test("changing only the tool fingerprint between stages unpairs the tool without affecting the colliding skill", () => {
  const toolDownloadDecision = namedToolDecision(
    "download",
    v1,
    "one-time-plus-updates",
    {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        operations: ["download"],
        itemId: `${server}/${toolName}`,
        approvedVersion: v1,
      },
    },
  );
  const collidingId = toolDownloadDecision.itemId;
  const toolLoadDecision = namedToolDecision(
    "load",
    v2,
    "one-time-plus-updates",
    {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: collidingId,
        approvedVersion: v1,
      },
    },
  );

  const skillDownloadFacts = {
    operation: "download",
    scope: "skill",
    scopeId: collidingId,
    setting: "one-time-plus-updates",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: collidingId,
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };
  const skillLoadFacts = {
    ...skillDownloadFacts,
    operation: "load",
    scan: "passed",
  };
  const toolDownloadFacts = {
    operation: "download",
    scope: "belt",
    scopeId,
    setting: "one-time-plus-updates",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time-plus-updates",
      operations: ["download"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };
  const toolLoadFacts = {
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "one-time-plus-updates",
    itemId: collidingId,
    currentVersion: v2,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };

  assert.equal(toolDownloadDecision.fingerprint, v1);
  assert.equal(toolLoadDecision.fingerprint, v2);

  const rows = compareApprovalDownloadLoadStages({
    download: [
      stageItem("skill", collidingId, v1, skillDownloadFacts),
      stageItem(
        "tool",
        collidingId,
        v1,
        toolDownloadFacts,
        toolDownloadDecision,
      ),
    ],
    load: [
      stageItem("skill", collidingId, v1, skillLoadFacts),
      stageItem("tool", collidingId, v2, toolLoadFacts, toolLoadDecision),
    ],
  });

  assert.equal(rows.length, 3);
  const indexed = byKey(rows);
  const skillRow = indexed.get(`skill|${collidingId}|${v1}`);
  const toolV1Row = indexed.get(`tool|${collidingId}|${v1}`);
  const toolV2Row = indexed.get(`tool|${collidingId}|${v2}`);

  assert.equal(skillRow.match, "paired");
  assert.deepEqual(skillRow.download, decideApproval(skillDownloadFacts));
  assert.deepEqual(skillRow.load, decideApproval(skillLoadFacts));
  assert.equal(skillRow.download.outcome, "allowed");
  assert.equal(skillRow.load.outcome, "allowed");
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);

  assert.equal(toolV1Row.match, "download-only");
  assert.deepEqual(toolV1Row.download, decideApproval(toolDownloadFacts));
  assert.equal(toolV1Row.load, null);
  assert.equal(toolV1Row.loadDecisionMatchesRule, null);
  assert.equal(toolV1Row.requiresHumanReviewAtLoad, false);

  assert.equal(toolV2Row.match, "load-only");
  assert.equal(toolV2Row.download, null);
  assert.equal(toolV2Row.downloadCoverage, null);
  assert.equal(toolV2Row.downloadDecisionMatchesRule, null);
  assert.deepEqual(toolV2Row.load, decideApproval(toolLoadFacts));
  assert.equal(toolV2Row.load.outcome, "soft-warning");
  assert.equal(toolV2Row.requiresHumanReviewAtLoad, false);
  assert.equal(toolV2Row.loadDecisionMatchesRule, true);
});

test("matching text never inherits permission across kinds, settings, or absent evidence", () => {
  const toolEvidence = {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId: `${server}/${toolName}`, version: v1 }],
  };
  const toolDecision = namedToolDecision("load", v1, "never-ask", {
    evidence: toolEvidence,
  });
  const collidingId = toolDecision.itemId;
  assert.equal(toolDecision.outcome, "allowed");

  const toolDownloadFacts = {
    operation: "download",
    scope: "belt",
    scopeId,
    setting: "never-ask",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: toolEvidence,
  };
  const toolLoadFacts = {
    ...toolDownloadFacts,
    operation: "load",
    scan: "passed",
  };
  // Opaque skill with the exact same itemId text has no evidence of its own
  // and uses a different scope/setting.
  const skillDownloadFacts = {
    operation: "download",
    scope: "skill",
    scopeId: collidingId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: undefined,
  };
  const skillLoadFacts = {
    operation: "load",
    scope: "skill",
    scopeId: collidingId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: toolEvidence,
  };

  const rows = byKey(
    compareApprovalDownloadLoadStages({
      download: [
        stageItem("tool", collidingId, v1, toolDownloadFacts),
        stageItem("skill", collidingId, v1, skillDownloadFacts),
      ],
      load: [
        stageItem("tool", collidingId, v1, toolLoadFacts, toolDecision),
        stageItem("skill", collidingId, v1, skillLoadFacts),
      ],
    }),
  );

  const toolRow = rows.get(`tool|${collidingId}|${v1}`);
  const skillRow = rows.get(`skill|${collidingId}|${v1}`);

  assert.equal(toolRow.download.outcome, "allowed");
  assert.equal(toolRow.downloadCoverage, "never-ask-download-inclusion");
  assert.equal(toolRow.load.outcome, "allowed");
  assert.equal(toolRow.requiresHumanReviewAtLoad, false);

  assert.equal(skillRow.download.outcome, "approval-required");
  assert.equal(skillRow.downloadCoverage, "not-covered");
  assert.equal(skillRow.load.outcome, "unverified");
  assert.equal(skillRow.requiresHumanReviewAtLoad, true);
  assert.deepEqual(skillRow.download, decideApproval(skillDownloadFacts));
  assert.deepEqual(skillRow.load, decideApproval(skillLoadFacts));
});

test("handles reversed ordering, stale displayed answers, and an absent stage", () => {
  const toolDecision = namedToolDecision("download", v1, "one-time", {
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time",
      operations: ["download"],
      itemId: `${server}/${toolName}`,
      approvedVersion: v1,
    },
  });
  const collidingId = toolDecision.itemId;

  const toolDownloadFacts = {
    operation: "download",
    scope: "belt",
    scopeId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time",
      operations: ["download"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };
  const skillDownloadFacts = {
    operation: "download",
    scope: "skill",
    scopeId: collidingId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v1,
    isNewItem: false,
    scan: "missing",
    evidence: undefined,
  };
  const toolLoadFacts = {
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "one-time",
    itemId: collidingId,
    currentVersion: v2,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "one-time",
      operations: ["load"],
      itemId: collidingId,
      approvedVersion: v1,
    },
  };
  const staleAllowed = {
    outcome: "allowed",
    reason: "Stale previously displayed answer.",
    requiresHumanApproval: false,
  };

  const forward = compareApprovalDownloadLoadStages({
    download: [
      stageItem("skill", collidingId, v1, skillDownloadFacts, staleAllowed),
      stageItem("tool", collidingId, v1, toolDownloadFacts, toolDecision),
    ],
    load: [stageItem("tool", collidingId, v2, toolLoadFacts)],
  });
  const reversed = compareApprovalDownloadLoadStages({
    download: [
      stageItem("tool", collidingId, v1, toolDownloadFacts, toolDecision),
      stageItem("skill", collidingId, v1, skillDownloadFacts, staleAllowed),
    ],
    load: [stageItem("tool", collidingId, v2, toolLoadFacts)],
  });

  const forwardMap = byKey(forward);
  const reversedMap = byKey(reversed);
  assert.deepEqual(
    [...forwardMap.keys()].sort(),
    [...reversedMap.keys()].sort(),
  );
  for (const [k, row] of forwardMap) {
    assert.deepEqual(reversedMap.get(k), row);
  }

  const skillRow = forwardMap.get(`skill|${collidingId}|${v1}`);
  const toolV1Row = forwardMap.get(`tool|${collidingId}|${v1}`);
  const toolV2Row = forwardMap.get(`tool|${collidingId}|${v2}`);

  assert.equal(skillRow.match, "download-only");
  assert.equal(skillRow.download.outcome, "approval-required");
  assert.equal(skillRow.downloadDecisionMatchesRule, false);
  assert.equal(skillRow.load, null);
  assert.equal(skillRow.loadDecisionMatchesRule, null);

  assert.equal(toolV1Row.match, "download-only");
  assert.equal(toolV1Row.download.outcome, "allowed");
  assert.equal(toolV1Row.downloadDecisionMatchesRule, true);
  assert.equal(toolV1Row.load, null);

  assert.equal(toolV2Row.match, "load-only");
  assert.equal(toolV2Row.download, null);
  assert.equal(toolV2Row.load.outcome, "approval-required");
  assert.equal(toolV2Row.loadDecisionMatchesRule, true);
  assert.equal(toolV2Row.requiresHumanReviewAtLoad, true);
});
