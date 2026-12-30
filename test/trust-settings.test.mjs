import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const approval = (overrides = {}) => ({
  valid: true,
  scope: "skill",
  scopeId: "skill:alpha",
  setting: "one-time",
  operations: ["load"],
  itemId: "skill:alpha",
  approvedVersion: "v1",
  ...overrides,
});
const saved = (
  grant,
  label = grant.scopeId,
  savedAt = "2026-12-30T00:00:00Z",
) => ({
  grant,
  label,
  savedAt,
});

test("lists every group, keeps invalid grants visible, and sorts rows", () => {
  const state = {
    grants: [
      saved(approval({ valid: false })),
      saved(
        approval({
          scope: "provider",
          scopeId: "provider:zed",
          setting: "never-ask",
        }),
        "Zed",
      ),
      saved(
        approval({
          scope: "source",
          scopeId: "source:one",
          setting: "one-time-plus-updates",
        }),
        "Source",
      ),
      saved(
        approval({
          scope: "organization",
          scopeId: "solo-org",
          setting: "never-ask",
        }),
        "Solo",
      ),
    ],
    organizations: [{ login: "marked-org", membership: "unchecked" }],
  };
  const rows = listTrust(state);
  assert.deepEqual(
    rows.map(({ group }) => group),
    ["approval", "provider", "source", "organization", "organization"],
  );
  assert.equal(rows[0].version, "v1");
  assert.equal(rows[0].setting, "one-time");
  assert.equal(
    rows.find((row) => row.scopeId === "marked-org").membership,
    "unchecked",
  );
  assert.equal(rows.find((row) => row.scopeId === "solo-org").membership, null);
  assert.equal(
    rows.find((row) => row.scopeId === "skill:alpha").label,
    "skill:alpha",
  );
});

test("removes each approval, provider, and source grant, including exact duplicates", () => {
  for (const grant of [
    approval(),
    approval({
      scope: "provider",
      scopeId: "provider:zed",
      setting: "never-ask",
    }),
    approval({
      scope: "source",
      scopeId: "source:one",
      setting: "one-time-plus-updates",
    }),
  ]) {
    const state = {
      grants: [saved(grant), saved({ ...grant })],
      organizations: [],
    };
    const row = listTrust(state)[0];
    const result = removeTrust(state, row.key, "user");
    assert.equal(result.status, "removed");
    assert.deepEqual(result.state.grants, []);
    assert.notEqual(result.state, state);
    assert.ok(Object.isFrozen(result.state));
    assert.ok(Object.isFrozen(result.state.grants));
  }
});

test("keeps grants with different evidence in separate removable rows", () => {
  const grants = [
    approval(),
    approval({ approvedVersion: "v2" }),
    approval({ operations: ["download"] }),
    approval({ valid: false }),
    approval({ observedVersions: [{ itemId: "skill:alpha", version: "v1" }] }),
  ];
  const state = {
    grants: grants.map((grant) => saved(grant)),
    organizations: [],
  };
  const rows = listTrust(state);
  assert.equal(rows.length, grants.length);
  const versionRow = rows.find((row) => row.version === "v2");
  const result = removeTrust(state, versionRow.key, "user");
  assert.equal(result.status, "removed");
  assert.equal(result.state.grants.length, grants.length - 1);
  assert.ok(
    result.state.grants.some(
      ({ grant }) => grant.approvedVersion === "v1" && grant.valid,
    ),
  );
});

test("canonicalizes operation and observed-version order for exact duplicates", () => {
  const first = approval({
    operations: ["load", "download"],
    observedVersions: [
      { itemId: "skill:zeta", version: "v2" },
      { itemId: "skill:alpha", version: "v1" },
    ],
  });
  const second = approval({
    operations: ["download", "load"],
    observedVersions: [
      { itemId: "skill:alpha", version: "v1" },
      { itemId: "skill:zeta", version: "v2" },
    ],
  });
  assert.equal(
    listTrust({ grants: [saved(first), saved(second)], organizations: [] })
      .length,
    1,
  );
});

test("marked organization grants retain their own evidence and removable rows", () => {
  const first = approval({
    scope: "organization",
    scopeId: "Acme",
    setting: "one-time",
  });
  const second = approval({
    scope: "organization",
    scopeId: "acme",
    itemId: "skill:beta",
    approvedVersion: "v2",
    setting: "one-time-plus-updates",
  });
  const unrelated = approval({
    scope: "organization",
    scopeId: "other",
    setting: "never-ask",
  });
  const state = {
    grants: [
      saved(first, "First grant"),
      saved({ ...first, scopeId: "ACME" }),
      saved(second, "Second grant"),
      saved(unrelated),
    ],
    organizations: [{ login: "acme", membership: "confirmed" }],
  };
  const rows = listTrust(state).filter(
    (item) =>
      item.group === "organization" && item.scopeId.toLowerCase() === "acme",
  );
  assert.equal(rows.length, 3);
  const firstRow = rows.find((row) => row.label === "First grant");
  const secondRow = rows.find((row) => row.label === "Second grant");
  const membershipRow = rows.find((row) => row.membership === "confirmed");
  assert.equal(firstRow.setting, "one-time");
  assert.equal(firstRow.version, "v1");
  assert.equal(secondRow.setting, "one-time-plus-updates");
  assert.equal(secondRow.version, "v2");
  assert.equal(membershipRow.setting, null);
  assert.equal(membershipRow.version, null);
  assert.equal(removeTrust(state, firstRow.key, "user").state.grants.length, 2);
  const result = removeTrust(state, membershipRow.key, "user");
  assert.deepEqual(result.state.organizations, []);
  assert.deepEqual(
    result.state.grants.map(({ grant }) => grant.scopeId),
    ["other"],
  );
});

test("exact duplicate grants under a marked organization share one row", () => {
  const grant = approval({ scope: "organization", scopeId: "acme" });
  const state = {
    grants: [saved(grant), saved({ ...grant })],
    organizations: [{ login: "Acme", membership: "unchecked" }],
  };
  const rows = listTrust(state).filter((row) => row.label === "acme");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].setting, "one-time");
  assert.equal(rows[0].membership, null);
  assert.equal(removeTrust(state, rows[0].key, "user").state.grants.length, 0);
  assert.equal(
    removeTrust(state, rows[0].key, "user").state.organizations.length,
    1,
  );
});

test("removes an unmarked organization grant as an ordinary grant", () => {
  const grant = approval({
    scope: "organization",
    scopeId: "solo",
    setting: "one-time",
  });
  const state = { grants: [saved(grant)], organizations: [] };
  const row = listTrust(state)[0];
  assert.equal(row.group, "organization");
  assert.equal(removeTrust(state, row.key, "user").state.grants.length, 0);
});

test("agent removal is refused without changing state; missing keys are not found", () => {
  const state = { grants: [saved(approval())], organizations: [] };
  const key = listTrust(state)[0].key;
  const refused = removeTrust(state, key, "agent");
  assert.equal(refused.status, "refused");
  assert.equal(refused.state, state);
  assert.equal(removeTrust(state, "missing", "user").status, "not-found");
});

test("removed evidence makes the next approval decision ask", () => {
  const grant = approval();
  const state = { grants: [saved(grant)], organizations: [] };
  const next = removeTrust(state, listTrust(state)[0].key, "user").state;
  assert.equal(next.grants.length, 0);
  assert.equal(
    decideApproval({
      operation: "load",
      scope: "skill",
      scopeId: "skill:alpha",
      setting: "one-time",
      itemId: "skill:alpha",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
      evidence: next.grants[0]?.grant,
    }).outcome,
    "approval-required",
  );
});

test("checkTrustState rejects malformed fields and freezes a valid copy", () => {
  const valid = {
    grants: [saved(approval())],
    organizations: [{ login: "acme", membership: "confirmed" }],
  };
  const checked = checkTrustState(valid);
  assert.deepEqual(checked, valid);
  assert.ok(
    Object.isFrozen(checked) &&
      Object.isFrozen(checked.grants[0].grant.operations),
  );
  const bad = [
    null,
    {},
    { ...valid, grants: [saved(approval({ valid: "yes" }))] },
    { ...valid, grants: [saved(approval({ scope: "other" }))] },
    { ...valid, grants: [saved(approval({ operations: ["bogus"] }))] },
    {
      ...valid,
      grants: [
        saved(approval({ observedVersions: [{ itemId: "x", version: 3 }] })),
      ],
    },
    { ...valid, grants: [{ ...saved(approval()), savedAt: 4 }] },
    { ...valid, organizations: [{ login: "Acme", membership: "maybe" }] },
    {
      ...valid,
      organizations: [{ login: "Acme Corp", membership: "confirmed" }],
    },
    {
      ...valid,
      organizations: [{ login: "invalid/login", membership: "unchecked" }],
    },
    {
      ...valid,
      organizations: [{ login: "acme\n", membership: "unchecked" }],
    },
  ];
  for (const value of bad)
    assert.throws(() => checkTrustState(value), TypeError);
  assert.deepEqual(emptyTrustState, { grants: [], organizations: [] });
  assert.ok(Object.isFrozen(emptyTrustState));
});
