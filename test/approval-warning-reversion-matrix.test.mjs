import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "89abcdef0123456789abcdef0123456789abcdef";
const FP_V1 = `sha256:${"a".repeat(64)}`;
const FP_V2 = `sha256:${"b".repeat(64)}`;

const SKILL_REPO = "github.com/example-org/sample-skills";
const SKILL_PATH = "skills/site-check";
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;
const TOOL_NAME = "check_links";
const SERVER_PRIMARY = "site-tools";
const SERVER_SECONDARY = "docs-tools";
const TOOL_PRIMARY_ID = `${SERVER_PRIMARY}/${TOOL_NAME}`;
const TOOL_SECONDARY_ID = `${SERVER_SECONDARY}/${TOOL_NAME}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:reversion-matrix";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["download", "load"];

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function makeSkill(version, approved, extra = {}) {
  return {
    kind: "skill",
    repo: SKILL_REPO,
    path: SKILL_PATH,
    name: "site-check",
    id: SKILL_ID,
    version,
    approved,
    scan: "passed",
    isNew: false,
    ...extra,
  };
}

function makeTool(server, version, approved, extra = {}) {
  return {
    kind: "tool",
    server,
    name: TOOL_NAME,
    id: `${server}/${TOOL_NAME}`,
    version,
    approved,
    scan: "passed",
    isNew: false,
    ...extra,
  };
}

function buildObservedVersions(members, extraObserved = []) {
  const fromMembers = members
    .filter((m) => m.approved !== undefined)
    .map((m) => ({ itemId: m.id, version: m.approved }));
  return [...fromMembers, ...extraObserved];
}

function buildGrid({ operation, members, extraObserved = {} }) {
  const columns = {};
  for (const setting of SETTINGS) {
    const scopeObserved =
      setting === "never-ask"
        ? buildObservedVersions(members, extraObserved[setting] ?? [])
        : undefined;
    columns[setting] = {
      evidence: {
        valid: true,
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        operations: ["download", "load"],
        ...(scopeObserved !== undefined
          ? { observedVersions: scopeObserved }
          : {}),
      },
      skillFacts: members
        .filter((m) => m.kind === "skill")
        .map((m) => ({
          repo: m.repo,
          path: m.path,
          commit: m.version,
          isNewItem: m.isNew,
          scan: m.scan,
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: SCOPE,
                  scopeId: SCOPE_ID,
                  setting,
                  operations: ["download", "load"],
                  itemId: m.id,
                  ...(m.approved !== undefined
                    ? { approvedVersion: m.approved }
                    : {}),
                },
              }),
        })),
      toolFacts: members
        .filter((m) => m.kind === "tool")
        .map((m) => ({
          server: m.server,
          name: m.name,
          fingerprint: m.version,
          isNewItem: m.isNew,
          scan: m.scan,
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: SCOPE,
                  scopeId: SCOPE_ID,
                  setting,
                  operations: ["download", "load"],
                  itemId: m.id,
                  ...(m.approved !== undefined
                    ? { approvedVersion: m.approved }
                    : {}),
                },
              }),
        })),
    };
  }

  const items = members.map((m) =>
    m.kind === "skill"
      ? {
          kind: "skill",
          repo: m.repo,
          path: m.path,
          name: m.name,
          commit: m.version,
        }
      : {
          kind: "tool",
          server: m.server,
          tools: [{ name: m.name, fingerprint: m.version }],
        },
  );

  return compareApprovalVersionTransitions(
    deepFreeze({
      belt: { items },
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      columns,
    }),
  );
}

function expectedDecision({ operation, setting, member, observedVersions }) {
  const evidence =
    setting === "never-ask"
      ? {
          valid: true,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          operations: ["download", "load"],
          observedVersions,
        }
      : {
          valid: true,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          operations: ["download", "load"],
          itemId: member.id,
          ...(member.approved !== undefined
            ? { approvedVersion: member.approved }
            : {}),
        };

  return decideApproval({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    itemId: member.id,
    currentVersion: member.version,
    isNewItem: member.isNew,
    scan: member.scan,
    evidence,
  });
}

function expectedWarningKind(beforeOutcome, afterOutcome) {
  const beforeWarn = beforeOutcome === "soft-warning";
  const afterWarn = afterOutcome === "soft-warning";
  if (!beforeWarn && afterWarn) return "new-warning";
  if (beforeWarn && afterWarn) return "still-warning";
  if (beforeWarn && afterOutcome === "approval-required") {
    return "replaced-by-question";
  }
  if (beforeWarn && afterOutcome === "paused") return "replaced-by-pause";
  if (beforeWarn && afterOutcome === "allowed") return "warning-ended";
  if (beforeWarn) return "other-outcome";
  if (afterOutcome === "unverified") return "other-outcome";
  return "no-warning";
}

function compareGrids(before, after) {
  return compareApprovalRevisionWarningChanges(
    compareApprovalRevisionQuestions({ before, after }),
  );
}

function flattenSettingChanges(settingResult) {
  return [
    ...settingResult.newWarning,
    ...settingResult.stillWarning,
    ...settingResult.warningEnded,
    ...settingResult.replacedByQuestion,
    ...settingResult.replacedByPause,
    ...settingResult.otherOutcome,
    ...settingResult.noWarning,
    ...settingResult.unavailable,
  ];
}

function assertMatchesDecideApproval({
  comparison,
  operation,
  beforeMembers,
  afterMembers,
  beforeExtraObserved = {},
  afterExtraObserved = {},
}) {
  assert.equal(comparison.operation, operation);
  assert.equal(comparison.scope, SCOPE);
  assert.equal(comparison.scopeId, SCOPE_ID);
  assert.equal(Object.isFrozen(comparison), true);

  const beforeById = new Map(beforeMembers.map((m) => [m.id, m]));
  const afterById = new Map(afterMembers.map((m) => [m.id, m]));

  for (const setting of SETTINGS) {
    const settingResult = comparison.bySetting[setting];
    const rows = flattenSettingChanges(settingResult);
    assert.equal(rows.length, beforeMembers.length);

    const beforeObserved = buildObservedVersions(
      beforeMembers,
      beforeExtraObserved[setting] ?? [],
    );
    const afterObserved = buildObservedVersions(
      afterMembers,
      afterExtraObserved[setting] ?? [],
    );

    const byId = new Map(rows.map((r) => [r.itemId, r]));
    assert.equal(byId.size, beforeMembers.length);

    for (const [itemId, afterMember] of afterById.entries()) {
      const beforeMember = beforeById.get(itemId);
      assert.ok(beforeMember, `Missing before member for ${itemId}`);
      const row = byId.get(itemId);
      assert.ok(row, `Missing comparison row for ${itemId}`);

      const beforeDecision = expectedDecision({
        operation,
        setting,
        member: beforeMember,
        observedVersions: beforeObserved,
      });
      const afterDecision = expectedDecision({
        operation,
        setting,
        member: afterMember,
        observedVersions: afterObserved,
      });

      assert.equal(row.operation, operation);
      assert.equal(row.scope, SCOPE);
      assert.equal(row.scopeId, SCOPE_ID);
      assert.equal(row.setting, setting);
      assert.equal(row.beforeVersion, beforeMember.version);
      assert.equal(row.afterVersion, afterMember.version);
      assert.equal(row.beforeOutcome, beforeDecision.outcome);
      assert.equal(row.afterOutcome, afterDecision.outcome);
      assert.equal(row.beforeReason, beforeDecision.reason);
      assert.equal(row.afterReason, afterDecision.reason);
      assert.equal(
        row.kind,
        expectedWarningKind(beforeDecision.outcome, afterDecision.outcome),
      );
      if (afterMember.kind === "tool") {
        assert.equal(row.server, afterMember.server);
        assert.equal(row.name, TOOL_NAME);
      } else {
        assert.equal(row.repo, SKILL_REPO);
        assert.equal(row.path, SKILL_PATH);
      }
    }
  }
}

test("three-revision reversion with evidence advanced between rev1 and rev2 preserves warning on reverted tool", () => {
  for (const operation of OPERATIONS) {
    // Reordered rows across every revision to prove identity matching ignores position.
    const rev0 = [
      makeSkill(COMMIT_V1, COMMIT_V1),
      makeTool(SERVER_PRIMARY, FP_V1, FP_V1),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
    ];
    const rev1 = [
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeSkill(COMMIT_V2, COMMIT_V1),
      makeTool(SERVER_PRIMARY, FP_V2, FP_V1),
    ];
    // Both definitions revert to rev0 values, but evidence advances for site-tools/check_links only.
    const rev2 = [
      makeTool(SERVER_PRIMARY, FP_V1, FP_V2),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeSkill(COMMIT_V1, COMMIT_V1),
    ];

    const g0 = buildGrid({ operation, members: rev0 });
    const g1 = buildGrid({ operation, members: rev1 });
    const g2 = buildGrid({ operation, members: rev2 });

    const step01 = compareGrids(g0, g1);
    const step12 = compareGrids(g1, g2);
    const direct02 = compareGrids(g0, g2);

    assertMatchesDecideApproval({
      comparison: step01,
      operation,
      beforeMembers: rev0,
      afterMembers: rev1,
    });
    assertMatchesDecideApproval({
      comparison: step12,
      operation,
      beforeMembers: rev1,
      afterMembers: rev2,
    });
    assertMatchesDecideApproval({
      comparison: direct02,
      operation,
      beforeMembers: rev0,
      afterMembers: rev2,
    });

    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const s01 = step01.bySetting[setting];
      assert.deepEqual(
        s01.newWarning.map((r) => r.itemId).sort(),
        [SKILL_ID, TOOL_PRIMARY_ID].sort(),
      );
      assert.deepEqual(
        s01.noWarning.map((r) => r.itemId),
        [TOOL_SECONDARY_ID],
      );

      const s12 = step12.bySetting[setting];
      assert.deepEqual(
        s12.warningEnded.map((r) => r.itemId),
        [SKILL_ID],
      );
      assert.deepEqual(
        s12.stillWarning.map((r) => r.itemId),
        [TOOL_PRIMARY_ID],
      );
      assert.equal(s12.stillWarning[0].beforeVersion, FP_V2);
      assert.equal(s12.stillWarning[0].afterVersion, FP_V1);
      assert.deepEqual(
        s12.noWarning.map((r) => r.itemId),
        [TOOL_SECONDARY_ID],
      );

      // Final revision matches rev0 version text for every member, yet cannot
      // inherit rev0's clean state because site-tools evidence changed in between.
      const s02 = direct02.bySetting[setting];
      assert.deepEqual(
        s02.newWarning.map((r) => r.itemId),
        [TOOL_PRIMARY_ID],
      );
      assert.equal(s02.newWarning[0].beforeVersion, FP_V1);
      assert.equal(s02.newWarning[0].afterVersion, FP_V1);
      assert.equal(s02.newWarning[0].beforeOutcome, "allowed");
      assert.equal(s02.newWarning[0].afterOutcome, "soft-warning");
      assert.deepEqual(
        s02.noWarning.map((r) => r.itemId).sort(),
        [SKILL_ID, TOOL_SECONDARY_ID].sort(),
      );
    }

    // Under one-time, version mismatches require approval instead of soft warnings.
    const ot01 = step01.bySetting["one-time"];
    const ot12 = step12.bySetting["one-time"];
    const ot02 = direct02.bySetting["one-time"];
    assert.equal(ot01.counts["new-warning"], 0);
    assert.equal(ot12.counts["still-warning"], 0);
    assert.equal(ot02.counts["new-warning"], 0);
    const otPrimary02 = ot02.noWarning.find(
      (r) => r.itemId === TOOL_PRIMARY_ID,
    );
    assert.ok(otPrimary02);
    assert.equal(otPrimary02.beforeOutcome, "allowed");
    assert.equal(otPrimary02.afterOutcome, "approval-required");
  }
});

test("reversion after mid-sequence evidence advance triggers new warning on reverted tool", () => {
  for (const operation of OPERATIONS) {
    const rev0 = [
      makeSkill(COMMIT_V1, COMMIT_V1),
      makeTool(SERVER_PRIMARY, FP_V1, FP_V1),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
    ];
    // Evidence advances for site-tools/check_links already at rev1 while skill lags behind.
    const rev1 = [
      makeTool(SERVER_PRIMARY, FP_V2, FP_V2),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeSkill(COMMIT_V2, COMMIT_V1),
    ];
    // Both definitions revert to rev0 versions; site-tools/check_links keeps advanced evidence FP_V2.
    const rev2 = [
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeSkill(COMMIT_V1, COMMIT_V1),
      makeTool(SERVER_PRIMARY, FP_V1, FP_V2),
    ];

    const g0 = buildGrid({ operation, members: rev0 });
    const g1 = buildGrid({ operation, members: rev1 });
    const g2 = buildGrid({ operation, members: rev2 });

    const step01 = compareGrids(g0, g1);
    const step12 = compareGrids(g1, g2);

    assertMatchesDecideApproval({
      comparison: step01,
      operation,
      beforeMembers: rev0,
      afterMembers: rev1,
    });
    assertMatchesDecideApproval({
      comparison: step12,
      operation,
      beforeMembers: rev1,
      afterMembers: rev2,
    });

    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const s01 = step01.bySetting[setting];
      assert.deepEqual(
        s01.newWarning.map((r) => r.itemId),
        [SKILL_ID],
      );
      assert.deepEqual(
        s01.noWarning.map((r) => r.itemId).sort(),
        [TOOL_PRIMARY_ID, TOOL_SECONDARY_ID].sort(),
      );

      const s12 = step12.bySetting[setting];
      assert.deepEqual(
        s12.warningEnded.map((r) => r.itemId),
        [SKILL_ID],
      );
      assert.deepEqual(
        s12.newWarning.map((r) => r.itemId),
        [TOOL_PRIMARY_ID],
      );
      assert.equal(s12.newWarning[0].beforeVersion, FP_V2);
      assert.equal(s12.newWarning[0].afterVersion, FP_V1);
      assert.deepEqual(
        s12.noWarning.map((r) => r.itemId),
        [TOOL_SECONDARY_ID],
      );
    }
  }
});

test("paused rows override prior soft warnings and match decideApproval across all settings", () => {
  for (const operation of OPERATIONS) {
    const rev1 = [
      makeSkill(COMMIT_V2, COMMIT_V1),
      makeTool(SERVER_PRIMARY, FP_V2, FP_V1),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
    ];
    const rev2 = [
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeSkill(COMMIT_V1, COMMIT_V1, { scan: "failed" }),
      makeTool(SERVER_PRIMARY, FP_V1, FP_V2, { scan: "failed" }),
    ];

    const step12 = compareGrids(
      buildGrid({ operation, members: rev1 }),
      buildGrid({ operation, members: rev2 }),
    );

    assertMatchesDecideApproval({
      comparison: step12,
      operation,
      beforeMembers: rev1,
      afterMembers: rev2,
    });

    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const s12 = step12.bySetting[setting];
      assert.deepEqual(
        s12.replacedByPause.map((r) => r.itemId).sort(),
        [SKILL_ID, TOOL_PRIMARY_ID].sort(),
      );
      for (const paused of s12.replacedByPause) {
        assert.equal(paused.afterOutcome, "paused");
      }
      assert.deepEqual(
        s12.noWarning.map((r) => r.itemId),
        [TOOL_SECONDARY_ID],
      );
    }

    const ot12 = step12.bySetting["one-time"];
    assert.equal(ot12.counts["replaced-by-pause"], 0);
    const pausedPrimary = ot12.noWarning.find(
      (r) => r.itemId === TOOL_PRIMARY_ID,
    );
    assert.ok(pausedPrimary);
    assert.equal(pausedPrimary.beforeOutcome, "approval-required");
    assert.equal(pausedPrimary.afterOutcome, "paused");
  }
});

test("duplicate tool rows remain unresolved and ambiguous observedVersions require review", () => {
  for (const operation of OPERATIONS) {
    // 1. Duplicate tool identity on the same server stays unresolved, never merged.
    const revClean = [
      makeSkill(COMMIT_V1, COMMIT_V1),
      makeTool(SERVER_PRIMARY, FP_V1, FP_V1),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
    ];
    const revDuplicate = [
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeTool(SERVER_PRIMARY, FP_V1, FP_V1),
      makeTool(SERVER_PRIMARY, FP_V2, FP_V1),
      makeSkill(COMMIT_V1, COMMIT_V1),
    ];

    const duplicateComparison = compareGrids(
      buildGrid({ operation, members: revClean }),
      buildGrid({ operation, members: revDuplicate }),
    );
    assert.equal(duplicateComparison.unresolved.length, 1);
    assert.equal(
      duplicateComparison.unresolved[0].reason,
      "ambiguous-identity",
    );
    assert.equal(duplicateComparison.unresolved[0].itemId, TOOL_PRIMARY_ID);
    assert.equal(duplicateComparison.unresolved[0].beforeCount, 1);
    assert.equal(duplicateComparison.unresolved[0].afterCount, 2);

    // Non-ambiguous members remain properly classified against decideApproval.
    for (const setting of SETTINGS) {
      const resolvedIds = flattenSettingChanges(
        duplicateComparison.bySetting[setting],
      )
        .map((r) => r.itemId)
        .sort();
      assert.deepEqual(resolvedIds, [SKILL_ID, TOOL_SECONDARY_ID].sort());
    }

    // 2. Ambiguous observedVersions under never-ask yields unverified + requiresHumanApproval.
    const revAmbiguous = [
      makeTool(SERVER_PRIMARY, FP_V1, FP_V2),
      makeTool(SERVER_SECONDARY, FP_V1, FP_V1),
      makeSkill(COMMIT_V1, COMMIT_V1),
    ];
    const extraObserved = {
      "never-ask": [{ itemId: TOOL_PRIMARY_ID, version: FP_V1 }],
    };

    const ambiguousObservedComparison = compareGrids(
      buildGrid({ operation, members: revClean }),
      buildGrid({ operation, members: revAmbiguous, extraObserved }),
    );

    assertMatchesDecideApproval({
      comparison: ambiguousObservedComparison,
      operation,
      beforeMembers: revClean,
      afterMembers: revAmbiguous,
      afterExtraObserved: extraObserved,
    });

    const neverAsk = ambiguousObservedComparison.bySetting["never-ask"];
    assert.deepEqual(
      neverAsk.otherOutcome.map((r) => r.itemId),
      [TOOL_PRIMARY_ID],
    );
    assert.equal(neverAsk.otherOutcome[0].afterOutcome, "unverified");

    const independentAmbiguous = expectedDecision({
      operation,
      setting: "never-ask",
      member: revAmbiguous[0],
      observedVersions: buildObservedVersions(
        revAmbiguous,
        extraObserved["never-ask"],
      ),
    });
    assert.equal(independentAmbiguous.outcome, "unverified");
    assert.equal(independentAmbiguous.requiresHumanApproval, true);
  }
});
