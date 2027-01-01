import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:revision-consistency";
const OPERATIONS = ["download", "load"];
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OLD = "0123456789abcdef0123456789abcdef01234567";
const NEW = "1123456789abcdef0123456789abcdef01234567";
const FP_OLD = `sha256:${"a".repeat(64)}`;
const FP_NEW = `sha256:${"b".repeat(64)}`;

// Every comparison below is derived from this explicit revision/outcome table.
const members = [
  {
    id: "skill:stable",
    kind: "skill",
    itemId: "github.com/example/skills/stable",
    name: "stable",
    repo: "github.com/example/skills",
    path: "stable",
    version: OLD,
    priorVersion: OLD,
    isNewItem: false,
    expected: {
      "one-time": ["allowed", "allowed"],
      "one-time-plus-updates": ["allowed", "allowed"],
      "never-ask": ["allowed", "allowed"],
    },
  },
  {
    id: "skill:changed",
    kind: "skill",
    itemId: "github.com/example/skills/changed",
    name: "changed",
    repo: "github.com/example/skills",
    path: "changed",
    version: NEW,
    priorVersion: OLD,
    isNewItem: false,
    expected: {
      "one-time": ["approval-required", "approval-required"],
      "one-time-plus-updates": ["soft-warning", "soft-warning"],
      "never-ask": ["soft-warning", "soft-warning"],
    },
  },
  {
    id: "tool:server:steady",
    kind: "tool",
    itemId: "server/steady",
    name: "steady",
    server: "server",
    version: FP_OLD,
    priorVersion: FP_OLD,
    isNewItem: false,
    expected: {
      "one-time": ["allowed", "allowed"],
      "one-time-plus-updates": ["allowed", "allowed"],
      "never-ask": ["allowed", "allowed"],
    },
  },
  {
    id: "tool:server:changed",
    kind: "tool",
    itemId: "server/changed",
    name: "changed",
    server: "server",
    version: FP_NEW,
    priorVersion: FP_OLD,
    isNewItem: false,
    expected: {
      "one-time": ["approval-required", "approval-required"],
      "one-time-plus-updates": ["soft-warning", "soft-warning"],
      "never-ask": ["soft-warning", "soft-warning"],
    },
  },
  {
    id: "skill:new",
    kind: "skill",
    itemId: "github.com/example/skills/new",
    name: "new",
    repo: "github.com/example/skills",
    path: "new",
    version: NEW,
    priorVersion: undefined,
    isNewItem: true,
    expected: {
      "one-time": ["approval-required", "approval-required"],
      "one-time-plus-updates": ["approval-required", "approval-required"],
      "never-ask": ["allowed", "allowed"],
    },
  },
];

function evidence(setting, operation, member) {
  const common = {
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
  };
  if (setting === "never-ask") {
    return {
      ...common,
      observedVersions: members
        .filter((candidate) => !candidate.isNewItem)
        .map((candidate) => ({
          itemId: candidate.itemId,
          version: candidate.priorVersion,
        })),
    };
  }
  if (member.priorVersion === undefined) return undefined;
  return {
    ...common,
    itemId: member.itemId,
    approvedVersion: member.priorVersion,
  };
}

function revisionBelt() {
  return {
    items: members.map((member) =>
      member.kind === "skill"
        ? {
            kind: "skill",
            name: member.name,
            repo: member.repo,
            path: member.path,
            commit: member.version,
          }
        : {
            kind: "tool",
            server: member.server,
            tools: [{ name: member.name, fingerprint: member.version }],
          },
    ),
  };
}

function impactInput({ omitEvidenceFor } = {}) {
  const operations = members.flatMap((member) =>
    OPERATIONS.map((operation) => ({
      id: `${operation}:${member.id}`,
      revisionId: "revision-2",
      operation,
      itemId: member.itemId,
      currentVersion: member.version,
      isNewItem: member.isNewItem,
      scan: "passed",
    })),
  );
  return {
    scope: SCOPE,
    scopeId: SCOPE_ID,
    operations,
    alternatives: SETTINGS.map((setting) => ({
      id: setting,
      setting,
      evidence: operations.flatMap((operation) => {
        const member = members.find((candidate) =>
          operation.id.endsWith(candidate.id),
        );
        if (
          !member ||
          operation.id === omitEvidenceFor ||
          evidence(setting, operation.operation, member) === undefined
        ) {
          return [];
        }
        return [
          {
            operationId: operation.id,
            evidence: evidence(setting, operation.operation, member),
          },
        ];
      }),
    })),
  };
}

function transitionGrid(operation, { omitEvidenceFor } = {}) {
  const columns = Object.fromEntries(
    SETTINGS.map((setting) => [
      setting,
      {
        skillFacts: members
          .filter((member) => member.kind === "skill")
          .map((member) => ({
            repo: member.repo,
            path: member.path,
            commit: member.version,
            isNewItem: member.isNewItem,
            scan: "passed",
            ...(omitEvidenceFor === `${operation}:${member.id}`
              ? {}
              : evidence(setting, operation, member) === undefined
                ? {}
                : { evidence: evidence(setting, operation, member) }),
          })),
        toolFacts: members
          .filter((member) => member.kind === "tool")
          .map((member) => ({
            server: member.server,
            name: member.name,
            fingerprint: member.version,
            isNewItem: member.isNewItem,
            scan: "passed",
            ...(omitEvidenceFor === `${operation}:${member.id}`
              ? {}
              : evidence(setting, operation, member) === undefined
                ? {}
                : { evidence: evidence(setting, operation, member) }),
          })),
      },
    ]),
  );
  return compareApprovalVersionTransitions({
    belt: revisionBelt(),
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns,
  });
}

test("both pure approval grids agree for every setting, operation, and member", () => {
  assert.deepEqual(APPROVAL_TRANSITION_SETTINGS, SETTINGS);
  const impact = compareApprovalSettingImpact(impactInput());

  for (const operation of OPERATIONS) {
    const transition = transitionGrid(operation);
    assert.deepEqual(
      transition.rows.map((row) => row.itemId),
      members.map((m) => m.itemId),
    );
    for (const setting of SETTINGS) {
      const impactColumn = impact.cells.find(
        (cell) => cell.setting === setting,
      );
      assert.ok(impactColumn);
      for (const [memberIndex, member] of members.entries()) {
        const operationId = `${operation}:${member.id}`;
        const impactCell = impactColumn.results.find(
          (result) => result.operationId === operationId,
        );
        const transitionRow = transition.rows.find(
          (row) => row.itemId === member.itemId,
        );
        assert.ok(
          impactCell,
          `${setting} ${operation} ${member.id} impact cell`,
        );
        assert.ok(
          transitionRow,
          `${setting} ${operation} ${member.id} transition row`,
        );
        const expected =
          member.expected[setting][OPERATIONS.indexOf(operation)];
        assert.equal(
          impactCell.decision.outcome,
          expected,
          `impact: ${setting} ${operation} ${member.id}`,
        );
        assert.equal(
          transitionRow.cells[setting].outcome,
          expected,
          `transition: ${setting} ${operation} ${member.id}`,
        );
        assert.equal(
          transitionRow.cells[setting].requiresHumanApproval,
          expected === "approval-required" ||
            expected === "paused" ||
            expected === "unverified",
        );
      }
    }
  }
});

test("missing evidence requires review and updates do not cover a new member", () => {
  const missingId = "load:skill:changed";
  const impact = compareApprovalSettingImpact(
    impactInput({ omitEvidenceFor: missingId }),
  );
  const updatesImpact = impact.cells.find(
    (cell) => cell.setting === "one-time-plus-updates",
  );
  const missingImpactCell = updatesImpact.results.find(
    (result) => result.operationId === missingId,
  );
  assert.equal(missingImpactCell.decision.outcome, "approval-required");
  assert.equal(missingImpactCell.decision.requiresHumanApproval, true);

  const missingTransition = transitionGrid("load", {
    omitEvidenceFor: missingId,
  });
  const changedRow = missingTransition.rows.find(
    (row) => row.itemId === "github.com/example/skills/changed",
  );
  assert.equal(
    changedRow.cells["one-time-plus-updates"].outcome,
    "approval-required",
  );
  assert.equal(
    changedRow.cells["one-time-plus-updates"].requiresHumanApproval,
    true,
  );

  const newMemberRow = missingTransition.rows.find(
    (row) => row.itemId === "github.com/example/skills/new",
  );
  assert.equal(
    newMemberRow.cells["one-time-plus-updates"].outcome,
    "approval-required",
  );
  assert.equal(
    newMemberRow.cells["one-time-plus-updates"].requiresHumanApproval,
    true,
  );
});
