import test from "node:test";
import assert from "node:assert/strict";
import { listTrust } from "../packages/core/src/trust-settings.ts";
import { previewTrustRemovalObservedVersionImpact } from "../packages/picker/src/trust-removal-observed-version-impact.ts";

const saved = (grant, label = grant.scopeId) => ({
  grant,
  label,
  savedAt: "2026-12-30T00:00:00Z",
});

const observedGrant = (overrides = {}) => ({
  valid: true,
  scope: "provider",
  scopeId: "provider:one",
  setting: "never-ask",
  operations: ["load", "download"],
  observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
  ...overrides,
});

const rowFor = (state, scopeId) =>
  listTrust(state).find((row) => row.scopeId === scopeId);

test("previews selected observations, repeated history, explicit approval, and exact retention locations", () => {
  const selected = observedGrant({
    itemId: "skill:alpha",
    approvedVersion: "v1",
    observedVersions: [
      { itemId: "skill:alpha", version: "v1" },
      { itemId: "skill:alpha", version: "v1" },
      { itemId: "skill:alpha", version: "v2" },
    ],
  });
  const state = {
    grants: [
      saved(selected, "Same label"),
      saved(
        observedGrant({
          scope: "source",
          scopeId: "source:two",
          operations: ["download", "load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
        "Same label",
      ),
      saved(
        observedGrant({
          scope: "provider",
          scopeId: "provider:three",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
      ),
      saved(
        observedGrant({
          scopeId: "provider:one",
          operations: ["load"],
          observedVersions: [
            { itemId: "skill:alpha", version: "v3" },
            { itemId: "skill:alpha", version: "v1" },
          ],
        }),
      ),
      saved({
        valid: true,
        scope: "skill",
        scopeId: "skill:alpha",
        setting: "one-time",
        operations: ["load"],
        itemId: "skill:alpha",
        approvedVersion: "v1",
      }),
    ],
    organizations: [],
  };
  const before = structuredClone(state);
  const selectedRow = rowFor(state, "provider:one");
  const preview = previewTrustRemovalObservedVersionImpact(
    state,
    selectedRow.key,
  );

  assert.equal(preview.status, "ready");
  assert.equal(preview.selectedRow.key, selectedRow.key);
  assert.deepEqual(state, before);
  assert.deepEqual(
    preview.removed.map(
      ({ itemId, version, observationCount, explicitlyApproved }) => ({
        itemId,
        version,
        observationCount,
        explicitlyApproved,
      }),
    ),
    [
      {
        itemId: "skill:alpha",
        version: "v1",
        observationCount: 2,
        explicitlyApproved: true,
      },
      {
        itemId: "skill:alpha",
        version: "v2",
        observationCount: 1,
        explicitlyApproved: false,
      },
    ],
  );
  assert.deepEqual(
    preview.removed[0].retainedElsewhere.map(
      ({ location, sameScopeAndOperations }) => ({
        scope: location.scope,
        scopeId: location.scopeId,
        operations: location.operations,
        sameScopeAndOperations,
      }),
    ),
    [
      {
        scope: "provider",
        scopeId: "provider:one",
        operations: ["load"],
        sameScopeAndOperations: false,
      },
      {
        scope: "provider",
        scopeId: "provider:three",
        operations: ["load"],
        sameScopeAndOperations: false,
      },
      {
        scope: "source",
        scopeId: "source:two",
        operations: ["download", "load"],
        sameScopeAndOperations: false,
      },
    ],
  );
  assert.deepEqual(preview.removed[1].retainedElsewhere, []);
  assert.deepEqual(preview.removed[0].explicitApprovalsElsewhere, [
    {
      scope: "skill",
      scopeId: "skill:alpha",
      operations: ["load"],
    },
  ]);
  assert.ok(Object.isFrozen(preview));
  assert.ok(Object.isFrozen(preview.removed));
});

test("same label rows remain independently selectable and version matching is exact", () => {
  const state = {
    grants: [
      saved(
        observedGrant({
          scopeId: "provider:first",
          observedVersions: [
            { itemId: "skill:alpha", version: "v1" },
            { itemId: "skill:alpha", version: "v10" },
          ],
        }),
        "Duplicate label",
      ),
      saved(
        observedGrant({
          scope: "source",
          scopeId: "source:first",
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
        "Duplicate label",
      ),
    ],
    organizations: [],
  };
  const rows = listTrust(state).filter(
    (row) => row.label === "Duplicate label",
  );
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].key, rows[1].key);
  const preview = previewTrustRemovalObservedVersionImpact(state, rows[0].key);
  assert.equal(preview.status, "ready");
  assert.deepEqual(
    preview.removed.map(({ version }) => version),
    ["v1", "v10"],
  );
  assert.deepEqual(
    preview.removed[0].retainedElsewhere.map(({ location }) => location.scope),
    ["source"],
  );
});

test("does not count invalid grants as retained observations or approvals", () => {
  const state = {
    grants: [
      saved(
        observedGrant({
          itemId: "skill:alpha",
          approvedVersion: "v1",
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
      ),
      saved({
        valid: false,
        scope: "skill",
        scopeId: "skill:alpha",
        setting: "one-time",
        operations: ["load"],
        itemId: "skill:alpha",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
      }),
    ],
    organizations: [],
  };
  const selectedRow = rowFor(state, "provider:one");
  const preview = previewTrustRemovalObservedVersionImpact(
    state,
    selectedRow.key,
  );

  assert.equal(preview.status, "ready");
  assert.equal(preview.removed.length, 1);
  assert.deepEqual(preview.removed[0].explicitApprovalsElsewhere, []);
  assert.deepEqual(preview.removed[0].retainedElsewhere, []);
});

test("stale selection and cancellation do not produce a removal prediction", () => {
  const state = { grants: [], organizations: [] };
  assert.deepEqual(
    previewTrustRemovalObservedVersionImpact(state, '["provider","missing"]'),
    { status: "stale", selectedRow: null },
  );
  assert.deepEqual(previewTrustRemovalObservedVersionImpact(state, null), {
    status: "cancelled",
    selectedRow: null,
  });
});

test("organization rows without grant history have an empty preview", () => {
  const state = {
    grants: [],
    organizations: [{ login: "Acme", membership: "unchecked" }],
  };
  const row = listTrust(state)[0];
  const preview = previewTrustRemovalObservedVersionImpact(state, row.key);
  assert.equal(preview.status, "ready");
  assert.deepEqual(preview.removed, []);
});
