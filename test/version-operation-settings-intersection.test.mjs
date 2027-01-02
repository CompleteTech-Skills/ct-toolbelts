import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  buildVersionOperationSettingsIntersection,
  resolveVersionOperationRemovalRow,
} from "../packages/picker/src/version-operation-settings-intersection.ts";

const version = "v-shared";
const grant = (overrides = {}) =>
  Object.fromEntries(
    Object.entries({
      valid: true,
      scope: "skill",
      scopeId: "skill:default",
      setting: "one-time",
      operations: ["load"],
      itemId: "skill:default",
      approvedVersion: version,
      ...overrides,
    }).filter(([, value]) => value !== undefined),
  );
const saved = (g, label) => ({
  grant: g,
  label,
  savedAt: "2026-12-30T00:00:00Z",
});

function fixture() {
  return checkTrustState({
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          operations: ["download"],
        }),
        "Shared label",
      ),
      saved(
        grant({
          scope: "belt",
          scopeId: "belt:alpha",
          itemId: "belt:alpha",
          operations: ["load"],
        }),
        "Shared label",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:wide",
          itemId: undefined,
          approvedVersion: undefined,
          operations: ["load", "download"],
          observedVersions: [{ itemId: "skill:observed", version }],
        }),
        "Wide coverage",
      ),
    ],
    organizations: [],
  });
}

test("intersects exact and observed version matches with operations and keeps scope identity", () => {
  const state = fixture();
  const before = structuredClone(state);
  const all = buildVersionOperationSettingsIntersection(state, version);

  assert.equal(all.matches.length, 3);
  assert.deepEqual(
    all.matches.map((item) => item.coverage),
    ["exact-approved", "exact-approved", "observed-coverage"],
  );
  assert.equal(all.matches[0].entry.row.label, all.matches[1].entry.row.label);
  assert.notEqual(all.matches[0].rowKey, all.matches[1].rowKey);
  assert.deepEqual(all.matches.map((item) => item.match.scope).sort(), [
    "belt",
    "provider",
    "skill",
  ]);
  assert.equal(all.matches[2].match.matchKind, "observed");
  assert.equal(all.matches[2].match.permissionInferred, false);

  const downloads = buildVersionOperationSettingsIntersection(state, version, {
    operation: "download",
  });
  assert.deepEqual(
    downloads.matches.map((item) => item.match.scope),
    ["skill", "provider"],
  );
  const loads = buildVersionOperationSettingsIntersection(state, version, {
    operation: "load",
  });
  assert.deepEqual(
    loads.matches.map((item) => item.match.scope),
    ["belt", "provider"],
  );
  assert.deepEqual(state, before);
});

test("clears operation and text conditions independently while retaining the version", () => {
  const state = fixture();
  const filtered = buildVersionOperationSettingsIntersection(state, version, {
    query: "Wide",
    operation: "download",
  });
  assert.equal(filtered.matches.length, 1);
  assert.equal(filtered.matches[0].match.scope, "provider");

  const operationCleared = buildVersionOperationSettingsIntersection(
    state,
    version,
    { query: "Wide" },
  );
  assert.equal(operationCleared.matches.length, 1);
  assert.equal(operationCleared.matches[0].match.scope, "provider");
  const textCleared = buildVersionOperationSettingsIntersection(
    state,
    version,
    { operation: "download" },
  );
  assert.equal(textCleared.matches.length, 2);
  assert.equal(
    buildVersionOperationSettingsIntersection(state, version).matches.length,
    3,
  );
});

test("removal review carries the original row key and returning recalculates without positional fallback", () => {
  const initial = fixture();
  const selected = buildVersionOperationSettingsIntersection(initial, version, {
    operation: "load",
  }).matches[0];
  assert.ok(selected);
  assert.equal(
    resolveVersionOperationRemovalRow(initial, selected.rowKey)?.row.key,
    selected.rowKey,
  );

  const removed = removeTrust(initial, selected.rowKey, "user");
  assert.equal(removed.status, "removed");
  assert.equal(
    resolveVersionOperationRemovalRow(removed.state, selected.rowKey),
    null,
  );
  const returned = buildVersionOperationSettingsIntersection(
    removed.state,
    version,
    {
      operation: "load",
      selectedRowKey: selected.rowKey,
    },
  );
  assert.equal(returned.selectedMatch, null);
  assert.equal(returned.selectedRowKey, null);
  assert.deepEqual(
    returned.matches.map((item) => item.match.scope),
    ["provider"],
  );
  assert.equal(
    buildVersionOperationSettingsIntersection(emptyTrustState, version).matches
      .length,
    0,
  );
});
