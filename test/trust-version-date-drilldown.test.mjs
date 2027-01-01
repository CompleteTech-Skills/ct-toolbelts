import test from "node:test";
import assert from "node:assert/strict";
import { listTrust } from "../packages/core/src/trust-settings.ts";
import { drillDownTrustByVersionAndDate } from "../packages/picker/src/trust-version-date-drilldown.ts";

const grant = (overrides = {}) =>
  Object.fromEntries(
    Object.entries({
      valid: true,
      scope: "skill",
      scopeId: "skill:one",
      setting: "one-time",
      operations: ["load"],
      itemId: "skill:one",
      approvedVersion: "v1",
      ...overrides,
    }).filter(([, value]) => value !== undefined),
  );
const saved = (entry, label, savedAt) => ({ grant: entry, label, savedAt });
const stateWith = (grants) => ({ grants, organizations: [] });

test("composes exact version matches with inclusive saved-date bounds by row key", () => {
  const state = stateWith([
    saved(grant({ scopeId: "local:one" }), "Same", "2026-01-01T00:00:00Z"),
    saved(
      grant({ scope: "belt", scopeId: "belt:one", itemId: "belt:one" }),
      "Same",
      "2026-01-31T23:59:59Z",
    ),
    saved(
      grant({ scopeId: "local:out", approvedVersion: "v2" }),
      "Same",
      "2026-01-15T00:00:00Z",
    ),
    saved(
      grant({
        scope: "provider",
        scopeId: "provider:one",
        itemId: undefined,
        approvedVersion: "v1",
        setting: "never-ask",
        observedVersions: [
          { itemId: "skill:seen-a", version: "v1" },
          { itemId: "skill:seen-b", version: "v1" },
        ],
      }),
      "Same",
      "2026-01-10T00:00:00Z",
    ),
  ]);
  const result = drillDownTrustByVersionAndDate(state, {
    version: "v1",
    from: "2026-01-01",
    through: "2026-01-31",
  });
  assert.deepEqual(
    result.rows.flatMap(({ versionMatches }) =>
      versionMatches.map(({ scopeId, matchKind, itemId }) => [
        scopeId,
        matchKind,
        itemId,
      ]),
    ),
    [
      ["belt:one", "approved", "belt:one"],
      ["local:one", "approved", "skill:one"],
      ["provider:one", "approved", null],
      ["provider:one", "observed", "skill:seen-a"],
      ["provider:one", "observed", "skill:seen-b"],
    ],
  );
  assert.equal(
    new Set(
      result.rows
        .flatMap(({ versionMatches }) => versionMatches)
        .filter((m) => m.scopeId === "provider:one")
        .map((m) => m.rowKey),
    ).size,
    1,
  );
  const sourceRows = listTrust(state);
  const rowKeys = new Set(sourceRows.map((row) => row.key));
  assert.deepEqual(
    result.rows.map(({ row }) => row.key),
    sourceRows
      .filter((row) => row.scopeId !== "local:out")
      .map((row) => row.key),
  );
  assert.ok(
    result.rows
      .flatMap(({ versionMatches }) => versionMatches)
      .every((match) => rowKeys.has(match.rowKey)),
  );
});

test("keeps missing and unusable saved dates separate from dated results", () => {
  const state = stateWith([
    saved(grant({ scopeId: "dated" }), "Dated", "2026-06-15T12:00:00Z"),
    saved(grant({ scopeId: "invalid" }), "Invalid", "not a date"),
  ]);
  state.organizations.push({ login: "missing-date", membership: "confirmed" });
  const result = drillDownTrustByVersionAndDate(state, {
    version: null,
    from: "2026-06-15",
    through: "2026-06-15",
  });
  assert.deepEqual(
    result.rows.map(({ row }) => row.scopeId),
    ["dated"],
  );
  assert.deepEqual(
    result.unknownDates.map(({ row, status }) => [row.scopeId, status]),
    [
      ["invalid", "unusable"],
      ["missing-date", "missing"],
    ],
  );
});

test("clears either filter independently and refreshes from the supplied state", () => {
  const initial = stateWith([
    saved(grant({ scopeId: "remove" }), "Remove", "2026-02-01T00:00:00Z"),
    saved(
      grant({ scopeId: "keep", approvedVersion: "v2" }),
      "Keep",
      "2026-03-01T00:00:00Z",
    ),
    saved(grant({ scopeId: "undated" }), "Undated", "unusable-date"),
  ]);
  const clearVersion = drillDownTrustByVersionAndDate(initial, {
    version: null,
    from: "2026-02-01",
    through: "2026-02-28",
  });
  assert.deepEqual(
    clearVersion.rows.map(({ row }) => row.scopeId),
    ["remove"],
  );
  const clearDate = drillDownTrustByVersionAndDate(initial, {
    version: "v1",
    from: null,
    through: null,
  });
  assert.deepEqual(
    clearDate.rows.flatMap(({ versionMatches }) =>
      versionMatches.map((m) => m.scopeId),
    ),
    ["remove"],
  );
  assert.deepEqual(
    clearDate.unknownDates.map(({ row }) => row.scopeId),
    ["undated"],
  );

  const refreshed = stateWith(
    initial.grants.filter(({ grant: item }) => item.scopeId !== "remove"),
  );
  const afterRefresh = drillDownTrustByVersionAndDate(refreshed, {
    version: "v1",
    from: null,
    through: null,
  });
  assert.deepEqual(
    afterRefresh.rows.flatMap(({ versionMatches }) =>
      versionMatches.map((m) => m.scopeId),
    ),
    [],
  );
  assert.deepEqual(
    afterRefresh.unknownDates.map(({ row }) => row.scopeId),
    ["undated"],
  );
  const sourceKeys = new Set(listTrust(refreshed).map((row) => row.key));
  assert.ok(
    afterRefresh.rows
      .flatMap(({ versionMatches }) => versionMatches)
      .every((match) => sourceKeys.has(match.rowKey)),
  );
});
