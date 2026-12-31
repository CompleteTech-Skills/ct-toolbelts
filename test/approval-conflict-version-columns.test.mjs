import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalEvidenceConflicts } from "../packages/core/src/approval-evidence-conflict-review.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = [...APPROVAL_TRANSITION_SETTINGS];
const OPERATIONS = ["search", "download", "load", "unload"];
const CONDITIONS = [
  "missing-facts",
  "earlier-revision",
  "contradictory-records",
];

const SCOPE = "belt";
const SCOPE_ID = "belt:conflict-version-columns";
const REPO = "github.com/example/col-skills";
const PATH_ALPHA = "skills/alpha";
const PATH_BETA = "skills/beta";
const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_PREV = "9999999999abcdef0123456789abcdef01234567";

const SERVER_ALPHA = "srv-alpha";
const SERVER_BETA = "srv-beta";
const SHARED_TOOL_NAME = "lookup";
const FP_ALPHA = `sha256:${"a".repeat(64)}`;
const FP_BETA = `sha256:${"b".repeat(64)}`;
const FP_PREV = `sha256:${"9".repeat(64)}`;

const MISSING_COLUMN_REASON =
  "No independent evidence or facts were supplied for this setting.";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function makeMixedBelt() {
  const parsed = readBelt(
    JSON.stringify({
      format_version: 1,
      name: "conflict-version-columns-belt",
      version: "1.0.0",
      description:
        "Synthetic mixed belt with sibling skill paths and repeated tool names.",
      license: "MIT",
      tasks: ["compare approval columns with isolated uncertainty"],
      category: "testing-and-quality",
      items: [
        {
          kind: "skill",
          name: "alpha-skill",
          repo: REPO,
          path: PATH_ALPHA,
          commit: COMMIT_ALPHA,
        },
        {
          kind: "skill",
          name: "beta-skill",
          repo: REPO,
          path: PATH_BETA,
          commit: COMMIT_BETA,
        },
        {
          kind: "tool",
          server: SERVER_ALPHA,
          package: "npm:@example/srv-alpha@1.0.0",
          tools: [{ name: SHARED_TOOL_NAME, fingerprint: FP_ALPHA }],
        },
        {
          kind: "tool",
          server: SERVER_BETA,
          package: "npm:@example/srv-beta@1.0.0",
          tools: [{ name: SHARED_TOOL_NAME, fingerprint: FP_BETA }],
        },
      ],
    }),
    "portable",
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return deepFreeze(parsed.belt);
}

const MEMBERS = Object.freeze([
  {
    kind: "skill",
    itemId: `${REPO}/${PATH_ALPHA}`,
    name: "alpha-skill",
    version: COMMIT_ALPHA,
    repo: REPO,
    path: PATH_ALPHA,
    server: null,
  },
  {
    kind: "skill",
    itemId: `${REPO}/${PATH_BETA}`,
    name: "beta-skill",
    version: COMMIT_BETA,
    repo: REPO,
    path: PATH_BETA,
    server: null,
  },
  {
    kind: "tool",
    itemId: `${SERVER_ALPHA}/${SHARED_TOOL_NAME}`,
    name: SHARED_TOOL_NAME,
    version: FP_ALPHA,
    repo: null,
    path: null,
    server: SERVER_ALPHA,
  },
  {
    kind: "tool",
    itemId: `${SERVER_BETA}/${SHARED_TOOL_NAME}`,
    name: SHARED_TOOL_NAME,
    version: FP_BETA,
    repo: null,
    path: null,
    server: SERVER_BETA,
  },
]);

function makeEvidence(setting, operation, extras = {}) {
  return deepFreeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...extras,
  });
}

function makeBaseSkillFacts(setting, operation) {
  const isNeverAsk = setting === "never-ask";
  return [
    {
      repo: REPO,
      path: PATH_ALPHA,
      commit: COMMIT_ALPHA,
      isNewItem: false,
      scan: "passed",
      ...(isNeverAsk
        ? {}
        : {
            evidence: makeEvidence(setting, operation, {
              itemId: `${REPO}/${PATH_ALPHA}`,
              approvedVersion: COMMIT_ALPHA,
            }),
          }),
    },
    {
      repo: REPO,
      path: PATH_BETA,
      commit: COMMIT_BETA,
      isNewItem: false,
      scan: "passed",
      ...(isNeverAsk
        ? {}
        : {
            evidence: makeEvidence(setting, operation, {
              itemId: `${REPO}/${PATH_BETA}`,
              approvedVersion: COMMIT_BETA,
            }),
          }),
    },
  ];
}

function makeBaseToolFacts(setting, operation) {
  const isNeverAsk = setting === "never-ask";
  return [
    {
      server: SERVER_ALPHA,
      name: SHARED_TOOL_NAME,
      fingerprint: FP_ALPHA,
      isNewItem: false,
      scan: "passed",
      ...(isNeverAsk
        ? {}
        : {
            evidence: makeEvidence(setting, operation, {
              itemId: `${SERVER_ALPHA}/${SHARED_TOOL_NAME}`,
              approvedVersion: FP_ALPHA,
            }),
          }),
    },
    {
      server: SERVER_BETA,
      name: SHARED_TOOL_NAME,
      fingerprint: FP_BETA,
      isNewItem: false,
      scan: "passed",
      ...(isNeverAsk
        ? {}
        : {
            evidence: makeEvidence(setting, operation, {
              itemId: `${SERVER_BETA}/${SHARED_TOOL_NAME}`,
              approvedVersion: FP_BETA,
            }),
          }),
    },
  ];
}

function makeScopeEvidence(setting, operation) {
  if (setting === "never-ask") {
    return makeEvidence(setting, operation, {
      observedVersions: MEMBERS.map((member) => ({
        itemId: member.itemId,
        version: member.version,
      })),
    });
  }
  return makeEvidence(setting, operation);
}

function makeValidColumn(setting, operation) {
  return deepFreeze({
    evidence: makeScopeEvidence(setting, operation),
    skillFacts: makeBaseSkillFacts(setting, operation),
    toolFacts: makeBaseToolFacts(setting, operation),
  });
}

function makeConditionColumn({ setting, operation, targetId, condition }) {
  const baseSkillFacts = makeBaseSkillFacts(setting, operation);
  const baseToolFacts = makeBaseToolFacts(setting, operation);
  const evidence = makeScopeEvidence(setting, operation);

  let skillFacts = baseSkillFacts;
  let toolFacts = baseToolFacts;

  if (targetId === `${REPO}/${PATH_ALPHA}`) {
    const validTarget = baseSkillFacts[0];
    const sibling = baseSkillFacts[1];
    if (condition === "missing-facts") {
      skillFacts = [sibling];
    } else if (condition === "earlier-revision") {
      skillFacts = [{ ...validTarget, commit: COMMIT_PREV }, sibling];
    } else if (condition === "contradictory-records") {
      skillFacts = [
        validTarget,
        { ...validTarget, commit: COMMIT_PREV },
        sibling,
      ];
    } else {
      throw new Error(`Unknown condition: ${condition}`);
    }
  } else if (targetId === `${SERVER_ALPHA}/${SHARED_TOOL_NAME}`) {
    const validTarget = baseToolFacts[0];
    const sibling = baseToolFacts[1];
    if (condition === "missing-facts") {
      toolFacts = [sibling];
    } else if (condition === "earlier-revision") {
      toolFacts = [{ ...validTarget, fingerprint: FP_PREV }, sibling];
    } else if (condition === "contradictory-records") {
      toolFacts = [
        validTarget,
        { ...validTarget, fingerprint: FP_PREV },
        sibling,
      ];
    } else {
      throw new Error(`Unknown condition: ${condition}`);
    }
  } else {
    throw new Error(`Unknown targetId: ${targetId}`);
  }

  return deepFreeze({ evidence, skillFacts, toolFacts });
}

function assertNoEvidenceCopied(unresolved) {
  for (const entry of unresolved) {
    assert.equal(Object.hasOwn(entry, "evidence"), false);
    assert.equal(Object.hasOwn(entry, "approvedVersion"), false);
    assert.equal(Object.hasOwn(entry, "observedVersions"), false);
    assert.equal(Object.hasOwn(entry, "scopeId"), false);
  }
}

function assertGridMatchesIndependent(belt, operation, columns) {
  const grid = compareApprovalVersionTransitions({
    belt,
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns,
  });

  const reviewsBySetting = new Map();

  for (const setting of SETTINGS) {
    const hasColumn =
      Object.hasOwn(columns, setting) && columns[setting] != null;
    if (!hasColumn) {
      assert.ok(grid.missingSettings.includes(setting));
      continue;
    }

    const column = columns[setting];
    const directInput = {
      belt,
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      ...(column.evidence === undefined ? {} : { evidence: column.evidence }),
      skillFacts: column.skillFacts,
      toolFacts: column.toolFacts,
    };
    const direct = decideMixedBelt(directInput);
    const review = reviewApprovalEvidenceConflicts(directInput);

    assert.deepEqual(review.decisions, direct);
    assertNoEvidenceCopied(review.unresolved);
    reviewsBySetting.set(setting, { direct, review });

    assert.equal(grid.rows.length, direct.length);
    for (let i = 0; i < direct.length; i += 1) {
      const row = grid.rows[i];
      const cell = row.cells[setting];
      const expected = direct[i];

      assert.equal(cell.present, true);
      assert.equal(cell.setting, setting);
      assert.equal(cell.outcome, expected.outcome);
      assert.equal(cell.requiresHumanApproval, expected.requiresHumanApproval);
      assert.equal(cell.reason, expected.reason);
      assert.deepEqual(cell.decision, expected);
      assert.equal(row.outcomes[setting], expected.outcome);
      assert.equal(
        row.requiresHumanApproval[setting],
        expected.requiresHumanApproval,
      );

      if (expected.outcome === "unverified") {
        const matches = review.unresolved.filter(
          (entry) =>
            entry.kind === expected.kind &&
            entry.itemId === expected.itemId &&
            entry.repo === expected.repo &&
            entry.path === expected.path &&
            entry.server === expected.server &&
            entry.name === expected.name &&
            entry.version === expected.version,
        );
        assert.equal(
          matches.length,
          1,
          `Expected one unresolved conflict entry for ${expected.itemId} (${setting}/${operation})`,
        );
      } else {
        const matches = review.unresolved.filter(
          (entry) =>
            entry.kind === expected.kind &&
            entry.itemId === expected.itemId &&
            entry.repo === expected.repo &&
            entry.path === expected.path &&
            entry.server === expected.server,
        );
        assert.equal(matches.length, 0);
      }
    }
  }

  return { grid, reviewsBySetting };
}

test("rotated skill evidence conditions stay isolated across all settings and operations", () => {
  const belt = makeMixedBelt();
  const target = MEMBERS[0];

  for (const operation of OPERATIONS) {
    for (let rotation = 0; rotation < SETTINGS.length; rotation += 1) {
      const conditionBySetting = {};
      const columns = {};

      for (let i = 0; i < SETTINGS.length; i += 1) {
        const setting = SETTINGS[i];
        const condition = CONDITIONS[(i + rotation) % CONDITIONS.length];
        conditionBySetting[setting] = condition;
        columns[setting] = makeConditionColumn({
          setting,
          operation,
          targetId: target.itemId,
          condition,
        });
      }

      const { grid, reviewsBySetting } = assertGridMatchesIndependent(
        belt,
        operation,
        columns,
      );

      assert.deepEqual(grid.missingSettings, []);
      assert.equal(grid.summary.totalRows, 4);

      for (const setting of SETTINGS) {
        const condition = conditionBySetting[setting];
        const { review } = reviewsBySetting.get(setting);
        const targetRow = grid.rows[0];
        const siblingRow = grid.rows[1];
        const toolAlphaRow = grid.rows[2];
        const toolBetaRow = grid.rows[3];

        assert.equal(siblingRow.cells[setting].outcome, "allowed");
        assert.equal(siblingRow.cells[setting].requiresHumanApproval, false);
        assert.equal(toolAlphaRow.cells[setting].outcome, "allowed");
        assert.equal(toolAlphaRow.cells[setting].requiresHumanApproval, false);
        assert.equal(toolBetaRow.cells[setting].outcome, "allowed");
        assert.equal(toolBetaRow.cells[setting].requiresHumanApproval, false);

        if (operation === "search") {
          assert.equal(targetRow.cells[setting].outcome, "allowed");
          assert.equal(targetRow.cells[setting].requiresHumanApproval, false);
          assert.equal(review.counts.unresolved, 0);
          continue;
        }

        assert.equal(targetRow.cells[setting].outcome, "unverified");
        assert.equal(targetRow.cells[setting].requiresHumanApproval, true);
        assert.equal(review.counts.unresolved, 1);

        const entry = review.unresolved[0];
        assert.equal(entry.kind, "skill");
        assert.equal(entry.itemId, target.itemId);
        assert.equal(entry.repo, REPO);
        assert.equal(entry.path, PATH_ALPHA);
        assert.equal(entry.server, null);
        assert.equal(entry.version, COMMIT_ALPHA);
        assert.equal(entry.factSource, "skillFacts");

        if (condition === "missing-facts") {
          assert.equal(entry.cause, "missing-evidence");
          assert.equal(entry.competingFactCount, 0);
          assert.deepEqual(entry.missingFields, ["skillFact"]);
        } else if (condition === "earlier-revision") {
          assert.equal(entry.cause, "version-mismatch");
          assert.equal(entry.competingFactCount, 1);
          assert.deepEqual(entry.disagreeingFields, ["commit"]);
        } else {
          assert.equal(entry.cause, "conflicting-facts");
          assert.equal(entry.competingFactCount, 2);
          assert.equal(entry.hasContradiction, true);
          assert.deepEqual(entry.disagreeingFields, ["commit"]);
        }
      }

      assert.equal(
        grid.summary.anyHumanApprovalRequired,
        operation !== "search",
      );
      assert.equal(grid.summary.differingRows, 0);
    }
  }
});

test("rotated repeated-name tool conditions stay isolated to the exact server across all settings and operations", () => {
  const belt = makeMixedBelt();
  const target = MEMBERS[2];

  for (const operation of OPERATIONS) {
    for (let rotation = 0; rotation < SETTINGS.length; rotation += 1) {
      const conditionBySetting = {};
      const columns = {};

      for (let i = 0; i < SETTINGS.length; i += 1) {
        const setting = SETTINGS[i];
        const condition = CONDITIONS[(i + rotation) % CONDITIONS.length];
        conditionBySetting[setting] = condition;
        columns[setting] = makeConditionColumn({
          setting,
          operation,
          targetId: target.itemId,
          condition,
        });
      }

      const { grid, reviewsBySetting } = assertGridMatchesIndependent(
        belt,
        operation,
        columns,
      );

      assert.deepEqual(grid.missingSettings, []);
      assert.equal(grid.summary.totalRows, 4);

      for (const setting of SETTINGS) {
        const condition = conditionBySetting[setting];
        const { review } = reviewsBySetting.get(setting);
        const skillAlphaRow = grid.rows[0];
        const skillBetaRow = grid.rows[1];
        const targetRow = grid.rows[2];
        const otherServerRow = grid.rows[3];

        assert.equal(skillAlphaRow.cells[setting].outcome, "allowed");
        assert.equal(skillAlphaRow.cells[setting].requiresHumanApproval, false);
        assert.equal(skillBetaRow.cells[setting].outcome, "allowed");
        assert.equal(skillBetaRow.cells[setting].requiresHumanApproval, false);
        assert.equal(otherServerRow.cells[setting].outcome, "allowed");
        assert.equal(
          otherServerRow.cells[setting].requiresHumanApproval,
          false,
        );

        if (operation === "search" && condition !== "contradictory-records") {
          assert.equal(targetRow.cells[setting].outcome, "allowed");
          assert.equal(targetRow.cells[setting].requiresHumanApproval, false);
          assert.equal(review.counts.unresolved, 0);
          continue;
        }

        assert.equal(targetRow.cells[setting].outcome, "unverified");
        assert.equal(targetRow.cells[setting].requiresHumanApproval, true);
        assert.equal(review.counts.unresolved, 1);

        const entry = review.unresolved[0];
        assert.equal(entry.kind, "tool");
        assert.equal(entry.itemId, target.itemId);
        assert.equal(entry.server, SERVER_ALPHA);
        assert.equal(entry.name, SHARED_TOOL_NAME);
        assert.equal(entry.repo, null);
        assert.equal(entry.path, null);
        assert.equal(entry.version, FP_ALPHA);
        assert.equal(entry.factSource, "toolFacts");

        if (condition === "missing-facts") {
          assert.equal(entry.cause, "missing-evidence");
          assert.equal(entry.competingFactCount, 0);
          assert.deepEqual(entry.missingFields, ["toolFact"]);
        } else if (condition === "earlier-revision") {
          assert.equal(entry.cause, "version-mismatch");
          assert.equal(entry.competingFactCount, 1);
          assert.deepEqual(entry.disagreeingFields, ["fingerprint"]);
        } else {
          assert.equal(entry.cause, "conflicting-facts");
          assert.equal(entry.competingFactCount, 2);
          assert.equal(entry.hasContradiction, true);
          assert.deepEqual(entry.disagreeingFields, ["fingerprint"]);
        }
      }

      assert.equal(grid.summary.anyHumanApprovalRequired, true);
      assert.equal(grid.summary.differingRows, operation === "search" ? 1 : 0);
    }
  }
});

test("missing columns stay unverified and force human review in the summary", () => {
  const belt = makeMixedBelt();

  for (const omitted of SETTINGS) {
    const columns = {};
    for (const setting of SETTINGS) {
      if (setting !== omitted) {
        columns[setting] = makeValidColumn(setting, "load");
      }
    }

    const { grid } = assertGridMatchesIndependent(belt, "load", columns);
    assert.deepEqual(grid.missingSettings, [omitted]);
    assert.equal(grid.summary.totalRows, 4);
    assert.equal(grid.summary.differingRows, 4);
    assert.equal(grid.summary.anyHumanApprovalRequired, true);

    for (const row of grid.rows) {
      const missing = row.cells[omitted];
      assert.equal(missing.present, false);
      assert.equal(missing.outcome, "unverified");
      assert.equal(missing.requiresHumanApproval, true);
      assert.equal(missing.decision, null);
      assert.equal(missing.reason, MISSING_COLUMN_REASON);
      assert.equal(row.differsAcrossSettings, true);
    }
  }

  const undefinedValueGrid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "one-time": makeValidColumn("one-time", "load"),
      "one-time-plus-updates": undefined,
      "never-ask": makeValidColumn("never-ask", "load"),
    },
  });
  assert.deepEqual(undefinedValueGrid.missingSettings, [
    "one-time-plus-updates",
  ]);
  assert.equal(undefinedValueGrid.summary.anyHumanApprovalRequired, true);
  assert.equal(undefinedValueGrid.summary.differingRows, 4);

  const allMissing = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {},
  });
  assert.deepEqual(allMissing.missingSettings, SETTINGS);
  assert.equal(allMissing.summary.totalRows, 4);
  assert.equal(allMissing.summary.differingRows, 0);
  assert.equal(allMissing.summary.anyHumanApprovalRequired, true);
  for (const row of allMissing.rows) {
    for (const setting of SETTINGS) {
      assert.equal(row.cells[setting].present, false);
      assert.equal(row.cells[setting].outcome, "unverified");
      assert.equal(row.cells[setting].requiresHumanApproval, true);
      assert.equal(row.cells[setting].decision, null);
    }
  }
});

test("failed checks stay paused on versioned operations even with competing records and never pause other columns or siblings", () => {
  const belt = makeMixedBelt();

  for (const operation of OPERATIONS) {
    const versioned = operation === "download" || operation === "load";

    for (const pausedSetting of SETTINGS) {
      for (const targetKind of ["skill", "tool"]) {
        const columns = {};
        for (const setting of SETTINGS) {
          if (setting !== pausedSetting) {
            columns[setting] = makeValidColumn(setting, operation);
            continue;
          }
          const baseSkillFacts = makeBaseSkillFacts(setting, operation);
          const baseToolFacts = makeBaseToolFacts(setting, operation);
          const evidence = makeScopeEvidence(setting, operation);

          if (targetKind === "skill") {
            const failedTarget = { ...baseSkillFacts[0], scan: "failed" };
            const competing = {
              ...baseSkillFacts[0],
              commit: COMMIT_PREV,
              scan: "passed",
            };
            columns[setting] = deepFreeze({
              evidence,
              skillFacts: [failedTarget, competing, baseSkillFacts[1]],
              toolFacts: baseToolFacts,
            });
          } else {
            const failedTarget = { ...baseToolFacts[0], scan: "failed" };
            const competing = {
              ...baseToolFacts[0],
              fingerprint: FP_PREV,
              scan: "passed",
            };
            columns[setting] = deepFreeze({
              evidence,
              skillFacts: baseSkillFacts,
              toolFacts: [failedTarget, competing, baseToolFacts[1]],
            });
          }
        }

        const { grid, reviewsBySetting } = assertGridMatchesIndependent(
          belt,
          operation,
          columns,
        );
        const targetIndex = targetKind === "skill" ? 0 : 2;
        const targetRow = grid.rows[targetIndex];
        const pausedCell = targetRow.cells[pausedSetting];
        const pausedReview = reviewsBySetting.get(pausedSetting).review;

        if (versioned) {
          assert.equal(pausedCell.outcome, "paused");
          assert.equal(pausedCell.requiresHumanApproval, true);
          assert.equal(pausedReview.counts.unresolved, 0);
          assert.equal(grid.summary.anyHumanApprovalRequired, true);
          assert.equal(grid.summary.differingRows, 1);
        } else {
          assert.notEqual(pausedCell.outcome, "paused");
        }

        for (const otherSetting of SETTINGS) {
          if (otherSetting === pausedSetting) continue;
          assert.equal(targetRow.cells[otherSetting].outcome, "allowed");
          assert.equal(
            targetRow.cells[otherSetting].requiresHumanApproval,
            false,
          );
        }

        for (let i = 0; i < grid.rows.length; i += 1) {
          if (i === targetIndex) continue;
          assert.equal(grid.rows[i].cells[pausedSetting].outcome, "allowed");
          assert.equal(
            grid.rows[i].cells[pausedSetting].requiresHumanApproval,
            false,
          );
        }
      }
    }
  }
});

test("reordering facts preserves column decisions, conflict causes, and immutability", () => {
  const belt = makeMixedBelt();
  const forwardColumns = {};
  const reversedColumns = {};

  SETTINGS.forEach((setting, index) => {
    const condition = CONDITIONS[index];
    const col = makeConditionColumn({
      setting,
      operation: "load",
      targetId: MEMBERS[2].itemId,
      condition,
    });
    forwardColumns[setting] = col;
    reversedColumns[setting] = deepFreeze({
      evidence: col.evidence,
      skillFacts: [...col.skillFacts].reverse(),
      toolFacts: [...col.toolFacts].reverse(),
    });
  });

  const forward = assertGridMatchesIndependent(belt, "load", forwardColumns);
  const reversed = assertGridMatchesIndependent(belt, "load", reversedColumns);

  assert.equal(Object.isFrozen(forward.grid), true);
  assert.equal(Object.isFrozen(forward.grid.rows), true);
  assert.equal(Object.isFrozen(forward.grid.missingSettings), true);
  assert.equal(Object.isFrozen(forward.grid.summary), true);

  for (const setting of SETTINGS) {
    assert.deepEqual(
      forward.grid.rows.map((row) => ({
        itemId: row.itemId,
        outcome: row.cells[setting].outcome,
        requiresHumanApproval: row.cells[setting].requiresHumanApproval,
        reason: row.cells[setting].reason,
      })),
      reversed.grid.rows.map((row) => ({
        itemId: row.itemId,
        outcome: row.cells[setting].outcome,
        requiresHumanApproval: row.cells[setting].requiresHumanApproval,
        reason: row.cells[setting].reason,
      })),
    );

    const forwardUnresolved = forward.reviewsBySetting
      .get(setting)
      .review.unresolved.map((entry) => ({
        itemId: entry.itemId,
        cause: entry.cause,
        competingFactCount: entry.competingFactCount,
        disagreeingFields: entry.disagreeingFields,
        missingFields: entry.missingFields,
      }));
    const reversedUnresolved = reversed.reviewsBySetting
      .get(setting)
      .review.unresolved.map((entry) => ({
        itemId: entry.itemId,
        cause: entry.cause,
        competingFactCount: entry.competingFactCount,
        disagreeingFields: entry.disagreeingFields,
        missingFields: entry.missingFields,
      }));
    assert.deepEqual(forwardUnresolved, reversedUnresolved);
  }
});
