import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";

const ITEM = "skill:synthetic-item";
const OTHER_ITEM = "skill:synthetic-other";
const VERSION_1 = "a".repeat(40);
const VERSION_2 = "b".repeat(40);

function evidence(operations = ["load"], overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:synthetic",
    setting: "never-ask",
    operations,
    observedVersions: [{ itemId: ITEM, version: VERSION_1 }],
    ...overrides,
  };
}

function facts(operation, overrides = {}) {
  return {
    operation,
    scope: "belt",
    scopeId: "belt:synthetic",
    setting: "never-ask",
    itemId: ITEM,
    currentVersion: VERSION_1,
    isNewItem: false,
    scan: "passed",
    evidence: evidence(),
    ...overrides,
  };
}

function statuses(input) {
  return Object.fromEntries(
    discloseApprovalOperations(input).map(({ operation, status }) => [
      operation,
      status,
    ]),
  );
}

test("load-only never-ask evidence implies scanned download without listing it", () => {
  const download = facts("download");
  const load = facts("load");
  const explanation = explainApprovalVersionCoverage(download);

  assert.equal(decideApproval(download).outcome, "allowed");
  assert.equal(explanation.decision.outcome, "allowed");
  assert.equal(explanation.operationExplicitlyListed, false);
  assert.equal(explanation.explicitApprovalVersion, null);
  assert.deepEqual(explanation.matchingHistoryVersions, [VERSION_1]);
  assert.deepEqual(statuses({ download, load }), {
    search: "not-assessed",
    download: "allowed",
    load: "allowed",
    unload: "not-assessed",
  });
});

test("explicit download coverage is reported separately from implied coverage", () => {
  const operations = ["download", "load"];
  const input = facts("download", { evidence: evidence(operations) });
  const explanation = explainApprovalVersionCoverage(input);
  const before = [...operations];

  assert.equal(explanation.decision.outcome, "allowed");
  assert.equal(explanation.operationExplicitlyListed, true);
  assert.equal(explanation.explicitApprovalVersion, null);
  assert.deepEqual(explanation.matchingHistoryVersions, [VERSION_1]);
  assert.strictEqual(input.evidence.operations, operations);
  assert.deepEqual(operations, before);
});

test("never-ask covers a new member, while its observed version is not direct approval", () => {
  const newItem = facts("download", {
    itemId: OTHER_ITEM,
    currentVersion: VERSION_2,
    isNewItem: true,
    evidence: evidence(),
  });
  const explanation = explainApprovalVersionCoverage(newItem);

  assert.equal(explanation.decision.outcome, "allowed");
  assert.equal(explanation.operationExplicitlyListed, false);
  assert.equal(explanation.explicitApprovalVersion, null);
  assert.deepEqual(explanation.matchingHistoryVersions, []);
  assert.equal(explanation.currentVersion, VERSION_2);
});

test("observed versions independently control existing-item coverage", () => {
  const sameVersion = facts("load", {
    evidence: evidence(["load"], {
      observedVersions: [{ itemId: ITEM, version: VERSION_2 }],
    }),
    currentVersion: VERSION_2,
  });
  const laterVersion = { ...sameVersion, currentVersion: "c".repeat(40) };
  const missingObservation = facts("load", {
    evidence: evidence(["load"], {
      observedVersions: [{ itemId: OTHER_ITEM, version: VERSION_2 }],
    }),
  });
  const ambiguousObservation = facts("load", {
    evidence: evidence(["load"], {
      observedVersions: [
        { itemId: ITEM, version: VERSION_1 },
        { itemId: ITEM, version: VERSION_2 },
      ],
    }),
  });

  assert.equal(decideApproval(sameVersion).outcome, "allowed");
  assert.equal(decideApproval(laterVersion).outcome, "soft-warning");
  assert.equal(statuses({ load: laterVersion }).load, "update-warning");
  assert.equal(decideApproval(missingObservation).outcome, "unverified");
  assert.equal(decideApproval(ambiguousObservation).outcome, "unverified");
  assert.equal(statuses({ load: missingObservation }).load, "uncertain");
  assert.equal(
    explainApprovalVersionCoverage(laterVersion).explicitApprovalVersion,
    null,
  );
});

test("passed and missing checks use scope coverage; disabled checks require direct download approval", () => {
  const loadOnly = evidence(["load"]);
  for (const scan of ["passed", "missing"]) {
    const download = facts("download", { scan, evidence: loadOnly });
    assert.equal(decideApproval(download).outcome, "allowed", scan);
    assert.equal(
      explainApprovalVersionCoverage(download).operationExplicitlyListed,
      false,
      scan,
    );
    assert.equal(statuses({ download }).download, "allowed", scan);
  }

  const disabledWithoutDownload = facts("download", {
    scan: "disabled",
    evidence: evidence(["load"], {
      itemId: ITEM,
      approvedVersion: VERSION_1,
    }),
  });
  const disabledWithDownload = facts("download", {
    scan: "disabled",
    evidence: evidence(["download", "load"], {
      itemId: ITEM,
      approvedVersion: VERSION_1,
    }),
  });
  assert.equal(
    decideApproval(disabledWithoutDownload).outcome,
    "approval-required",
  );
  assert.equal(
    explainApprovalVersionCoverage(disabledWithoutDownload)
      .operationExplicitlyListed,
    false,
  );
  assert.equal(decideApproval(disabledWithDownload).outcome, "allowed");
  assert.equal(
    explainApprovalVersionCoverage(disabledWithDownload)
      .operationExplicitlyListed,
    true,
  );
});

test("failed checks pause, and an unobserved later version stays unresolved", () => {
  for (const operation of ["download", "load"]) {
    const failed = facts(operation, { scan: "failed" });
    assert.equal(decideApproval(failed).outcome, "paused", operation);
    assert.equal(statuses({ [operation]: failed })[operation], "paused");
  }

  const laterWithNoObservation = facts("download", {
    currentVersion: VERSION_2,
    evidence: evidence(["load"], { observedVersions: [] }),
  });
  assert.equal(decideApproval(laterWithNoObservation).outcome, "unverified");
  assert.equal(
    explainApprovalVersionCoverage(laterWithNoObservation)
      .explicitApprovalVersion,
    null,
  );
  assert.equal(
    statuses({ download: laterWithNoObservation }).download,
    "uncertain",
  );
});
