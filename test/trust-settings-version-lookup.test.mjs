import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyTrustState,
  listTrust,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  TRUST_VERSION_PERMISSION_NOTICE,
  formatTrustVersionLookup,
  lookupTrustByVersion,
} from "../packages/picker/src/trust-settings-version-lookup.ts";

const fp = (hex) => `sha256:${hex.repeat(64).slice(0, 64)}`;

const grant = (overrides = {}) => {
  const base = {
    valid: true,
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["load"],
    itemId: "skill:alpha",
    approvedVersion: "1.0.0",
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(base).filter(([, value]) => value !== undefined),
  );
};

const saved = (
  entry,
  label = entry.scopeId,
  savedAt = "2026-12-30T00:00:00Z",
) => ({
  grant: entry,
  label,
  savedAt,
});

test("finds identical approved versions across scopes with listTrust row keys", () => {
  const version = fp("a");
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          approvedVersion: version,
        }),
        "Alpha skill",
      ),
      saved(
        grant({
          scope: "belt",
          scopeId: "belt:release",
          itemId: "belt:release",
          approvedVersion: version,
        }),
        "Release belt",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:acme",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
        }),
        "Acme provider",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "github.com/acme/index",
          setting: "one-time-plus-updates",
          itemId: undefined,
          approvedVersion: version,
        }),
        "Acme index",
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "Acme-Org",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
        }),
        "Acme Org grant",
      ),
    ],
    organizations: [],
  };

  const rowsByKey = new Map(listTrust(state).map((row) => [row.key, row]));
  const result = lookupTrustByVersion(state, version);

  assert.equal(result.query, version);
  assert.equal(result.matches.length, 5);
  assert.deepEqual(result.matches.map((match) => match.scope).sort(), [
    "belt",
    "organization",
    "provider",
    "skill",
    "source",
  ]);
  for (const match of result.matches) {
    assert.equal(match.matchKind, "approved");
    assert.equal(match.version, version);
    assert.equal(match.permissionInferred, false);
    assert.ok(rowsByKey.has(match.rowKey));
    const row = rowsByKey.get(match.rowKey);
    assert.equal(match.scopeId, row.scopeId);
    assert.equal(match.label, row.label);
    assert.equal(match.group, row.group);
    assert.equal(match.setting, row.setting);
    assert.equal(match.savedAt, row.savedAt);
  }
  assert.equal(
    result.matches.find((m) => m.scope === "skill").itemId,
    "skill:alpha",
  );
  assert.equal(result.matches.find((m) => m.scope === "provider").itemId, null);
  assert.equal(
    result.matches.find((m) => m.scope === "organization").scopeId,
    "Acme-Org",
  );
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.matches));
  assert.ok(Object.isFrozen(result.unsearchableMarks));
});

test("distinguishes directly approved versions from observedVersions and never infers permission", () => {
  const version = fp("b");
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:direct",
          itemId: "skill:direct",
          approvedVersion: version,
        }),
        "Direct approval",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:wide",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [{ itemId: "skill:seen", version }],
        }),
        "Observed only",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:both",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          observedVersions: [{ itemId: "skill:also-seen", version }],
        }),
        "Both approved and observed",
      ),
    ],
    organizations: [],
  };

  const result = lookupTrustByVersion(state, version);
  assert.equal(result.matches.length, 4);

  const direct = result.matches.filter((m) => m.matchKind === "approved");
  const observed = result.matches.filter((m) => m.matchKind === "observed");
  assert.equal(direct.length, 2);
  assert.equal(observed.length, 2);

  assert.equal(result.permissionNotice, TRUST_VERSION_PERMISSION_NOTICE);
  for (const match of observed) {
    assert.equal(match.permissionInferred, false);
    assert.match(match.note, /never implies current permission/i);
  }
  for (const match of direct) {
    assert.equal(match.permissionInferred, false);
    assert.match(match.note, /directly approved version/i);
  }
  assert.deepEqual(observed.map((m) => m.itemId).sort(), [
    "skill:also-seen",
    "skill:seen",
  ]);
  // Both approved and observed entries for the source grant keep the same listTrust rowKey.
  const sourceMatches = result.matches.filter((m) => m.scope === "source");
  assert.equal(sourceMatches.length, 2);
  assert.equal(sourceMatches[0].rowKey, sourceMatches[1].rowKey);
});

test("finds one fingerprint appearing in several observed histories", () => {
  const target = fp("c");
  const other = fp("d");
  const state = {
    grants: [
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:one",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [
            { itemId: "skill:one-a", version: target },
            { itemId: "skill:one-b", version: target },
            { itemId: "skill:one-b", version: target },
            { itemId: "skill:one-c", version: other },
          ],
        }),
        "Provider One",
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "shared-org",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [{ itemId: "skill:org-a", version: target }],
        }),
        "Shared Org",
      ),
    ],
    organizations: [],
  };

  const result = lookupTrustByVersion(state, target);
  assert.equal(result.matches.length, 3);
  assert.deepEqual(
    result.matches.map((m) => [m.scope, m.scopeId, m.itemId, m.matchKind]),
    [
      ["provider", "provider:one", "skill:one-a", "observed"],
      ["provider", "provider:one", "skill:one-b", "observed"],
      ["organization", "shared-org", "skill:org-a", "observed"],
    ],
  );
  for (const match of result.matches) {
    assert.equal(match.permissionInferred, false);
  }
});

test("keeps distinct matches when saved grants share repeated labels", () => {
  const version = "v2.0.0";
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:first",
          itemId: "skill:first",
          approvedVersion: version,
        }),
        "Shared label",
      ),
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:second",
          itemId: "skill:second",
          approvedVersion: version,
        }),
        "Shared label",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:shared",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [{ itemId: "skill:third", version }],
        }),
        "Shared label",
      ),
    ],
    organizations: [],
  };

  const result = lookupTrustByVersion(state, version);
  assert.equal(result.matches.length, 3);
  assert.equal(new Set(result.matches.map((m) => m.rowKey)).size, 3);
  assert.deepEqual(result.matches.map((m) => m.scopeId).sort(), [
    "provider:shared",
    "skill:first",
    "skill:second",
  ]);
});

test("explains why marks and grants without version history cannot be found by version", () => {
  const state = {
    grants: [
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:no-history",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: undefined,
        }),
        "Provider without history",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:empty-history",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [],
        }),
        "Source with empty history",
      ),
    ],
    organizations: [
      { login: "Confirmed-Org", membership: "confirmed" },
      { login: "unchecked-org", membership: "unchecked" },
    ],
  };

  const result = lookupTrustByVersion(state, "v1");
  assert.deepEqual(result.matches, []);
  assert.equal(result.unsearchableMarks.length, 4);

  const orgMarks = result.unsearchableMarks.filter(
    (entry) => entry.group === "organization",
  );
  assert.equal(orgMarks.length, 2);
  for (const mark of orgMarks) {
    assert.match(mark.reason, /no approved or observed version history/i);
    assert.match(mark.reason, /cannot be found by version/i);
  }

  const grantMarks = result.unsearchableMarks.filter(
    (entry) => entry.group !== "organization",
  );
  assert.equal(grantMarks.length, 2);
  for (const mark of grantMarks) {
    assert.match(mark.reason, /no approved or observed version history/i);
  }

  assert.match(result.explanation, /no saved grants matched/i);
  assert.match(result.explanation, /4 entries? without version history/i);
});

test("handles empty results and exact version matching only", () => {
  const emptyResult = lookupTrustByVersion(emptyTrustState, "v1.0.0");
  assert.deepEqual(emptyResult.matches, []);
  assert.deepEqual(emptyResult.unsearchableMarks, []);
  assert.match(emptyResult.explanation, /no saved grants matched/i);

  const state = {
    grants: [saved(grant({ approvedVersion: "V1.0.0" }), "Exact case")],
    organizations: [],
  };
  assert.equal(lookupTrustByVersion(state, "v1.0.0").matches.length, 0);
  assert.equal(lookupTrustByVersion(state, "V1.0").matches.length, 0);
  assert.equal(lookupTrustByVersion(state, " V1.0.0 ").matches.length, 0);
  assert.equal(lookupTrustByVersion(state, "V1.0.0").matches.length, 1);
});

test("drops a match when given a refreshed state after removal", () => {
  const version = fp("e");
  const initial = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:removable",
          itemId: "skill:removable",
          approvedVersion: version,
        }),
        "Removable",
      ),
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:remaining",
          itemId: "skill:remaining",
          approvedVersion: version,
        }),
        "Remaining",
      ),
    ],
    organizations: [],
  };

  const before = lookupTrustByVersion(initial, version);
  assert.equal(before.matches.length, 2);
  const toRemove = before.matches.find((m) => m.scopeId === "skill:removable");
  assert.ok(toRemove);

  const removed = removeTrust(initial, toRemove.rowKey, "user");
  assert.equal(removed.status, "removed");

  const after = lookupTrustByVersion(removed.state, version);
  assert.equal(after.matches.length, 1);
  assert.equal(after.matches[0].scopeId, "skill:remaining");

  // Original state remains unchanged.
  assert.equal(lookupTrustByVersion(initial, version).matches.length, 2);
});

test("rejects malformed TrustState and invalid version queries", () => {
  assert.throws(
    () =>
      lookupTrustByVersion({ grants: [], organizations: [], extra: 1 }, "v1"),
    TypeError,
  );
  assert.throws(
    () => lookupTrustByVersion({ grants: [{}], organizations: [] }, "v1"),
    TypeError,
  );
  assert.throws(() => lookupTrustByVersion(emptyTrustState, ""), TypeError);
  assert.throws(() => lookupTrustByVersion(emptyTrustState, "   "), TypeError);
  assert.throws(() => lookupTrustByVersion(emptyTrustState, null), TypeError);
});

test("formats summary clearly and sanitizes control characters for display", () => {
  const version = "v9";
  const state = {
    grants: [
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:ctrl",
          setting: "never-ask",
          valid: false,
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [{ itemId: "skill:bad\u202ename", version }],
        }),
        "Bad\u0007label",
      ),
    ],
    organizations: [{ login: "org-mark", membership: "confirmed" }],
  };

  const result = lookupTrustByVersion(state, version);
  assert.equal(result.matches[0].grantValid, false);
  assert.match(result.matches[0].note, /never implies current permission/i);

  const text = formatTrustVersionLookup(result);
  assert.match(text, /observed/i);
  assert.match(text, /Badlabel/);
  assert.match(text, /skill:badname/);
  assert.ok(!text.includes("\u0007"));
  assert.ok(!text.includes("\u202e"));
  assert.match(text, /provider:ctrl/);
  assert.match(text, /org-mark/);
  assert.match(text, /cannot be found by version/i);
  assert.match(text, /never implies current permission/i);
});
