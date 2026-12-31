import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  buildTrustSettingsScopeDirectory,
  createTrustSettingsScopeDirectoryScreen,
  renderTrustSettingsScopeDirectory,
  TRUST_SCOPE_DIRECTORY_OPEN_ACTION,
  TRUST_SCOPE_DIRECTORY_REFRESH_ACTION,
} from "../packages/picker/src/trust-settings-scope-directory.ts";

const grant = (overrides = {}) => {
  const result = {
    valid: true,
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["load"],
    itemId: "skill:alpha",
    approvedVersion: "1.0.0",
    ...overrides,
  };
  for (const key of Object.keys(result))
    if (result[key] === undefined) delete result[key];
  return result;
};

const saved = (g, label = "Shared") => ({
  grant: g,
  label,
  savedAt: "2026-06-01T12:00:00Z",
});

function memoryReader(initial) {
  let current = initial;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    set(next) {
      current = next;
    },
    async read() {
      reads += 1;
      if (current instanceof Error) throw current;
      return current;
    },
  };
}

function fixture() {
  return checkTrustState({
    grants: [
      saved(
        grant({
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          approvedVersion: "1.0.0",
        }),
      ),
      saved(
        grant({
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          approvedVersion: "2.0.0",
          operations: ["load", "unload"],
        }),
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:alpha",
          itemId: undefined,
          approvedVersion: undefined,
          operations: ["search"],
        }),
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:alpha",
          itemId: undefined,
          approvedVersion: undefined,
          operations: ["download"],
        }),
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "shared",
          itemId: undefined,
          approvedVersion: undefined,
          setting: "never-ask",
          operations: ["load", "download"],
        }),
      ),
    ],
    organizations: [{ login: "shared", membership: "unchecked" }],
  });
}

test("groups exact scopes and subject identifiers, counts distinct rows, and keeps same labels apart", () => {
  const state = fixture();
  const model = buildTrustSettingsScopeDirectory(state);
  assert.equal(model.totalRecords, listTrust(state).length);
  const skill = model.subjects.find((subject) => subject.scope === "skill");
  assert.equal(skill.subjectId, "skill:alpha");
  assert.equal(skill.count, 2);
  assert.deepEqual(
    skill.records.map(({ row }) => row.version),
    ["1.0.0", "2.0.0"],
  );
  assert.deepEqual(skill.records[1].operations, ["load", "unload"]);
  assert.equal(
    new Set(
      model.subjects.map(({ scope, subjectId }) => `${scope}|${subjectId}`),
    ).size,
    4,
  );
  assert.ok(
    model.subjects.some(
      (subject) => subject.scope === "provider" && subject.label === "Shared",
    ),
  );
  assert.ok(
    model.subjects.some(
      (subject) => subject.scope === "source" && subject.label === "Shared",
    ),
  );
  const org = model.subjects.find(
    (subject) => subject.scope === "organization",
  );
  assert.equal(
    org.records.find(({ row }) => row.membership !== null).row.membership,
    "unchecked",
  );
  assert.equal(org.count, 2);
  const html = JSON.stringify(renderTrustSettingsScopeDirectory(model));
  assert.match(html, /2 separate records/);
  assert.match(html, /organization marking \(unchecked\)/);
  assert.match(html, /operations: download, load/);
  assert.match(html, /never-ask/);
  assert.doesNotMatch(html, /removeTrust|group-remove/i);
});

test("opens one exact row in the existing removal review and refreshes counts from a fresh list", async () => {
  const reader = memoryReader(fixture());
  const opened = [];
  const screen = createTrustSettingsScopeDirectoryScreen(reader, {
    onOpenRemoval: async (key) => {
      opened.push(key);
      reader.set(emptyTrustState);
      return {
        title: "Review approvals and trust",
        main: "Opened removal review.",
      };
    },
  });
  await screen.page();
  const target = listTrust(fixture()).find(
    (row) => row.scopeId === "skill:alpha" && row.version === "2.0.0",
  );
  const openedView = await screen.actions[TRUST_SCOPE_DIRECTORY_OPEN_ACTION]({
    key: [target.key],
  });
  assert.deepEqual(opened, [target.key]);
  assert.match(JSON.stringify(openedView), /Opened removal review/);
  const refreshed = await screen.actions[TRUST_SCOPE_DIRECTORY_REFRESH_ACTION](
    {},
  );
  assert.match(JSON.stringify(refreshed), /No saved entries/);
  assert.ok(reader.reads >= 2);
});

test("renders empty state and reports a failed refresh without stale counts", async () => {
  const empty = buildTrustSettingsScopeDirectory(emptyTrustState);
  assert.equal(empty.totalRecords, 0);
  assert.match(
    JSON.stringify(renderTrustSettingsScopeDirectory(empty)),
    /No saved entries/,
  );

  const reader = memoryReader(fixture());
  const screen = createTrustSettingsScopeDirectoryScreen(reader);
  await screen.page();
  reader.set(new Error("offline"));
  const result = await screen.actions[TRUST_SCOPE_DIRECTORY_REFRESH_ACTION]({});
  assert.match(JSON.stringify(result), /could not be read/i);
  assert.match(JSON.stringify(result), /trust-scope-directory-refresh/);
  assert.doesNotMatch(JSON.stringify(result), /Showing \d+ separate records/);
  reader.set(fixture());
  const recovered = await screen.actions[TRUST_SCOPE_DIRECTORY_REFRESH_ACTION](
    {},
  );
  assert.match(JSON.stringify(recovered), /List refreshed/);
  assert.match(JSON.stringify(recovered), /operations: download, load/);
});
