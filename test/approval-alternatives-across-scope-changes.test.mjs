import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  compareApprovalScopes,
  compareApprovalScopesDetailed,
} from "../packages/core/src/approval-scope-disagreement.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

const SKILL_UPDATED = "skill:guide";
const TOOL_ALPHA = "tool:alpha";
const TOOL_BETA = "tool:beta";
const NEW_MEMBER = "skill:helper";

const SCOPE_IDS = Object.freeze({
  skill: SKILL_UPDATED,
  belt: "belt:review-kit",
  provider: "provider:example-provider",
  source: "source:github.com/example-org/review-kit",
  organization: "org:example-org",
});

const ALL_SCOPES = Object.freeze([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);

const BROAD_SCOPES = Object.freeze([
  "belt",
  "provider",
  "source",
  "organization",
]);

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function makeBelt() {
  return deepFreeze({
    name: "review-kit",
    version: "2.0.0",
    items: [
      { kind: "skill", name: "guide", id: SKILL_UPDATED, version: "v2" },
      { kind: "tool", name: "alpha", id: TOOL_ALPHA, version: "1.0.0" },
      { kind: "tool", name: "beta", id: TOOL_BETA, version: "1.0.0" },
      {
        kind: "skill",
        name: "helper",
        id: NEW_MEMBER,
        version: "1.0.0",
        isNewItem: true,
      },
    ],
  });
}

function toFacts(scope, scopeId, setting, operation, evidence) {
  const common = {
    scope,
    scopeId,
    setting,
    ...(evidence === undefined ? {} : { evidence }),
  };
  if (operation.operation === "search") {
    return deepFreeze({
      ...common,
      operation: "search",
      ...(operation.itemId === undefined ? {} : { itemId: operation.itemId }),
      ...(operation.currentVersion === undefined
        ? {}
        : { currentVersion: operation.currentVersion }),
      ...(operation.isNewItem === undefined
        ? {}
        : { isNewItem: operation.isNewItem }),
      ...(operation.scan === undefined ? {} : { scan: operation.scan }),
    });
  }
  return deepFreeze({
    ...common,
    operation: operation.operation,
    itemId: operation.itemId,
    currentVersion: operation.currentVersion,
    isNewItem: operation.isNewItem,
    scan: operation.scan,
  });
}

function makeEvidence(scope, scopeId, setting, overrides = {}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: ["search"],
    ...overrides,
  });
}

function buildOperations() {
  return deepFreeze([
    {
      id: "rev1-search-guide",
      revisionId: "rev-1",
      operation: "search",
      itemId: SKILL_UPDATED,
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "rev1-download-alpha",
      revisionId: "rev-1",
      operation: "download",
      itemId: TOOL_ALPHA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "missing",
    },
    {
      id: "rev1-load-guide-updated",
      revisionId: "rev-2",
      operation: "load",
      itemId: SKILL_UPDATED,
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "rev2-load-alpha-missing-scan",
      revisionId: "rev-2",
      operation: "load",
      itemId: TOOL_ALPHA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "missing",
    },
    {
      id: "rev2-load-beta-failed-scan",
      revisionId: "rev-2",
      operation: "load",
      itemId: TOOL_BETA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "rev2-load-helper-new",
      revisionId: "rev-2",
      operation: "load",
      itemId: NEW_MEMBER,
      currentVersion: "1.0.0",
      isNewItem: true,
      scan: "passed",
    },
    {
      id: "rev2-unload-beta",
      revisionId: "rev-2",
      operation: "unload",
      itemId: TOOL_BETA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
  ]);
}

function buildAlternativesForScope(scope, scopeId) {
  const oneTime = {
    id: "alt-one-time",
    setting: "one-time",
    evidence: [
      {
        operationId: "rev1-search-guide",
        evidence: makeEvidence(scope, scopeId, "one-time", {
          operations: ["search"],
          itemId: SKILL_UPDATED,
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "rev1-download-alpha",
        evidence: makeEvidence(scope, scopeId, "one-time", {
          operations: ["download"],
          itemId: TOOL_ALPHA,
          approvedVersion: "1.0.0",
        }),
      },
      {
        operationId: "rev1-load-guide-updated",
        evidence: makeEvidence(scope, scopeId, "one-time", {
          operations: ["load"],
          itemId: SKILL_UPDATED,
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "rev2-load-alpha-missing-scan",
        evidence: makeEvidence(scope, scopeId, "one-time", {
          operations: ["load"],
          itemId: TOOL_ALPHA,
          approvedVersion: "1.0.0",
        }),
      },
      {
        operationId: "rev2-load-beta-failed-scan",
        evidence: makeEvidence(scope, scopeId, "one-time", {
          operations: ["load"],
          itemId: TOOL_BETA,
          approvedVersion: "1.0.0",
        }),
      },
      // Withdrawn record for unload.
      {
        operationId: "rev2-unload-beta",
        evidence: makeEvidence(scope, scopeId, "one-time", {
          valid: false,
          operations: ["unload"],
          itemId: TOOL_BETA,
          approvedVersion: "1.0.0",
        }),
      },
      // Missing observation: no snapshot for rev2-load-helper-new.
    ],
  };

  const oneTimePlusUpdates = {
    id: "alt-updates",
    setting: "one-time-plus-updates",
    evidence: [
      // Withdrawn search record.
      {
        operationId: "rev1-search-guide",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          valid: false,
          operations: ["search"],
          itemId: SKILL_UPDATED,
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "rev1-download-alpha",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          operations: ["download"],
          itemId: TOOL_ALPHA,
          approvedVersion: "1.0.0",
        }),
      },
      {
        operationId: "rev1-load-guide-updated",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          operations: ["load"],
          itemId: SKILL_UPDATED,
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "rev2-load-alpha-missing-scan",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          operations: ["load"],
          itemId: TOOL_ALPHA,
          approvedVersion: "1.0.0",
        }),
      },
      {
        operationId: "rev2-load-beta-failed-scan",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          operations: ["load"],
          itemId: TOOL_BETA,
          approvedVersion: "1.0.0",
        }),
      },
      {
        operationId: "rev2-load-helper-new",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          operations: ["load"],
          itemId: SKILL_UPDATED,
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "rev2-unload-beta",
        evidence: makeEvidence(scope, scopeId, "one-time-plus-updates", {
          operations: ["unload"],
          itemId: TOOL_BETA,
          approvedVersion: "1.0.0",
        }),
      },
    ],
  };

  const neverAsk = {
    id: "alt-never-ask",
    setting: "never-ask",
    evidence: [
      {
        operationId: "rev1-search-guide",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["search"],
        }),
      },
      // Load grant covers download under never-ask when before scan.
      {
        operationId: "rev1-download-alpha",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["load"],
          observedVersions: [{ itemId: TOOL_ALPHA, version: "1.0.0" }],
        }),
      },
      {
        operationId: "rev1-load-guide-updated",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["load"],
          observedVersions: [{ itemId: SKILL_UPDATED, version: "v1" }],
        }),
      },
      {
        operationId: "rev2-load-alpha-missing-scan",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["load"],
          observedVersions: [{ itemId: TOOL_ALPHA, version: "1.0.0" }],
        }),
      },
      {
        operationId: "rev2-load-beta-failed-scan",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["load"],
          observedVersions: [{ itemId: TOOL_BETA, version: "1.0.0" }],
        }),
      },
      {
        operationId: "rev2-load-helper-new",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["load"],
        }),
      },
      {
        operationId: "rev2-unload-beta",
        evidence: makeEvidence(scope, scopeId, "never-ask", {
          operations: ["unload"],
        }),
      },
    ],
  };

  return deepFreeze([oneTime, oneTimePlusUpdates, neverAsk]);
}

function summaryMap(grid) {
  return Object.fromEntries(
    grid.summaries.map((summary) => [summary.id, summary]),
  );
}

function outcomeMap(outcomes) {
  return Object.fromEntries(
    outcomes.map((entry) => [entry.alternativeId, entry.outcome]),
  );
}

test("grid cells match individual decisions across all broad scopes and alternative orders", () => {
  const belt = makeBelt();
  assert.equal(belt.items.length, 4);
  assert.deepEqual(
    belt.items.map((item) => item.id),
    [SKILL_UPDATED, TOOL_ALPHA, TOOL_BETA, NEW_MEMBER],
  );

  const operations = buildOperations();

  for (const scope of BROAD_SCOPES) {
    const scopeId = SCOPE_IDS[scope];
    const baseAlternatives = buildAlternativesForScope(scope, scopeId);
    const orders = [
      [baseAlternatives[0], baseAlternatives[1], baseAlternatives[2]],
      [baseAlternatives[2], baseAlternatives[0], baseAlternatives[1]],
      [baseAlternatives[1], baseAlternatives[2], baseAlternatives[0]],
    ];

    let referenceSummaries;
    let referenceDivergence;

    for (const alternatives of orders) {
      const input = deepFreeze({
        scope,
        scopeId,
        operations,
        alternatives,
      });
      const grid = compareApprovalSettingImpact(input);
      const repeated = compareApprovalSettingImpact(input);
      assert.deepEqual(grid, repeated);

      assert.equal(grid.cells.length, 3);
      for (const cell of grid.cells) {
        const alternative = alternatives.find(
          (entry) => entry.id === cell.alternativeId,
        );
        assert.ok(alternative);
        assert.equal(cell.setting, alternative.setting);
        assert.equal(cell.results.length, operations.length);

        for (const result of cell.results) {
          const op = operations.find(
            (entry) => entry.id === result.operationId,
          );
          const snapshot = alternative.evidence.find(
            (entry) => entry.operationId === result.operationId,
          );
          const expected = decideApproval(
            toFacts(
              scope,
              scopeId,
              alternative.setting,
              op,
              snapshot?.evidence,
            ),
          );
          assert.equal(result.revisionId, op.revisionId);
          assert.equal(result.operation, op.operation);
          assert.deepEqual(result.decision, expected);
        }
      }

      const expectedSummaries = {
        "alt-one-time": {
          id: "alt-one-time",
          setting: "one-time",
          questions: 3, // updated guide, new helper, withdrawn unload
          warnings: 0,
          pauses: 1, // failed scan on beta
          unverified: 1, // missing scan on alpha load
        },
        "alt-updates": {
          id: "alt-updates",
          setting: "one-time-plus-updates",
          questions: 2, // withdrawn search, new helper
          warnings: 1, // updated guide
          pauses: 1, // failed scan on beta
          unverified: 1, // missing scan on alpha load
        },
        "alt-never-ask": {
          id: "alt-never-ask",
          setting: "never-ask",
          questions: 0,
          warnings: 1, // updated guide
          pauses: 1, // failed scan on beta
          unverified: 1, // missing scan on alpha load
        },
      };

      const actualSummaries = summaryMap(grid);
      assert.deepEqual(actualSummaries, expectedSummaries);

      assert.ok(grid.firstDivergence);
      assert.equal(grid.firstDivergence.operationId, "rev1-search-guide");
      assert.equal(grid.firstDivergence.revisionId, "rev-1");
      assert.equal(grid.firstDivergence.operation, "search");
      assert.deepEqual(outcomeMap(grid.firstDivergence.outcomes), {
        "alt-one-time": "allowed",
        "alt-updates": "approval-required",
        "alt-never-ask": "allowed",
      });

      if (referenceSummaries === undefined) {
        referenceSummaries = actualSummaries;
        referenceDivergence = outcomeMap(grid.firstDivergence.outcomes);
      } else {
        assert.deepEqual(actualSummaries, referenceSummaries);
        assert.deepEqual(
          outcomeMap(grid.firstDivergence.outcomes),
          referenceDivergence,
        );
      }

      // Spot-check exact reasons and unanswered requirements stay attached to each operation.
      const byAlt = Object.fromEntries(
        grid.cells.map((cell) => [
          cell.alternativeId,
          Object.fromEntries(
            cell.results.map((result) => [result.operationId, result.decision]),
          ),
        ]),
      );

      assert.deepEqual(byAlt["alt-one-time"]["rev1-load-guide-updated"], {
        outcome: "approval-required",
        reason: "This version differs from the exact approved version.",
        requiresHumanApproval: true,
      });
      assert.deepEqual(byAlt["alt-updates"]["rev1-load-guide-updated"], {
        outcome: "soft-warning",
        reason:
          "The approved item changed; updates remain covered with a soft warning.",
        requiresHumanApproval: false,
      });
      assert.deepEqual(byAlt["alt-never-ask"]["rev1-load-guide-updated"], {
        outcome: "soft-warning",
        reason:
          "The approved item changed; updates remain covered with a soft warning.",
        requiresHumanApproval: false,
      });

      assert.deepEqual(byAlt["alt-updates"]["rev1-search-guide"], {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
      });
      assert.deepEqual(byAlt["alt-one-time"]["rev2-unload-beta"], {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
      });
      assert.deepEqual(byAlt["alt-one-time"]["rev2-load-helper-new"], {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
      });
      assert.deepEqual(byAlt["alt-updates"]["rev2-load-helper-new"], {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
      });
      assert.deepEqual(byAlt["alt-never-ask"]["rev2-load-helper-new"], {
        outcome: "allowed",
        reason: "The matching scope approval covers this new item.",
        requiresHumanApproval: false,
      });

      for (const altId of ["alt-one-time", "alt-updates", "alt-never-ask"]) {
        assert.deepEqual(byAlt[altId]["rev2-load-alpha-missing-scan"], {
          outcome: "unverified",
          reason: "Scan evidence is missing, ambiguous, or invalid.",
          requiresHumanApproval: true,
        });
        assert.deepEqual(byAlt[altId]["rev2-load-beta-failed-scan"], {
          outcome: "paused",
          reason: "The security scan failed; the item is paused.",
          requiresHumanApproval: true,
        });
      }
    }
  }
});

test("skill scope keeps never-ask unverified and pauses failed scans under every setting", () => {
  const skillOperations = deepFreeze([
    {
      id: "skill-search-v1",
      revisionId: "rev-1",
      operation: "search",
      itemId: SKILL_UPDATED,
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "skill-download-before-scan",
      revisionId: "rev-1",
      operation: "download",
      itemId: SKILL_UPDATED,
      currentVersion: "v2",
      isNewItem: false,
      scan: "missing",
    },
    {
      id: "skill-load-updated",
      revisionId: "rev-2",
      operation: "load",
      itemId: SKILL_UPDATED,
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "skill-load-failed-scan",
      revisionId: "rev-2",
      operation: "load",
      itemId: SKILL_UPDATED,
      currentVersion: "v2",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "skill-unload-withdrawn",
      revisionId: "rev-2",
      operation: "unload",
      itemId: SKILL_UPDATED,
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const alternatives = deepFreeze(
    SETTINGS.map((setting) => ({
      id: `skill-${setting}`,
      setting,
      evidence: [
        {
          operationId: "skill-search-v1",
          evidence: makeEvidence("skill", SKILL_UPDATED, setting, {
            operations: ["search"],
            itemId: SKILL_UPDATED,
            approvedVersion: "v1",
          }),
        },
        {
          operationId: "skill-download-before-scan",
          evidence: makeEvidence("skill", SKILL_UPDATED, setting, {
            operations: ["download"],
            itemId: SKILL_UPDATED,
            approvedVersion: "v2",
          }),
        },
        {
          operationId: "skill-load-updated",
          evidence: makeEvidence("skill", SKILL_UPDATED, setting, {
            operations: ["load"],
            itemId: SKILL_UPDATED,
            approvedVersion: "v1",
          }),
        },
        {
          operationId: "skill-load-failed-scan",
          evidence: makeEvidence("skill", SKILL_UPDATED, setting, {
            operations: ["load"],
            itemId: SKILL_UPDATED,
            approvedVersion: "v2",
          }),
        },
        {
          operationId: "skill-unload-withdrawn",
          evidence: makeEvidence("skill", SKILL_UPDATED, setting, {
            valid: false,
            operations: ["unload"],
            itemId: SKILL_UPDATED,
            approvedVersion: "v2",
          }),
        },
      ],
    })),
  );

  const forward = compareApprovalSettingImpact({
    scope: "skill",
    scopeId: SKILL_UPDATED,
    operations: skillOperations,
    alternatives,
  });
  const reversed = compareApprovalSettingImpact({
    scope: "skill",
    scopeId: SKILL_UPDATED,
    operations: skillOperations,
    alternatives: [...alternatives].reverse(),
  });

  assert.deepEqual(summaryMap(forward), summaryMap(reversed));
  assert.deepEqual(summaryMap(forward), {
    "skill-one-time": {
      id: "skill-one-time",
      setting: "one-time",
      questions: 2, // updated load, withdrawn unload
      warnings: 0,
      pauses: 1, // failed scan
      unverified: 0,
    },
    "skill-one-time-plus-updates": {
      id: "skill-one-time-plus-updates",
      setting: "one-time-plus-updates",
      questions: 1, // withdrawn unload
      warnings: 1, // updated load
      pauses: 1, // failed scan
      unverified: 0,
    },
    "skill-never-ask": {
      id: "skill-never-ask",
      setting: "never-ask",
      questions: 0,
      warnings: 0,
      pauses: 1, // scan failure still pauses before invalid setting check
      unverified: 4, // search, download, load, unload are unverified on skill scope
    },
  });

  const neverAskCell = forward.cells.find(
    (cell) => cell.alternativeId === "skill-never-ask",
  );
  for (const result of neverAskCell.results) {
    if (result.operationId === "skill-load-failed-scan") {
      assert.deepEqual(result.decision, {
        outcome: "paused",
        reason: "The security scan failed; the item is paused.",
        requiresHumanApproval: true,
      });
    } else {
      assert.deepEqual(result.decision, {
        outcome: "unverified",
        reason:
          "Never ask is not an available setting for an individual skill.",
        requiresHumanApproval: true,
      });
    }
  }

  for (const cell of forward.cells) {
    const alternative = alternatives.find(
      (entry) => entry.id === cell.alternativeId,
    );
    for (const result of cell.results) {
      const op = skillOperations.find(
        (entry) => entry.id === result.operationId,
      );
      const snapshot = alternative.evidence.find(
        (entry) => entry.operationId === result.operationId,
      );
      assert.deepEqual(
        result.decision,
        decideApproval(
          toFacts(
            "skill",
            SKILL_UPDATED,
            alternative.setting,
            op,
            snapshot?.evidence,
          ),
        ),
      );
    }
  }
});

test("scope comparisons agree with impact grid cells across all five scopes", () => {
  const updatedLoad = {
    id: "op-load-guide-v2",
    revisionId: "rev-2",
    operation: "load",
    itemId: SKILL_UPDATED,
    currentVersion: "v2",
    isNewItem: false,
    scan: "passed",
  };

  const factsByScope = ALL_SCOPES.map((scope) => {
    const scopeId = SCOPE_IDS[scope];
    const setting = scope === "skill" ? "one-time" : "one-time-plus-updates";
    const evidence = makeEvidence(scope, scopeId, setting, {
      operations: ["load"],
      itemId: SKILL_UPDATED,
      approvedVersion: "v1",
    });
    return {
      scope,
      scopeId,
      setting,
      evidence,
      facts: toFacts(scope, scopeId, setting, updatedLoad, evidence),
    };
  });

  const suppliedFacts = deepFreeze(factsByScope.map((entry) => entry.facts));
  const summaryComparison = compareApprovalScopes(suppliedFacts);
  const detailedComparison = compareApprovalScopesDetailed(suppliedFacts);

  assert.equal(summaryComparison.length, 1);
  assert.equal(detailedComparison.length, 1);
  assert.equal(summaryComparison[0].status, "disagreement");
  assert.equal(detailedComparison[0].status, "disagreement");

  // Reordering supplied scopes produces the exact same comparison.
  assert.deepEqual(
    compareApprovalScopesDetailed([...suppliedFacts].reverse()),
    detailedComparison,
  );

  for (const entry of factsByScope) {
    const grid = compareApprovalSettingImpact({
      scope: entry.scope,
      scopeId: entry.scopeId,
      operations: [updatedLoad],
      alternatives: [
        {
          id: `only-${entry.scope}`,
          setting: entry.setting,
          evidence: [{ operationId: updatedLoad.id, evidence: entry.evidence }],
        },
      ],
    });
    const gridDecision = grid.cells[0].results[0].decision;
    const individual = decideApproval(entry.facts);
    const detailedRecord = detailedComparison[0].records.find(
      (record) => record.scope === entry.scope,
    );
    const summaryRecord = summaryComparison[0].records.find(
      (record) => record.scope === entry.scope,
    );

    assert.deepEqual(gridDecision, individual);
    assert.ok(detailedRecord);
    assert.ok(summaryRecord);
    assert.equal(detailedRecord.scopeId, entry.scopeId);
    assert.equal(detailedRecord.setting, entry.setting);
    assert.equal(detailedRecord.outcome, gridDecision.outcome);
    assert.equal(detailedRecord.reason, gridDecision.reason);
    assert.equal(
      detailedRecord.requiresHumanApproval,
      gridDecision.requiresHumanApproval,
    );
    assert.equal(summaryRecord.outcome, gridDecision.outcome);
    assert.equal(
      summaryRecord.requiresHumanApproval,
      gridDecision.requiresHumanApproval,
    );
  }
});

test("alternatives never combine evidence into a grant and return pure data", () => {
  const operations = deepFreeze([
    {
      id: "op-download-alpha",
      revisionId: "rev-1",
      operation: "download",
      itemId: TOOL_ALPHA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "missing",
    },
    {
      id: "op-load-alpha",
      revisionId: "rev-1",
      operation: "load",
      itemId: TOOL_ALPHA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-unload-alpha",
      revisionId: "rev-1",
      operation: "unload",
      itemId: TOOL_ALPHA,
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const input = deepFreeze({
    scope: "belt",
    scopeId: SCOPE_IDS.belt,
    operations,
    alternatives: [
      {
        id: "alt-download-only",
        setting: "one-time",
        evidence: [
          {
            operationId: "op-download-alpha",
            evidence: makeEvidence("belt", SCOPE_IDS.belt, "one-time", {
              operations: ["download"],
              itemId: TOOL_ALPHA,
              approvedVersion: "1.0.0",
            }),
          },
        ],
      },
      {
        id: "alt-load-only",
        setting: "one-time-plus-updates",
        evidence: [
          {
            operationId: "op-load-alpha",
            evidence: makeEvidence(
              "belt",
              SCOPE_IDS.belt,
              "one-time-plus-updates",
              {
                operations: ["load"],
                itemId: TOOL_ALPHA,
                approvedVersion: "1.0.0",
              },
            ),
          },
        ],
      },
      {
        id: "alt-unload-only",
        setting: "never-ask",
        evidence: [
          {
            operationId: "op-unload-alpha",
            evidence: makeEvidence("belt", SCOPE_IDS.belt, "never-ask", {
              operations: ["unload"],
            }),
          },
        ],
      },
    ],
  });

  const grid = compareApprovalSettingImpact(input);
  assert.deepEqual(Object.keys(grid).sort(), [
    "cells",
    "firstDivergence",
    "summaries",
  ]);
  for (const cell of grid.cells) {
    assert.deepEqual(Object.keys(cell).sort(), [
      "alternativeId",
      "results",
      "setting",
    ]);
    for (const result of cell.results) {
      assert.deepEqual(Object.keys(result.decision).sort(), [
        "outcome",
        "reason",
        "requiresHumanApproval",
      ]);
      assert.equal("granted" in result.decision, false);
      assert.equal("persisted" in result.decision, false);
    }
  }

  // Each alternative only allows its own operation; the other two stay unanswered.
  assert.deepEqual(summaryMap(grid), {
    "alt-download-only": {
      id: "alt-download-only",
      setting: "one-time",
      questions: 2,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
    "alt-load-only": {
      id: "alt-load-only",
      setting: "one-time-plus-updates",
      questions: 2,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
    "alt-unload-only": {
      id: "alt-unload-only",
      setting: "never-ask",
      questions: 2,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
  });
});
