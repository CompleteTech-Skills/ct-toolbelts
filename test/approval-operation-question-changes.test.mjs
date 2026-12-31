import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalOperationQuestionChanges } from "../packages/core/src/approval-operation-question-changes.ts";

const scope = "belt";
const scopeId = "belt:demo";
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const operations = ["search", "download", "load", "unload"];
const v1 = "0123456789abcdef0123456789abcdef01234567";
const v2 = "1123456789abcdef0123456789abcdef01234567";
const fp1 = `sha256:${"a".repeat(64)}`;

function evidence(setting, itemId, version, extra = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    itemId,
    approvedVersion: version,
    ...extra,
  };
}

function grid(operation, items, factsFor, omitted = []) {
  const columns = {};
  for (const setting of settings) {
    if (omitted.includes(setting)) continue;
    columns[setting] = factsFor(setting);
  }
  return compareApprovalVersionTransitions({
    belt: { items },
    operation,
    scope,
    scopeId,
    columns,
  });
}

function skill(repo, path, name, commit) {
  return { kind: "skill", repo, path, name, commit };
}

function skillColumn(setting, members, overrides = {}) {
  return {
    skillFacts: members.map(
      ({ repo, path, commit, approved = v1, ...rest }) => ({
        repo,
        path,
        commit,
        scan: "passed",
        isNewItem: false,
        evidence: evidence(setting, `${repo}/${path}`, approved),
        ...rest,
      }),
    ),
    toolFacts: [],
    ...overrides,
  };
}

test("same total question count retains which operation gained and cleared a question", () => {
  const item = skill("github.com/acme/skills", "writer", "writer", v1);
  const member = { repo: item.repo, path: item.path, commit: v1 };
  const download = grid("download", [item], (setting) =>
    skillColumn(setting, [member]),
  );
  const downloadAfter = grid("download", [item], (setting) =>
    skillColumn(setting, [member], {
      skillFacts: [
        {
          ...skillColumn(setting, [member]).skillFacts[0],
          evidence: undefined,
        },
      ],
    }),
  );
  const load = grid("load", [item], (setting) =>
    skillColumn(setting, [member], {
      skillFacts: [
        {
          ...skillColumn(setting, [member]).skillFacts[0],
          evidence: undefined,
        },
      ],
    }),
  );
  const loadAfter = grid("load", [item], (setting) =>
    skillColumn(setting, [member]),
  );

  const result = compareApprovalOperationQuestionChanges({
    comparisons: {
      download: { before: download, after: downloadAfter },
      load: { before: load, after: loadAfter },
    },
  });
  const d = result.operations.find((entry) => entry.operation === "download")
    .members[0];
  const l = result.operations.find((entry) => entry.operation === "load")
    .members[0];
  assert.equal(d.bySetting["one-time"].movement, "arose");
  assert.equal(l.bySetting["one-time"].movement, "cleared");
  assert.equal(result.operations.length, 2);
  assert.equal(result.scope, scope);
});

test("identically named tools on separate servers remain separate members", () => {
  const items = [
    {
      kind: "tool",
      server: "server-a",
      tools: [{ name: "read", fingerprint: fp1 }],
    },
    {
      kind: "tool",
      server: "server-b",
      tools: [{ name: "read", fingerprint: fp1 }],
    },
  ];
  const make = (approvedServer) =>
    grid("load", items, (setting) => ({
      skillFacts: [],
      toolFacts: items.map(({ server }) => ({
        server,
        name: "read",
        fingerprint: fp1,
        scan: "passed",
        isNewItem: false,
        evidence: evidence(setting, `${server}/read`, fp1, {
          itemId: `${server}/read`,
          approvedVersion: server === approvedServer ? fp1 : "old",
        }),
      })),
    }));
  const before = make("server-a");
  const after = make("server-b");
  const result = compareApprovalOperationQuestionChanges({
    comparisons: { load: { before, after } },
  });
  const rows = result.operations[0].members;
  assert.deepEqual(
    rows.map((row) => row.server),
    ["server-a", "server-b"],
  );
  assert.deepEqual(
    rows.map((row) => row.bySetting["one-time"].movement),
    ["arose", "cleared"],
  );
});

test("updated skill and newly added member preserve separate causes and setting boundaries", () => {
  const repo = "github.com/acme/skills";
  const oldSkill = skill(repo, "updated", "updated", v1);
  const updatedSkill = skill(repo, "updated", "updated", v2);
  const addedSkill = skill(repo, "new", "new", v1);
  const before = grid("load", [oldSkill], (setting) =>
    skillColumn(setting, [{ repo, path: "updated", commit: v1, approved: v1 }]),
  );
  const after = grid("load", [updatedSkill, addedSkill], (setting) =>
    skillColumn(setting, [
      { repo, path: "updated", commit: v2, approved: v1 },
      {
        repo,
        path: "new",
        commit: v1,
        isNewItem: true,
        approved: setting === "never-ask" ? v1 : v2,
      },
    ]),
  );
  const result = compareApprovalOperationQuestionChanges({
    comparisons: { load: { before, after } },
  });
  const rows = result.operations[0].members;
  const changed = rows.find((row) => row.path === "updated");
  const added = rows.find((row) => row.path === "new");
  assert.equal(changed.membershipChange, "version-changed");
  assert.equal(changed.bySetting["one-time"].movement, "arose");
  assert.equal(
    changed.bySetting["one-time-plus-updates"].movement,
    "remained-clear",
  );
  assert.equal(added.membershipChange, "added");
  assert.equal(added.bySetting["one-time-plus-updates"].movement, "arose");
  assert.equal(added.bySetting["never-ask"].movement, "remained-clear");
});

test("incomplete evidence, paused decisions, and ambiguous identities never imply clearance", () => {
  const repo = "github.com/acme/skills";
  const item = skill(repo, "x", "x", v1);
  const malformed = grid(
    "load",
    [item],
    (setting) =>
      skillColumn(setting, [{ repo, path: "x", commit: v1, approved: v1 }]),
    ["never-ask"],
  );
  const unavailable = compareApprovalOperationQuestionChanges({
    comparisons: { load: { before: malformed, after: malformed } },
  });
  assert.equal(
    unavailable.operations[0].members[0].bySetting["never-ask"].movement,
    "unknown",
  );

  const failed = decideApproval({
    operation: "load",
    scope,
    scopeId,
    setting: "one-time",
    itemId: `${repo}/x`,
    currentVersion: v1,
    isNewItem: false,
    scan: "failed",
    evidence: evidence("one-time", `${repo}/x`, v1),
  });
  assert.equal(failed.outcome, "paused");
  assert.equal(failed.requiresHumanApproval, true);

  const duplicate = compareApprovalVersionTransitions({
    belt: { items: [item, item] },
    operation: "load",
    scope,
    scopeId,
    columns: Object.fromEntries(
      settings.map((setting) => [
        setting,
        skillColumn(setting, [{ repo, path: "x", commit: v1, approved: v1 }]),
      ]),
    ),
  });
  const ambiguous = compareApprovalOperationQuestionChanges({
    comparisons: { load: { before: duplicate, after: malformed } },
  });
  assert.equal(
    ambiguous.operations[0].unresolved[0].reason,
    "ambiguous-identity",
  );
  assert.equal(ambiguous.operations[0].members.length, 0);
});

test("each transition outcome agrees with the pure approval decision", () => {
  const repo = "github.com/acme/skills";
  const item = skill(repo, "oracle", "oracle", v2);
  const column = skillColumn("one-time", [
    { repo, path: "oracle", commit: v2, approved: v1 },
  ]);
  const comparison = grid("load", [item], (setting) =>
    setting === "one-time" ? column : skillColumn(setting, []),
  );
  const row = comparison.rows[0];
  const pure = decideApproval({
    operation: "load",
    scope,
    scopeId,
    setting: "one-time",
    itemId: `${repo}/oracle`,
    currentVersion: v2,
    isNewItem: false,
    scan: "passed",
    evidence: evidence("one-time", `${repo}/oracle`, v1),
  });
  assert.equal(row.cells["one-time"].outcome, pure.outcome);
  assert.equal(
    row.cells["one-time"].requiresHumanApproval,
    pure.requiresHumanApproval,
  );
});

test("rejects cross-operation and cross-scope comparisons", () => {
  const item = skill("github.com/acme/skills", "x", "x", v1);
  const same = (operation, scopeIdValue = scopeId) =>
    compareApprovalVersionTransitions({
      belt: { items: [item] },
      operation,
      scope,
      scopeId: scopeIdValue,
      columns: Object.fromEntries(
        settings.map((setting) => [setting, skillColumn(setting, [])]),
      ),
    });
  const load = same("load");
  assert.throws(
    () =>
      compareApprovalOperationQuestionChanges({
        comparisons: { download: { before: load, after: load } },
      }),
    RangeError,
  );
  const other = same("download", "belt:other");
  assert.throws(
    () =>
      compareApprovalOperationQuestionChanges({
        comparisons: {
          load: { before: load, after: load },
          download: { before: other, after: other },
        },
      }),
    RangeError,
  );
});
