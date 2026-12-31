import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";

const operations = ["search", "download", "load", "unload"];
const settings = ["one-time", "one-time-plus-updates"];

const targets = [
  {
    label: "skill",
    scope: "skill",
    scopeId: "skill:alpha",
    itemId: "skill:alpha",
    otherItemId: "skill:beta",
  },
  {
    label: "named tool",
    scope: "belt",
    scopeId: "belt:site-tools",
    itemId: "tool:site-tools/check_links",
    otherItemId: "tool:site-tools/fetch_page",
  },
];

function statusForOutcome(outcome) {
  switch (outcome) {
    case "allowed":
      return "allowed";
    case "approval-required":
      return "approval-required";
    case "paused":
      return "paused";
    case "soft-warning":
      return "update-warning";
    case "unverified":
      return "uncertain";
    default:
      throw new Error(`Unexpected approval outcome: ${outcome}`);
  }
}

function makeEvidence(target, setting, grantedOperations, overrides = {}) {
  return {
    valid: true,
    scope: target.scope,
    scopeId: target.scopeId,
    setting,
    operations: grantedOperations,
    itemId: target.itemId,
    approvedVersion: "v1",
    ...overrides,
  };
}

function makeOperationFacts(target, setting, operation, overrides = {}) {
  if (operation === "search") {
    return {
      operation: "search",
      scope: target.scope,
      scopeId: target.scopeId,
      setting,
      ...overrides,
    };
  }
  return {
    operation,
    scope: target.scope,
    scopeId: target.scopeId,
    setting,
    itemId: target.itemId,
    currentVersion: operation === "unload" ? "v1" : "v2",
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function makeReviewTable(
  target,
  setting,
  {
    grantedOperations = operations,
    includeEvidence = true,
    downloadVersion = "v2",
    loadVersion = "v2",
    unloadVersion = "v1",
    unloadItemId = target.itemId,
    downloadScan = "missing",
    loadScan = "passed",
    unloadScan = "passed",
    evidenceFor = (operation) =>
      includeEvidence
        ? makeEvidence(target, setting, grantedOperations)
        : undefined,
  } = {},
) {
  return {
    search: makeOperationFacts(target, setting, "search", {
      evidence: evidenceFor("search"),
    }),
    download: makeOperationFacts(target, setting, "download", {
      currentVersion: downloadVersion,
      scan: downloadScan,
      evidence: evidenceFor("download"),
    }),
    load: makeOperationFacts(target, setting, "load", {
      currentVersion: loadVersion,
      scan: loadScan,
      evidence: evidenceFor("load"),
    }),
    unload: makeOperationFacts(target, setting, "unload", {
      itemId: unloadItemId,
      currentVersion: unloadVersion,
      scan: unloadScan,
      evidence: evidenceFor("unload"),
    }),
  };
}

function snapshot(value) {
  return JSON.stringify(value);
}

function rowMap(rows) {
  return Object.fromEntries(rows.map((row) => [row.operation, row]));
}

test("older unload revision preserves individual decisions during newer download and load review", () => {
  const cases = [];
  for (const target of targets) {
    for (const setting of settings) {
      const updateStatus =
        setting === "one-time" ? "approval-required" : "update-warning";
      cases.push(
        {
          name: `${target.label}/${setting}/all-granted`,
          target,
          setting,
          table: makeReviewTable(target, setting),
          expected: {
            search: "allowed",
            download: updateStatus,
            load: updateStatus,
            unload: "allowed",
          },
        },
        {
          name: `${target.label}/${setting}/missing-evidence`,
          target,
          setting,
          table: makeReviewTable(target, setting, { includeEvidence: false }),
          expected: {
            search: "approval-required",
            download: "approval-required",
            load: "approval-required",
            unload: "approval-required",
          },
        },
        {
          name: `${target.label}/${setting}/search-only-evidence`,
          target,
          setting,
          table: makeReviewTable(target, setting, {
            grantedOperations: ["search"],
          }),
          expected: {
            search: "allowed",
            download: "approval-required",
            load: "approval-required",
            unload: "approval-required",
          },
        },
        {
          name: `${target.label}/${setting}/unload-only-evidence`,
          target,
          setting,
          table: makeReviewTable(target, setting, {
            grantedOperations: ["unload"],
          }),
          expected: {
            search: "approval-required",
            download: "approval-required",
            load: "approval-required",
            unload: "allowed",
          },
        },
        {
          name: `${target.label}/${setting}/download-scan-failed`,
          target,
          setting,
          table: makeReviewTable(target, setting, {
            downloadScan: "failed",
          }),
          expected: {
            search: "allowed",
            download: "paused",
            load: updateStatus,
            unload: "allowed",
          },
        },
        {
          name: `${target.label}/${setting}/load-scan-failed`,
          target,
          setting,
          table: makeReviewTable(target, setting, {
            loadScan: "failed",
          }),
          expected: {
            search: "allowed",
            download: updateStatus,
            load: "paused",
            unload: "allowed",
          },
        },
        {
          name: `${target.label}/${setting}/load-scan-missing`,
          target,
          setting,
          table: makeReviewTable(target, setting, {
            loadScan: "missing",
          }),
          expected: {
            search: "allowed",
            download: updateStatus,
            load: "uncertain",
            unload: "allowed",
          },
        },
      );
    }
  }

  for (const scenario of cases) {
    assert.equal("currentVersion" in scenario.table.search, false);
    const before = snapshot(scenario.table);
    const rows = discloseApprovalOperations(scenario.table);
    assert.equal(snapshot(scenario.table), before, scenario.name);
    assert.deepEqual(
      rows.map((row) => row.operation),
      operations,
      scenario.name,
    );

    for (const row of rows) {
      const individual = decideApproval(scenario.table[row.operation]);
      assert.equal(
        row.status,
        statusForOutcome(individual.outcome),
        `${scenario.name}/${row.operation} status matches decideApproval`,
      );
      assert.equal(
        row.reason,
        individual.reason,
        `${scenario.name}/${row.operation} reason matches decideApproval`,
      );
      assert.equal(
        row.status,
        scenario.expected[row.operation],
        `${scenario.name}/${row.operation} expected status`,
      );
      if (individual.requiresHumanApproval) {
        assert.notEqual(row.status, "allowed", scenario.name);
        assert.notEqual(row.status, "update-warning", scenario.name);
      }
      if (individual.outcome === "unverified") {
        assert.equal(row.status, "uncertain", scenario.name);
      }
    }
  }
});

test("changed unload identity makes non-search rows uncertain except paused scans", () => {
  for (const target of targets) {
    for (const setting of settings) {
      const cleanMismatch = makeReviewTable(target, setting, {
        unloadItemId: target.otherItemId,
      });
      const before = snapshot(cleanMismatch);
      const rows = rowMap(discloseApprovalOperations(cleanMismatch));
      assert.equal(snapshot(cleanMismatch), before);

      assert.equal(rows.search.status, "allowed");
      assert.equal(
        rows.search.status,
        statusForOutcome(decideApproval(cleanMismatch.search).outcome),
      );
      for (const operation of ["download", "load", "unload"]) {
        assert.equal(
          rows[operation].status,
          "uncertain",
          `${target.label}/${setting}/${operation}`,
        );
        assert.notEqual(rows[operation].status, "allowed");
        assert.notEqual(rows[operation].status, "update-warning");
      }

      const pausedMismatch = makeReviewTable(target, setting, {
        unloadItemId: target.otherItemId,
        loadScan: "failed",
      });
      const pausedRows = rowMap(discloseApprovalOperations(pausedMismatch));
      assert.equal(pausedRows.search.status, "allowed");
      assert.equal(pausedRows.download.status, "uncertain");
      assert.equal(pausedRows.load.status, "paused");
      assert.equal(
        pausedRows.load.reason,
        decideApproval(pausedMismatch.load).reason,
      );
      assert.equal(pausedRows.unload.status, "uncertain");
    }
  }
});

test("download and load version disagreement makes only download and load uncertain", () => {
  for (const target of targets) {
    for (const setting of settings) {
      const disagreement = makeReviewTable(target, setting, {
        downloadVersion: "v2",
        loadVersion: "v3",
        unloadVersion: "v1",
      });
      const rows = rowMap(discloseApprovalOperations(disagreement));

      assert.equal(rows.search.status, "allowed");
      assert.equal(rows.download.status, "uncertain");
      assert.equal(rows.load.status, "uncertain");
      assert.equal(rows.unload.status, "allowed");
      assert.equal(
        rows.unload.status,
        statusForOutcome(decideApproval(disagreement.unload).outcome),
      );
      assert.notEqual(rows.download.status, "allowed");
      assert.notEqual(rows.download.status, "update-warning");
      assert.notEqual(rows.load.status, "allowed");
      assert.notEqual(rows.load.status, "update-warning");

      const pausedDisagreement = makeReviewTable(target, setting, {
        downloadVersion: "v2",
        loadVersion: "v3",
        unloadVersion: "v1",
        downloadScan: "failed",
      });
      const pausedRows = rowMap(discloseApprovalOperations(pausedDisagreement));
      assert.equal(pausedRows.search.status, "allowed");
      assert.equal(pausedRows.download.status, "paused");
      assert.equal(
        pausedRows.download.reason,
        decideApproval(pausedDisagreement.download).reason,
      );
      assert.equal(pausedRows.load.status, "uncertain");
      assert.equal(pausedRows.unload.status, "allowed");
    }
  }
});

test("missing evidence and uncertainty never turn into permission when combined with older unload", () => {
  for (const target of targets) {
    for (const setting of settings) {
      const unverifiedAndMissing = makeReviewTable(target, setting, {
        downloadVersion: "v2",
        loadVersion: "v3",
        unloadVersion: "v1",
        includeEvidence: false,
      });
      const rows = discloseApprovalOperations(unverifiedAndMissing);
      for (const row of rows) {
        assert.notEqual(
          row.status,
          "allowed",
          `${target.label}/${setting}/${row.operation}`,
        );
        assert.notEqual(
          row.status,
          "update-warning",
          `${target.label}/${setting}/${row.operation}`,
        );
      }

      const expected = {
        search: "approval-required",
        download: "uncertain",
        load: "uncertain",
        unload: "approval-required",
      };
      for (const row of rows) {
        assert.equal(row.status, expected[row.operation]);
      }

      const ambiguousLoad = makeReviewTable(target, setting, {
        loadScan: "ambiguous",
      });
      const ambiguousRows = rowMap(discloseApprovalOperations(ambiguousLoad));
      assert.equal(ambiguousRows.load.status, "uncertain");
      assert.equal(
        decideApproval(ambiguousLoad.load).requiresHumanApproval,
        true,
      );
      assert.notEqual(ambiguousRows.load.status, "allowed");
      assert.notEqual(ambiguousRows.load.status, "update-warning");
    }
  }
});
