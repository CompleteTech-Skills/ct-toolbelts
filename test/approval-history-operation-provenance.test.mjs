import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";

const OPERATIONS = ["search", "download", "load", "unload"];
const SCOPE = "belt";
const SCOPE_ID = "belt:provenance";
const OTHER_SCOPE = "provider";
const OTHER_SCOPE_ID = "provider:other";
const ITEM = "github.com/example-org/skills/provenance-demo";
const OTHER_ITEM = "github.com/example-org/skills/other-member";
const V1 = "1".repeat(40);
const V2 = "2".repeat(40);

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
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
      throw new Error(`Unexpected outcome: ${outcome}`);
  }
}

function makeEvidence(options = {}) {
  const {
    scope = SCOPE,
    scopeId = SCOPE_ID,
    setting = "never-ask",
    operations = ["load"],
    itemId,
    approvedVersion,
    valid = true,
  } = options;
  const observedVersions = Object.hasOwn(options, "observedVersions")
    ? options.observedVersions
    : [{ itemId: ITEM, version: V1 }];
  return freeze({
    valid,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined
      ? {}
      : { observedVersions: observedVersions.map((entry) => ({ ...entry })) }),
  });
}

function makeFacts(
  operation,
  {
    scope = SCOPE,
    scopeId = SCOPE_ID,
    setting = "never-ask",
    itemId = ITEM,
    currentVersion = V1,
    isNewItem = false,
    scan = "passed",
    evidence,
  } = {},
) {
  const base = { scope, scopeId, setting };
  if (evidence !== undefined) {
    base.evidence = evidence;
  }
  if (operation === "search") {
    return freeze({
      ...base,
      operation,
      itemId,
      currentVersion,
      isNewItem,
      scan,
    });
  }
  return freeze({
    ...base,
    operation,
    itemId,
    currentVersion,
    isNewItem,
    scan,
  });
}

function makeAssessments(options) {
  return freeze(
    Object.fromEntries(
      OPERATIONS.map((operation) => [operation, makeFacts(operation, options)]),
    ),
  );
}

function evaluateBundle(assessments) {
  const decisions = Object.fromEntries(
    OPERATIONS.map((op) => [op, decideApproval(assessments[op])]),
  );
  const coverage = Object.fromEntries(
    OPERATIONS.map((op) => [
      op,
      explainApprovalVersionCoverage(assessments[op]),
    ]),
  );
  const disclosureRows = discloseApprovalOperations(assessments);
  const disclosure = Object.fromEntries(
    disclosureRows.map((row) => [row.operation, row]),
  );

  assert.equal(Object.isFrozen(disclosureRows), true);
  assert.equal(disclosureRows.length, OPERATIONS.length);
  for (const op of OPERATIONS) {
    assert.equal(Object.isFrozen(decisions[op]), true);
    assert.equal(Object.isFrozen(coverage[op]), true);
    assert.equal(Object.isFrozen(disclosure[op]), true);
    assert.deepEqual(coverage[op].decision, decisions[op]);
    assert.equal(
      disclosure[op].status,
      statusForOutcome(decisions[op].outcome),
    );
    assert.equal(disclosure[op].reason, decisions[op].reason);
    assert.equal(coverage[op].itemId, assessments[op].itemId);
    assert.equal(coverage[op].currentVersion, assessments[op].currentVersion);
  }

  return { decisions, coverage, disclosure };
}

function stageEvidences({ itemId, approvedVersion, observedVersions } = {}) {
  return [
    {
      name: "load-only",
      evidence: makeEvidence({
        operations: ["load"],
        itemId,
        approvedVersion,
        observedVersions,
      }),
      inScope: true,
      explicit: { search: false, download: false, load: true, unload: false },
      impliedDownload: true,
    },
    {
      name: "load-and-download",
      evidence: makeEvidence({
        operations: ["load", "download"],
        itemId,
        approvedVersion,
        observedVersions,
      }),
      inScope: true,
      explicit: { search: false, download: true, load: true, unload: false },
      impliedDownload: false,
    },
    {
      name: "download-only",
      evidence: makeEvidence({
        operations: ["download"],
        itemId,
        approvedVersion,
        observedVersions,
      }),
      inScope: true,
      explicit: { search: false, download: true, load: false, unload: false },
      impliedDownload: false,
    },
    {
      name: "changed-scope",
      evidence: makeEvidence({
        scope: OTHER_SCOPE,
        scopeId: OTHER_SCOPE_ID,
        operations: ["download"],
        itemId,
        approvedVersion,
        observedVersions,
      }),
      inScope: false,
      explicit: { search: false, download: false, load: false, unload: false },
      impliedDownload: false,
    },
  ];
}

test("stage progression distinguishes explicit listing from load-implied download with history-only evidence", async (t) => {
  const stages = stageEvidences({
    observedVersions: [{ itemId: ITEM, version: V1 }],
  });

  for (const stage of stages) {
    await t.test(stage.name, () => {
      const assessments = makeAssessments({
        evidence: stage.evidence,
      });
      const { decisions, coverage, disclosure } = evaluateBundle(assessments);

      for (const op of OPERATIONS) {
        assert.equal(
          coverage[op].operationExplicitlyListed,
          stage.explicit[op],
        );
        assert.equal(coverage[op].explicitApprovalVersion, null);
        const expectedHistory = stage.inScope && op !== "search" ? [V1] : [];
        assert.deepEqual(coverage[op].matchingHistoryVersions, expectedHistory);
      }

      if (stage.name === "load-only") {
        assert.equal(coverage.load.operationExplicitlyListed, true);
        assert.equal(decisions.load.outcome, "allowed");
        assert.equal(coverage.download.operationExplicitlyListed, false);
        assert.equal(decisions.download.outcome, "allowed");
        assert.equal(disclosure.download.status, "allowed");
        assert.equal(decisions.search.outcome, "approval-required");
        assert.equal(decisions.unload.outcome, "approval-required");
      } else if (stage.name === "load-and-download") {
        assert.equal(coverage.load.operationExplicitlyListed, true);
        assert.equal(coverage.download.operationExplicitlyListed, true);
        assert.equal(decisions.load.outcome, "allowed");
        assert.equal(decisions.download.outcome, "allowed");
        assert.equal(decisions.search.outcome, "approval-required");
        assert.equal(decisions.unload.outcome, "approval-required");
      } else if (stage.name === "download-only") {
        assert.equal(coverage.download.operationExplicitlyListed, true);
        assert.equal(decisions.download.outcome, "allowed");
        assert.equal(coverage.load.operationExplicitlyListed, false);
        assert.equal(decisions.load.outcome, "approval-required");
        assert.equal(disclosure.load.status, "approval-required");
        assert.equal(decisions.search.outcome, "approval-required");
        assert.equal(decisions.unload.outcome, "approval-required");
      } else {
        for (const op of OPERATIONS) {
          assert.equal(coverage[op].operationExplicitlyListed, false);
          assert.equal(decisions[op].outcome, "approval-required");
          assert.equal(disclosure[op].status, "approval-required");
        }
      }
    });
  }
});

test("explicit approval version stays distinct from observation history across stage progression", async (t) => {
  const stages = stageEvidences({
    itemId: ITEM,
    approvedVersion: V1,
    observedVersions: [{ itemId: ITEM, version: V1 }],
  });

  for (const stage of stages) {
    await t.test(stage.name, () => {
      const assessments = makeAssessments({ evidence: stage.evidence });
      const { decisions, coverage } = evaluateBundle(assessments);

      for (const op of OPERATIONS) {
        assert.equal(
          coverage[op].operationExplicitlyListed,
          stage.explicit[op],
        );
        assert.deepEqual(
          coverage[op].matchingHistoryVersions,
          stage.inScope && op !== "search" ? [V1] : [],
        );
      }

      if (stage.name === "load-only") {
        assert.equal(coverage.load.explicitApprovalVersion, V1);
        assert.equal(coverage.download.explicitApprovalVersion, V1);
        assert.equal(coverage.download.operationExplicitlyListed, false);
        assert.equal(decisions.download.outcome, "allowed");
        assert.equal(coverage.search.explicitApprovalVersion, null);
        assert.equal(coverage.unload.explicitApprovalVersion, null);
      } else if (stage.name === "load-and-download") {
        assert.equal(coverage.load.explicitApprovalVersion, V1);
        assert.equal(coverage.download.explicitApprovalVersion, V1);
        assert.equal(coverage.download.operationExplicitlyListed, true);
      } else if (stage.name === "download-only") {
        assert.equal(coverage.download.explicitApprovalVersion, V1);
        assert.equal(coverage.load.explicitApprovalVersion, null);
        assert.equal(decisions.load.outcome, "approval-required");
      } else {
        for (const op of OPERATIONS) {
          assert.equal(coverage[op].explicitApprovalVersion, null);
          assert.equal(decisions[op].outcome, "approval-required");
        }
      }
    });
  }
});

test("stages crossed with different observed member, changed version, missing evidence, and failed scan", async (t) => {
  const conditions = [
    {
      name: "different-observed-member",
      observedVersions: [{ itemId: OTHER_ITEM, version: V1 }],
      currentVersion: V1,
      scan: "passed",
      missingEvidence: false,
      expectedHistory: [],
      expectedCoveredOutcome: "unverified",
    },
    {
      name: "changed-version",
      observedVersions: [{ itemId: ITEM, version: V1 }],
      currentVersion: V2,
      scan: "passed",
      missingEvidence: false,
      expectedHistory: [V1],
      expectedCoveredOutcome: "soft-warning",
    },
    {
      name: "missing-evidence",
      observedVersions: [{ itemId: ITEM, version: V1 }],
      currentVersion: V1,
      scan: "passed",
      missingEvidence: true,
      expectedHistory: [],
      expectedCoveredOutcome: "approval-required",
    },
    {
      name: "failed-scan",
      observedVersions: [{ itemId: ITEM, version: V1 }],
      currentVersion: V1,
      scan: "failed",
      missingEvidence: false,
      expectedHistory: [V1],
      expectedCoveredOutcome: "paused",
    },
  ];

  for (const condition of conditions) {
    const stages = stageEvidences({
      observedVersions: condition.observedVersions,
    });

    for (const stage of stages) {
      await t.test(`${condition.name} / ${stage.name}`, () => {
        const assessments = makeAssessments({
          currentVersion: condition.currentVersion,
          scan: condition.scan,
          evidence: condition.missingEvidence ? undefined : stage.evidence,
        });
        const { decisions, coverage, disclosure } = evaluateBundle(assessments);

        for (const op of OPERATIONS) {
          const isVersioned = op === "download" || op === "load";
          const expectedExplicit =
            !condition.missingEvidence && stage.explicit[op];
          const expectedHistory =
            !condition.missingEvidence && stage.inScope && op !== "search"
              ? condition.expectedHistory
              : [];

          assert.equal(
            coverage[op].operationExplicitlyListed,
            expectedExplicit,
          );
          assert.equal(coverage[op].explicitApprovalVersion, null);
          assert.deepEqual(
            coverage[op].matchingHistoryVersions,
            expectedHistory,
          );

          if (condition.missingEvidence) {
            assert.equal(decisions[op].outcome, "approval-required");
            assert.equal(decisions[op].requiresHumanApproval, true);
            assert.equal(disclosure[op].status, "approval-required");
            continue;
          }

          if (condition.scan === "failed" && isVersioned) {
            assert.equal(decisions[op].outcome, "paused");
            assert.equal(decisions[op].requiresHumanApproval, true);
            assert.equal(disclosure[op].status, "paused");
            continue;
          }

          const covered =
            stage.inScope &&
            (stage.explicit[op] ||
              (stage.impliedDownload && op === "download"));
          if (!covered) {
            assert.equal(decisions[op].outcome, "approval-required");
            assert.equal(decisions[op].requiresHumanApproval, true);
          } else {
            assert.equal(
              decisions[op].outcome,
              condition.expectedCoveredOutcome,
            );
            if (condition.expectedCoveredOutcome === "unverified") {
              assert.equal(decisions[op].requiresHumanApproval, true);
              assert.equal(disclosure[op].status, "uncertain");
            } else if (condition.expectedCoveredOutcome === "soft-warning") {
              assert.equal(decisions[op].requiresHumanApproval, false);
              assert.equal(disclosure[op].status, "update-warning");
            }
          }
        }
      });
    }
  }
});

test("same-scope belt id change is treated as out of scope like provider change", () => {
  const evidence = makeEvidence({
    scope: SCOPE,
    scopeId: "belt:other",
    operations: ["load", "download"],
    itemId: ITEM,
    approvedVersion: V1,
    observedVersions: [{ itemId: ITEM, version: V1 }],
  });
  const assessments = makeAssessments({ evidence });
  const { decisions, coverage, disclosure } = evaluateBundle(assessments);

  for (const op of OPERATIONS) {
    assert.equal(coverage[op].operationExplicitlyListed, false);
    assert.equal(coverage[op].explicitApprovalVersion, null);
    assert.deepEqual(coverage[op].matchingHistoryVersions, []);
    assert.equal(decisions[op].outcome, "approval-required");
    assert.equal(decisions[op].requiresHumanApproval, true);
    assert.equal(disclosure[op].status, "approval-required");
  }
});

test("conflicting observed history prevents explicit approval version from claiming permission", () => {
  const evidence = makeEvidence({
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: V1,
    observedVersions: [{ itemId: ITEM, version: V2 }],
  });
  const assessments = makeAssessments({ evidence, currentVersion: V1 });
  const { decisions, coverage } = evaluateBundle(assessments);

  assert.equal(coverage.load.operationExplicitlyListed, true);
  assert.equal(coverage.download.operationExplicitlyListed, false);
  assert.equal(coverage.load.explicitApprovalVersion, null);
  assert.equal(coverage.download.explicitApprovalVersion, null);
  assert.deepEqual(coverage.load.matchingHistoryVersions, [V2]);
  assert.deepEqual(coverage.download.matchingHistoryVersions, [V2]);
  assert.equal(decisions.load.outcome, "soft-warning");
  assert.equal(decisions.download.outcome, "soft-warning");
});

test("disabled scan allows download only when explicitly listed for exact item and version", () => {
  for (const stage of stageEvidences({
    itemId: ITEM,
    approvedVersion: V1,
    observedVersions: [{ itemId: ITEM, version: V2 }],
  })) {
    const assessments = makeAssessments({
      evidence: stage.evidence,
      currentVersion: V1,
      scan: "disabled",
    });
    const { decisions, coverage } = evaluateBundle(assessments);

    if (stage.name === "load-only") {
      assert.equal(coverage.download.operationExplicitlyListed, false);
      assert.equal(coverage.download.explicitApprovalVersion, null);
      assert.equal(decisions.download.outcome, "approval-required");
      assert.equal(coverage.load.operationExplicitlyListed, true);
      assert.equal(coverage.load.explicitApprovalVersion, V1);
      assert.equal(decisions.load.outcome, "allowed");
    } else if (stage.name === "load-and-download") {
      assert.equal(coverage.download.operationExplicitlyListed, true);
      assert.equal(coverage.download.explicitApprovalVersion, V1);
      assert.equal(decisions.download.outcome, "allowed");
      assert.equal(coverage.load.operationExplicitlyListed, true);
      assert.equal(coverage.load.explicitApprovalVersion, V1);
      assert.equal(decisions.load.outcome, "allowed");
    } else if (stage.name === "download-only") {
      assert.equal(coverage.download.operationExplicitlyListed, true);
      assert.equal(coverage.download.explicitApprovalVersion, V1);
      assert.equal(decisions.download.outcome, "allowed");
      assert.equal(coverage.load.operationExplicitlyListed, false);
      assert.equal(coverage.load.explicitApprovalVersion, null);
      assert.equal(decisions.load.outcome, "approval-required");
    } else {
      assert.equal(coverage.download.operationExplicitlyListed, false);
      assert.equal(coverage.download.explicitApprovalVersion, null);
      assert.equal(decisions.download.outcome, "approval-required");
      assert.equal(coverage.load.operationExplicitlyListed, false);
      assert.equal(coverage.load.explicitApprovalVersion, null);
      assert.equal(decisions.load.outcome, "approval-required");
    }
  }
});

test("incomplete facts never produce permission", async (t) => {
  const cases = [
    {
      name: "evidence-missing",
      assessments: makeAssessments({ evidence: undefined }),
      expected: "approval-required",
    },
    {
      name: "evidence-invalid",
      assessments: makeAssessments({
        evidence: makeEvidence({
          valid: false,
          operations: ["load", "download"],
          itemId: ITEM,
          approvedVersion: V1,
        }),
      }),
      expected: "approval-required",
    },
    {
      name: "no-history-or-approved-version-for-existing-item",
      assessments: makeAssessments({
        evidence: makeEvidence({
          operations: ["load", "download"],
          observedVersions: undefined,
        }),
      }),
      expected: "unverified",
    },
    {
      name: "blank-current-version",
      assessments: makeAssessments({
        currentVersion: "   ",
        evidence: makeEvidence({
          operations: ["load", "download"],
          itemId: ITEM,
          approvedVersion: V1,
        }),
      }),
      expected: "unverified",
    },
    {
      name: "ambiguous-observed-history",
      assessments: makeAssessments({
        evidence: makeEvidence({
          operations: ["load", "download"],
          observedVersions: [
            { itemId: ITEM, version: V1 },
            { itemId: ITEM, version: V2 },
          ],
        }),
      }),
      expected: "unverified",
    },
    {
      name: "missing-scan-on-load",
      assessments: makeAssessments({
        scan: "missing",
        evidence: makeEvidence({
          operations: ["load"],
          itemId: ITEM,
          approvedVersion: V1,
        }),
      }),
      onlyOp: "load",
      expected: "unverified",
    },
    {
      name: "ambiguous-scan-on-versioned-ops",
      assessments: makeAssessments({
        scan: "ambiguous",
        evidence: makeEvidence({
          operations: ["load", "download"],
          itemId: ITEM,
          approvedVersion: V1,
        }),
      }),
      expected: "unverified",
    },
    {
      name: "invalid-scan-on-versioned-ops",
      assessments: makeAssessments({
        scan: "invalid",
        evidence: makeEvidence({
          operations: ["load", "download"],
          itemId: ITEM,
          approvedVersion: V1,
        }),
      }),
      expected: "unverified",
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, () => {
      const { decisions, coverage, disclosure } = evaluateBundle(
        testCase.assessments,
      );
      const opsToCheck = testCase.onlyOp
        ? [testCase.onlyOp]
        : ["download", "load"];
      for (const op of opsToCheck) {
        assert.notEqual(decisions[op].outcome, "allowed");
        assert.equal(decisions[op].outcome, testCase.expected);
        assert.equal(decisions[op].requiresHumanApproval, true);
        assert.deepEqual(coverage[op].decision, decisions[op]);
        assert.equal(
          disclosure[op].status,
          statusForOutcome(testCase.expected),
        );
      }
    });
  }
});

test("inconsistent scope across disclosure assessments stays uncertain while preserving failed-scan pause", () => {
  const validEvidence = makeEvidence({ operations: ["load", "download"] });
  const mixed = freeze({
    search: makeFacts("search", { evidence: validEvidence }),
    download: makeFacts("download", {
      scope: OTHER_SCOPE,
      scopeId: OTHER_SCOPE_ID,
      evidence: validEvidence,
      scan: "passed",
    }),
    load: makeFacts("load", {
      evidence: validEvidence,
      scan: "failed",
    }),
    unload: makeFacts("unload", { evidence: validEvidence }),
  });

  const rows = Object.fromEntries(
    discloseApprovalOperations(mixed).map((row) => [row.operation, row]),
  );
  assert.equal(rows.search.status, "uncertain");
  assert.equal(rows.download.status, "uncertain");
  assert.equal(rows.unload.status, "uncertain");
  assert.equal(rows.load.status, "paused");
  assert.equal(rows.load.reason, decideApproval(mixed.load).reason);
});
