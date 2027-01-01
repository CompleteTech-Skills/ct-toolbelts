import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalStageScopeHandoff } from "../packages/core/src/approval-stage-scope-handoff.ts";

const V1 = "sha256:" + "1".repeat(64);
const V2 = "sha256:" + "2".repeat(64);

function facts(operation, itemId, options = {}) {
  const scope = options.scope ?? "provider";
  const scopeId = options.scopeId ?? "provider:acme";
  const setting = options.setting ?? "never-ask";
  const evidence = options.missingEvidence
    ? undefined
    : {
        valid: true,
        scope,
        scopeId,
        setting,
        operations: options.operations ?? ["load"],
        ...(setting === "never-ask"
          ? options.observedVersions === undefined
            ? {}
            : { observedVersions: options.observedVersions }
          : { itemId, approvedVersion: V1 }),
      };
  return {
    scope,
    scopeId,
    setting,
    operation,
    itemId,
    currentVersion: options.version ?? V1,
    isNewItem: false,
    scan: options.scan ?? (operation === "download" ? "missing" : "passed"),
    evidence,
  };
}

function stage(
  kind,
  itemId,
  operation,
  stageFacts,
  decision = decideApproval(stageFacts),
) {
  return {
    kind,
    itemId,
    version: stageFacts.currentVersion,
    facts: stageFacts,
    decision,
  };
}

test("pairs provider download and skill load while keeping each operation's basis", () => {
  const itemId = "skill:guide";
  const downloadFacts = facts("download", itemId, {
    scope: "provider",
    scopeId: "provider:acme",
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId, version: V1 }],
  });
  const loadFacts = facts("load", itemId, {
    scope: "skill",
    scopeId: itemId,
    setting: "one-time-plus-updates",
    operations: ["load"],
    scan: "disabled",
  });
  const [row] = explainApprovalStageScopeHandoff({
    download: [stage("skill", itemId, "download", downloadFacts)],
    load: [stage("skill", itemId, "load", loadFacts)],
  });

  assert.equal(row.match, "paired");
  assert.deepEqual(row.changed, { scope: true, scopeId: true, setting: true });
  assert.equal(row.downloadBasis.scopeId, "provider:acme");
  assert.equal(row.loadBasis.scopeId, itemId);
  assert.equal(row.downloadBasis.coverage, "implied");
  assert.equal(row.downloadBasis.coverageAttribution, "attributed");
  assert.equal(row.sameOutcomeDifferentReason, true);
  assert.equal(
    row.downloadBasis.decision.reason,
    decideApproval(downloadFacts).reason,
  );
  assert.equal(row.loadBasis.decision.reason, decideApproval(loadFacts).reason);
});

test("keeps equally named sources and organizations distinct and order independent", () => {
  const makeRows = (reverse) => {
    const entries = [
      ["tool", "server:a/search", "source", "source:shared"],
      ["tool", "server:b/search", "organization", "organization:shared"],
    ];
    if (reverse) entries.reverse();
    const download = entries.map(([kind, id, scope, scopeId]) => {
      const f = facts("download", id, {
        scope,
        scopeId,
        operations: ["download"],
      });
      return stage(kind, id, "download", f);
    });
    const load = entries.map(([kind, id, scope, scopeId]) => {
      const f = facts("load", id, { scope, scopeId });
      return stage(kind, id, "load", f);
    });
    return explainApprovalStageScopeHandoff({ download, load });
  };

  const forward = makeRows(false);
  const reverse = makeRows(true);
  assert.deepEqual(
    forward.map((row) => [
      row.itemId,
      row.downloadBasis.scope,
      row.loadBasis.scope,
    ]),
    [
      ["server:a/search", "source", "source"],
      ["server:b/search", "organization", "organization"],
    ],
  );
  const byId = (rows) =>
    Object.fromEntries(
      rows.map((row) => [
        row.itemId,
        [row.downloadBasis.scope, row.loadBasis.scope],
      ]),
    );
  assert.deepEqual(byId(reverse), byId(forward));
  assert.ok(forward.every((row) => row.downloadBasis.coverage === "explicit"));
});

test("keeps unmatched versions apart and does not attribute missing or disputed evidence", () => {
  const oldFacts = facts("download", "skill:versioned", { version: V1 });
  const newFacts = facts("load", "skill:versioned", { version: V2 });
  const missingFacts = facts("download", "skill:missing", {
    missingEvidence: true,
  });
  const disputedFacts = facts("download", "skill:disputed");
  const incorrectDecision = {
    outcome: "allowed",
    reason: "supplied claim",
    requiresHumanApproval: false,
  };
  const rows = explainApprovalStageScopeHandoff({
    download: [
      stage("skill", "skill:versioned", "download", oldFacts),
      stage("skill", "skill:missing", "download", missingFacts),
      stage(
        "skill",
        "skill:disputed",
        "download",
        disputedFacts,
        incorrectDecision,
      ),
    ],
    load: [stage("skill", "skill:versioned", "load", newFacts)],
  });

  assert.deepEqual(
    rows
      .filter((row) => row.itemId === "skill:versioned")
      .map(({ version, match }) => [version, match]),
    [
      [V1, "download-only"],
      [V2, "load-only"],
    ],
  );
  const missing = rows.find((row) => row.itemId === "skill:missing");
  const disputed = rows.find((row) => row.itemId === "skill:disputed");
  assert.equal(missing.downloadBasis.coverage, "none");
  assert.equal(missing.downloadBasis.coverageAttribution, "not-covered");
  assert.equal(disputed.downloadBasis.decisionMatchesRule, false);
  assert.equal(
    disputed.downloadBasis.coverageAttribution,
    "decision-disagreement",
  );
});

test("a failed scan stays paused and supersedes any apparent download coverage", () => {
  const itemId = "skill:paused";
  const pausedFacts = facts("download", itemId, {
    scope: "provider",
    scopeId: "provider:acme",
    setting: "never-ask",
    operations: ["load"],
    scan: "failed",
  });
  const [row] = explainApprovalStageScopeHandoff({
    download: [stage("skill", itemId, "download", pausedFacts)],
    load: [],
  });

  assert.equal(row.downloadBasis.decision.outcome, "paused");
  assert.equal(row.downloadBasis.coverage, "implied");
  assert.equal(row.downloadBasis.coverageAttribution, "paused");
});
