import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const v1 = "0123456789abcdef0123456789abcdef01234567";
const v2 = "1123456789abcdef0123456789abcdef01234567";
const fp1 = `sha256:${"a".repeat(64)}`;
const fp2 = `sha256:${"b".repeat(64)}`;
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const scopeId = "belt:warning-demo";

function grid({ operation = "load", members, omit = [] }) {
  const columns = {};
  for (const setting of settings) {
    if (omit.includes(setting)) continue;
    columns[setting] = {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId,
        setting,
        operations: ["download", "load"],
        ...(setting === "never-ask"
          ? {
              observedVersions: members
                .filter((m) => m.approved !== undefined)
                .map((m) => ({ itemId: m.id, version: m.approved })),
            }
          : {}),
      },
      skillFacts: members
        .filter((m) => m.kind === "skill")
        .map((m) => ({
          repo: m.repo,
          path: m.path,
          commit: m.version,
          isNewItem: m.isNew ?? false,
          scan: m.scan ?? "passed",
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: "belt",
                  scopeId,
                  setting,
                  operations: ["download", "load"],
                  itemId: m.id,
                  ...(m.approved ? { approvedVersion: m.approved } : {}),
                },
              }),
        })),
      toolFacts: members
        .filter((m) => m.kind === "tool")
        .map((m) => ({
          server: m.server,
          name: m.name,
          fingerprint: m.version,
          isNewItem: m.isNew ?? false,
          scan: m.scan ?? "passed",
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: "belt",
                  scopeId,
                  setting,
                  operations: ["download", "load"],
                  itemId: m.id,
                  ...(m.approved ? { approvedVersion: m.approved } : {}),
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
  return compareApprovalVersionTransitions({
    belt: { items },
    operation,
    scope: "belt",
    scopeId,
    columns,
  });
}

const skill = (path, version, approved, extra = {}) => ({
  kind: "skill",
  repo: "github.com/acme/skills",
  path,
  name: path,
  id: `github.com/acme/skills/${path}`,
  version,
  approved,
  ...extra,
});
const tool = (name, version, approved, extra = {}) => ({
  kind: "tool",
  server: "srv-core",
  name,
  id: `srv-core/${name}`,
  version,
  approved,
  ...extra,
});
const compare = (before, after) =>
  compareApprovalRevisionWarningChanges(
    compareApprovalRevisionQuestions({ before, after }),
  );

test("reports warning starts, continues, replacements, membership and full identities", () => {
  const before = grid({
    members: [
      skill("changed", v1, v1),
      skill("continued", v2, v1),
      tool("named_tool", fp1, fp1),
      tool("ambiguous_scan", fp2, fp1, { scan: "ambiguous" }),
      skill("question", v1, v2),
      skill("paused", v2, v1),
    ],
  });
  const after = grid({
    members: [
      skill("changed", v2, v1),
      skill("continued", v2, v1),
      tool("named_tool", fp2, fp1),
      tool("ambiguous_scan", fp2, fp1, { scan: "ambiguous" }),
      skill("question", v2, v1, { scan: "disabled" }),
      skill("new-member", v2, v1, { isNew: true }),
      skill("paused", v2, v1, { scan: "failed" }),
    ],
  });
  const result = compare(before, after);
  const updates = result.bySetting["one-time-plus-updates"];
  assert.equal(result.operation, "load");
  assert.equal(updates.newWarning.length, 2);
  assert.equal(
    updates.newWarning.some((x) => x.itemId.endsWith("changed")),
    true,
  );
  assert.equal(
    updates.newWarning.some((x) => x.itemId === "srv-core/named_tool"),
    true,
  );
  assert.equal(
    updates.stillWarning.some((x) => x.itemId.endsWith("continued")),
    true,
  );
  assert.equal(
    updates.otherOutcome.some((x) => x.itemId === "srv-core/ambiguous_scan"),
    true,
  );
  assert.equal(updates.replacedByQuestion.length, 1);
  assert.equal(
    updates.replacedByQuestion.some((x) => x.itemId.endsWith("question")),
    true,
  );
  assert.equal(updates.replacedByPause.length, 1);
  assert.equal(updates.replacedByPause[0].itemId.endsWith("paused"), true);
  assert.equal(updates.replacedByPause[0].afterOutcome, "paused");
  assert.equal(updates.membersAdded.length, 1);
  assert.equal(updates.membersAdded[0].beforeOutcome, null);
  assert.equal(updates.membersRemoved.length, 0);
  assert.equal(updates.newWarning[0].operation, "load");
  assert.equal(updates.newWarning[0].scopeId, scopeId);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(updates.newWarning), true);
});

test("reversed revisions report ceased and newly added warning with old and new versions", () => {
  const oldGrid = grid({ members: [skill("rev", v1, v1)] });
  const newGrid = grid({ members: [skill("rev", v2, v1)] });
  const forward = compare(oldGrid, newGrid).bySetting["one-time-plus-updates"];
  const reverse = compare(newGrid, oldGrid).bySetting["one-time-plus-updates"];
  assert.equal(forward.newWarning.length, 1);
  assert.equal(forward.newWarning[0].beforeVersion, v1);
  assert.equal(forward.newWarning[0].afterVersion, v2);
  assert.equal(reverse.warningEnded.length, 1);
  assert.equal(reverse.warningEnded[0].beforeVersion, v2);
  assert.equal(reverse.warningEnded[0].afterVersion, v1);
});

test("classifies added warnings as new and removed warnings as other outcomes", () => {
  const baseline = grid({ members: [skill("keep", v1, v1)] });
  const withAddedWarning = grid({
    members: [skill("keep", v1, v1), skill("fresh2", v2, v1)],
  });
  const added = compare(baseline, withAddedWarning).bySetting[
    "one-time-plus-updates"
  ];
  const addedWarning = added.newWarning.find((item) => item.name === "fresh2");
  assert.ok(addedWarning);
  assert.equal(addedWarning.membershipChange, "added");
  assert.equal(addedWarning.beforeOutcome, null);
  assert.equal(addedWarning.afterOutcome, "soft-warning");
  assert.equal(added.counts.unavailable, 0);

  const withRemovedWarning = grid({ members: [skill("gone", v2, v1)] });
  const removed = compare(withRemovedWarning, grid({ members: [] })).bySetting[
    "one-time-plus-updates"
  ];
  const removedWarning = removed.otherOutcome.find(
    (item) => item.name === "gone",
  );
  assert.ok(removedWarning);
  assert.equal(removedWarning.membershipChange, "removed");
  assert.equal(removedWarning.beforeOutcome, "soft-warning");
  assert.equal(removedWarning.afterOutcome, null);
  assert.equal(removed.membersRemoved.length, 1);
  assert.equal(removed.counts.unavailable, 0);
});

test("keeps unavailable columns and ambiguous identities separate from outcomes", () => {
  const before = grid({
    members: [skill("same", v1, v1)],
    omit: ["one-time-plus-updates"],
  });
  const after = grid({ members: [skill("same", v2, v1)] });
  const result = compare(before, after);
  assert.equal(result.bySetting["one-time-plus-updates"].unavailable.length, 1);

  const ambiguous = compare(
    grid({ members: [skill("same", v1, v1), skill("same", v2, v1)] }),
    grid({ members: [skill("same", v2, v1)] }),
  );
  assert.equal(ambiguous.unresolved.length, 1);
  assert.equal(ambiguous.unresolved.length, 1);
});

test("download and load warning outcomes are compared independently", () => {
  const before = grid({
    operation: "download",
    members: [skill("stage", v1, v1)],
  });
  const after = grid({
    operation: "download",
    members: [skill("stage", v2, v1)],
  });
  const loadBefore = grid({
    operation: "load",
    members: [skill("stage", v2, v1)],
  });
  const loadAfter = grid({
    operation: "load",
    members: [skill("stage", v2, v1, { scan: "failed" })],
  });
  const download = compare(before, after);
  const load = compare(loadBefore, loadAfter);
  assert.equal(download.operation, "download");
  assert.equal(
    download.bySetting["one-time-plus-updates"].newWarning.length,
    1,
  );
  assert.equal(load.operation, "load");
  assert.equal(
    load.bySetting["one-time-plus-updates"].replacedByPause.length,
    1,
  );
});
