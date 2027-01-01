import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";

const operations = ["search", "download", "load", "unload"];
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const scopeId = "belt:omission-lattice";
const itemId = "skill:primary";
const otherItemId = "skill:other";
const baseVersion = "v1";
const downloadRevision = "v2";
const loadRevision = "v3";

const NOT_ASSESSED_REASON = "No assessment was supplied for this operation.";
const ITEM_MISMATCH_REASON =
  "The operation assessments refer to inconsistent items.";
const VERSION_MISMATCH_REASON =
  "Download and load use inconsistent current versions.";

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      freezeDeep(child);
    }
    Object.freeze(value);
  }
  return value;
}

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

function makeEvidence(setting, grantedOperations = operations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: grantedOperations,
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version: baseVersion }] }
      : { itemId, approvedVersion: baseVersion }),
    ...overrides,
  };
}

function makeFacts(setting, operation, overrides = {}) {
  if (operation === "search") {
    return {
      operation: "search",
      scope: "belt",
      scopeId,
      setting,
      evidence: makeEvidence(setting),
      ...overrides,
    };
  }
  return {
    operation,
    scope: "belt",
    scopeId,
    setting,
    itemId,
    currentVersion: baseVersion,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: makeEvidence(setting),
    ...overrides,
  };
}

function makeCoherentTable(setting) {
  return freezeDeep({
    search: makeFacts(setting, "search"),
    download: makeFacts(setting, "download"),
    load: makeFacts(setting, "load"),
    unload: makeFacts(setting, "unload"),
  });
}

function makeConflictedTable(setting, overrides = {}) {
  return freezeDeep({
    search: makeFacts(setting, "search", overrides.search),
    download: makeFacts(setting, "download", {
      currentVersion: downloadRevision,
      ...overrides.download,
    }),
    load: makeFacts(setting, "load", {
      currentVersion: loadRevision,
      ...overrides.load,
    }),
    unload: makeFacts(setting, "unload", {
      itemId: otherItemId,
      ...overrides.unload,
    }),
  });
}

function allSubsets() {
  const subsets = [];
  for (let mask = 0; mask < 1 << operations.length; mask += 1) {
    const retained = operations.filter(
      (_, index) => (mask & (1 << index)) !== 0,
    );
    subsets.push(retained);
  }
  return subsets;
}

function pickRows(table, retained, reverse = false) {
  const keys = reverse ? [...retained].reverse() : retained;
  const subset = {};
  for (const operation of keys) {
    subset[operation] = table[operation];
  }
  return Object.freeze(subset);
}

function assertPureDisclosureShape(rows, label) {
  assert.equal(Object.isFrozen(rows), true, `${label}: rows array frozen`);
  assert.deepEqual(
    rows.map((row) => row.operation),
    operations,
    `${label}: canonical four-operation order`,
  );
  for (const row of rows) {
    assert.equal(
      Object.isFrozen(row),
      true,
      `${label}/${row.operation}: frozen`,
    );
    assert.deepEqual(
      Object.keys(row).sort(),
      ["operation", "reason", "status"],
      `${label}/${row.operation}: descriptive keys only`,
    );
  }
}

function expectedRow(subset, operation) {
  const facts = subset[operation];
  if (facts === undefined) {
    return {
      operation,
      status: "not-assessed",
      reason: NOT_ASSESSED_REASON,
    };
  }

  // Failed scan on a versioned operation takes precedence over disagreements.
  if (
    facts.operation === operation &&
    (operation === "download" || operation === "load") &&
    facts.scan === "failed"
  ) {
    const decision = decideApproval(facts);
    return {
      operation,
      status: statusForOutcome(decision.outcome),
      reason: decision.reason,
    };
  }

  const nonSearchRetained = operations.filter(
    (name) => name !== "search" && subset[name] !== undefined,
  );
  const survivingItemMismatch =
    nonSearchRetained.length > 1 &&
    nonSearchRetained.some(
      (name) => subset[name].itemId !== subset[nonSearchRetained[0]].itemId,
    );
  if (operation !== "search" && survivingItemMismatch) {
    return {
      operation,
      status: "uncertain",
      reason: ITEM_MISMATCH_REASON,
    };
  }

  const versionedRetained = ["download", "load"].filter(
    (name) => subset[name] !== undefined,
  );
  const survivingVersionMismatch =
    versionedRetained.length > 1 &&
    subset.download.currentVersion !== subset.load.currentVersion;
  if (
    (operation === "download" || operation === "load") &&
    survivingVersionMismatch
  ) {
    return {
      operation,
      status: "uncertain",
      reason: VERSION_MISMATCH_REASON,
    };
  }

  const decision = decideApproval(facts);
  return {
    operation,
    status: statusForOutcome(decision.outcome),
    reason: decision.reason,
  };
}

test("coherent synthetic operation facts match decideApproval across all 16 omission subsets", () => {
  const subsets = allSubsets();
  assert.equal(subsets.length, 16);

  for (const setting of settings) {
    const fullTable = makeCoherentTable(setting);
    const fullBefore = JSON.stringify(fullTable);

    for (const retained of subsets) {
      const label = `${setting}/[${retained.join(",")}]`;
      const subset = pickRows(fullTable, retained);
      const reversed = pickRows(fullTable, retained, true);

      const rows = discloseApprovalOperations(subset);
      const reversedRows = discloseApprovalOperations(reversed);
      assertPureDisclosureShape(rows, label);
      assert.deepEqual(reversedRows, rows, `${label}: reverse-order stability`);

      for (const row of rows) {
        if (!retained.includes(row.operation)) {
          assert.deepEqual(row, {
            operation: row.operation,
            status: "not-assessed",
            reason: NOT_ASSESSED_REASON,
          });
          continue;
        }
        const direct = decideApproval(subset[row.operation]);
        assert.deepEqual(row, {
          operation: row.operation,
          status: statusForOutcome(direct.outcome),
          reason: direct.reason,
        });
      }
    }

    assert.equal(
      JSON.stringify(fullTable),
      fullBefore,
      `${setting}: unmutated`,
    );
    assert.deepEqual(
      discloseApprovalOperations(pickRows(fullTable, operations, true)),
      discloseApprovalOperations(fullTable),
      `${setting}: full reverse insertion order`,
    );
  }
});

test("omission lattice isolates surviving version and item disagreements to their documented scope", () => {
  const subsets = allSubsets();

  for (const setting of settings) {
    const table = makeConflictedTable(setting);
    const before = JSON.stringify(table);

    for (const retained of subsets) {
      const label = `${setting}/[${retained.join(",")}]`;
      const subset = pickRows(table, retained);
      const reversed = pickRows(table, retained, true);

      const rows = discloseApprovalOperations(subset);
      const reversedRows = discloseApprovalOperations(reversed);
      assertPureDisclosureShape(rows, label);
      assert.deepEqual(reversedRows, rows, `${label}: reverse-order stability`);

      const hasDownload = retained.includes("download");
      const hasLoad = retained.includes("load");
      const hasUnload = retained.includes("unload");
      const itemConflictSurvives = hasUnload && (hasDownload || hasLoad);
      const versionConflictSurvives = hasDownload && hasLoad;

      for (const row of rows) {
        assert.deepEqual(row, expectedRow(subset, row.operation), label);

        if (!retained.includes(row.operation)) {
          assert.equal(row.status, "not-assessed", label);
        } else if (row.operation === "search") {
          const searchDecision = decideApproval(subset.search);
          assert.equal(
            row.status,
            statusForOutcome(searchDecision.outcome),
            label,
          );
          assert.equal(row.reason, searchDecision.reason, label);
        } else if (itemConflictSurvives) {
          assert.equal(row.status, "uncertain", label);
          assert.equal(row.reason, ITEM_MISMATCH_REASON, label);
          assert.notEqual(row.status, "allowed", label);
          assert.notEqual(row.status, "update-warning", label);
        } else if (
          versionConflictSurvives &&
          (row.operation === "download" || row.operation === "load")
        ) {
          assert.equal(row.status, "uncertain", label);
          assert.equal(row.reason, VERSION_MISMATCH_REASON, label);
          assert.notEqual(row.status, "allowed", label);
          assert.notEqual(row.status, "update-warning", label);
        } else {
          const direct = decideApproval(subset[row.operation]);
          assert.equal(row.status, statusForOutcome(direct.outcome), label);
          assert.equal(row.reason, direct.reason, label);
        }
      }
    }

    assert.equal(JSON.stringify(table), before, `${setting}: unmutated`);
    assert.deepEqual(
      discloseApprovalOperations(pickRows(table, operations, true)),
      discloseApprovalOperations(table),
      `${setting}: full reverse insertion order`,
    );
  }
});

test("failed scan stays paused on its own versioned operation through every omission", () => {
  const subsets = allSubsets();

  for (const setting of settings) {
    for (const failedOp of ["download", "load"]) {
      const table = makeConflictedTable(setting, {
        [failedOp]: { scan: "failed" },
      });
      const before = JSON.stringify(table);
      const expectedPaused = decideApproval(table[failedOp]);
      assert.equal(expectedPaused.outcome, "paused");

      for (const retained of subsets) {
        const label = `${setting}/failed-${failedOp}/[${retained.join(",")}]`;
        const subset = pickRows(table, retained);
        const rows = discloseApprovalOperations(subset);
        assertPureDisclosureShape(rows, label);

        for (const row of rows) {
          assert.deepEqual(row, expectedRow(subset, row.operation), label);
          if (row.operation === failedOp && retained.includes(failedOp)) {
            assert.equal(row.status, "paused", label);
            assert.equal(row.reason, expectedPaused.reason, label);
          }
          if (!retained.includes(row.operation)) {
            assert.equal(row.status, "not-assessed", label);
          }
        }
      }

      assert.equal(
        JSON.stringify(table),
        before,
        `${setting}/${failedOp}: unmutated`,
      );
      assert.deepEqual(
        discloseApprovalOperations(pickRows(table, operations, true)),
        discloseApprovalOperations(table),
        `${setting}/${failedOp}: full reverse insertion order`,
      );
    }
  }
});

test("simultaneous failed download and load stay paused while unload follows item disagreement scope", () => {
  const subsets = allSubsets();

  for (const setting of settings) {
    const table = makeConflictedTable(setting, {
      download: { scan: "failed" },
      load: { scan: "failed" },
    });
    const before = JSON.stringify(table);

    for (const retained of subsets) {
      const label = `${setting}/both-failed/[${retained.join(",")}]`;
      const subset = pickRows(table, retained);
      const rows = discloseApprovalOperations(subset);
      assertPureDisclosureShape(rows, label);

      for (const row of rows) {
        assert.deepEqual(row, expectedRow(subset, row.operation), label);
      }

      const byOp = Object.fromEntries(rows.map((row) => [row.operation, row]));
      if (retained.includes("download")) {
        assert.equal(byOp.download.status, "paused", label);
      }
      if (retained.includes("load")) {
        assert.equal(byOp.load.status, "paused", label);
      }
      if (retained.includes("unload")) {
        if (retained.includes("download") || retained.includes("load")) {
          assert.equal(byOp.unload.status, "uncertain", label);
          assert.equal(byOp.unload.reason, ITEM_MISMATCH_REASON, label);
        } else {
          const directUnload = decideApproval(subset.unload);
          assert.equal(
            byOp.unload.status,
            statusForOutcome(directUnload.outcome),
            label,
          );
          assert.equal(byOp.unload.reason, directUnload.reason, label);
        }
      }
      if (retained.includes("search")) {
        const directSearch = decideApproval(subset.search);
        assert.equal(
          byOp.search.status,
          statusForOutcome(directSearch.outcome),
          label,
        );
      }
    }

    assert.equal(JSON.stringify(table), before, `${setting}: unmutated`);
    assert.deepEqual(
      discloseApprovalOperations(pickRows(table, operations, true)),
      discloseApprovalOperations(table),
      `${setting}: full reverse insertion order`,
    );
  }
});
