import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import { TRUST_VERSION_PERMISSION_NOTICE } from "../packages/picker/src/trust-settings-version-lookup.ts";
import {
  explainOrganizationRemovalVersionEffects,
  formatOrganizationRemovalVersionEffects,
} from "../packages/picker/src/organization-removal-version-effects.ts";

const fp = (hex) => `sha256:${hex.repeat(64).slice(0, 64)}`;

const grant = (overrides = {}) => {
  const base = {
    valid: true,
    scope: "organization",
    scopeId: "Acme-Org",
    setting: "never-ask",
    operations: ["load"],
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

const findKey = (state, predicate) => {
  const row = listTrust(state).find(predicate);
  assert.ok(row, "expected matching trust row");
  return row.key;
};

test("unmarking an organization removes mixed-case org grants and keeps same-labelled provider and other scopes", () => {
  const sharedVersion = fp("a");
  const orgOnlyVersion = fp("b");
  const observedVersion = fp("c");

  const state = {
    grants: [
      saved(
        grant({
          scope: "organization",
          scopeId: "acme-org",
          operations: ["search", "download", "load"],
          itemId: "skill:release",
          approvedVersion: sharedVersion,
          observedVersions: [
            { itemId: "skill:release", version: sharedVersion },
            { itemId: "skill:audit", version: observedVersion },
          ],
        }),
        "acme-org lower grant",
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "ACME-ORG",
          operations: ["unload", "load"],
          approvedVersion: orgOnlyVersion,
        }),
        "ACME-ORG upper grant",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:acme",
          setting: "never-ask",
          operations: ["search", "load"],
          itemId: "skill:release",
          approvedVersion: sharedVersion,
          observedVersions: [
            { itemId: "skill:audit", version: observedVersion },
          ],
        }),
        "Acme-Org",
      ),
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:release",
          setting: "one-time",
          operations: ["load"],
          itemId: "skill:release",
          approvedVersion: sharedVersion,
        }),
        "Release skill",
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "Other-Org",
          setting: "never-ask",
          operations: ["search"],
          observedVersions: [
            { itemId: "skill:audit", version: observedVersion },
          ],
        }),
        "Other-Org grant",
      ),
    ],
    organizations: [
      { login: "Acme-Org", membership: "confirmed" },
      { login: "Other-Org", membership: "unchecked" },
    ],
  };

  const snapshot = structuredClone(state);
  const markKey = findKey(
    state,
    (row) => row.group === "organization" && row.membership === "confirmed",
  );
  const report = explainOrganizationRemovalVersionEffects(state, markKey);

  assert.equal(report.status, "ready");
  assert.equal(report.targetKind, "organization-mark");
  assert.equal(report.targetKey, markKey);
  assert.equal(report.hypothetical, true);
  assert.equal(report.permissionInferred, false);
  assert.equal(report.permissionNotice, TRUST_VERSION_PERMISSION_NOTICE);
  assert.match(report.explanation, /unmarking organization Acme-Org/i);

  assert.deepEqual(
    report.disappearedApproved.map((entry) => ({
      scopeId: entry.scopeId,
      version: entry.version,
      operations: entry.operations,
      observationCount: entry.observationCount,
      permissionInferred: entry.permissionInferred,
    })),
    [
      {
        scopeId: "acme-org",
        version: sharedVersion,
        operations: ["download", "load", "search"],
        observationCount: 0,
        permissionInferred: false,
      },
      {
        scopeId: "ACME-ORG",
        version: orgOnlyVersion,
        operations: ["load", "unload"],
        observationCount: 0,
        permissionInferred: false,
      },
    ],
  );

  assert.deepEqual(
    report.disappearedObserved.map((entry) => ({
      scopeId: entry.scopeId,
      itemId: entry.itemId,
      version: entry.version,
      operations: entry.operations,
      observationCount: entry.observationCount,
    })),
    [
      {
        scopeId: "acme-org",
        itemId: "skill:release",
        version: sharedVersion,
        operations: ["download", "load", "search"],
        observationCount: 1,
      },
      {
        scopeId: "acme-org",
        itemId: "skill:audit",
        version: observedVersion,
        operations: ["download", "load", "search"],
        observationCount: 1,
      },
    ],
  );

  assert.ok(
    report.remaining.some(
      (entry) =>
        entry.scope === "provider" &&
        entry.label === "Acme-Org" &&
        entry.matchKind === "approved" &&
        entry.version === sharedVersion,
    ),
    "same-labelled provider approved version should remain",
  );
  assert.ok(
    report.remaining.some(
      (entry) =>
        entry.scope === "provider" &&
        entry.label === "Acme-Org" &&
        entry.matchKind === "observed" &&
        entry.version === observedVersion,
    ),
    "same-labelled provider observed version should remain",
  );
  assert.ok(
    report.remaining.some(
      (entry) =>
        entry.scope === "skill" &&
        entry.scopeId === "skill:release" &&
        entry.version === sharedVersion,
    ),
  );
  assert.ok(
    report.remaining.some(
      (entry) =>
        entry.scope === "organization" &&
        entry.scopeId === "Other-Org" &&
        entry.version === observedVersion,
    ),
  );

  for (const group of report.versions) {
    assert.equal(group.remainingUnderSameScope.length, 0);
  }
  const orgOnlyGroup = report.versions.find(
    (group) => group.version === orgOnlyVersion,
  );
  assert.ok(orgOnlyGroup);
  assert.equal(orgOnlyGroup.disappeared.length, 1);
  assert.equal(orgOnlyGroup.remainingUnderOtherScopes.length, 0);

  assert.deepEqual(
    report.recordsWithoutVersionHistory.disappeared.map((entry) => entry.label),
    ["Acme-Org"],
  );
  assert.deepEqual(
    report.recordsWithoutVersionHistory.remaining.map((entry) => entry.label),
    ["Other-Org"],
  );

  assert.deepEqual(state, snapshot);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.versions));
  assert.ok(Object.isFrozen(report.disappearedApproved));
  assert.ok(Object.isFrozen(report.disappearedObserved));
  assert.ok(Object.isFrozen(report.remaining));
  assert.ok(Object.isFrozen(report.recordsWithoutVersionHistory));
});

test("distinguishes removing one organization grant from unmarking the organization", () => {
  const sharedVersion = fp("d");
  const state = {
    grants: [
      saved(
        grant({
          scope: "organization",
          scopeId: "Acme-Org",
          operations: ["load"],
          itemId: "skill:one",
          approvedVersion: sharedVersion,
        }),
        "First org grant",
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "acme-org",
          operations: ["search", "download"],
          itemId: "skill:two",
          approvedVersion: sharedVersion,
        }),
        "Second org grant",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:acme",
          setting: "never-ask",
          operations: ["load"],
          approvedVersion: sharedVersion,
        }),
        "Acme-Org",
      ),
    ],
    organizations: [{ login: "Acme-Org", membership: "confirmed" }],
  };

  const singleGrantKey = findKey(
    state,
    (row) => row.label === "First org grant",
  );
  const singleReport = explainOrganizationRemovalVersionEffects(
    state,
    singleGrantKey,
  );

  assert.equal(singleReport.status, "ready");
  assert.equal(singleReport.targetKind, "single-grant");
  assert.match(singleReport.explanation, /single saved grant First org grant/i);
  assert.equal(singleReport.disappearedApproved.length, 1);
  assert.equal(singleReport.disappearedApproved[0].label, "First org grant");
  assert.equal(singleReport.disappearedObserved.length, 0);

  const sharedGroup = singleReport.versions[0];
  assert.equal(sharedGroup.remainingUnderSameScope.length, 1);
  assert.equal(
    sharedGroup.remainingUnderSameScope[0].label,
    "Second org grant",
  );
  assert.equal(sharedGroup.remainingUnderOtherScopes.length, 1);
  assert.equal(sharedGroup.remainingUnderOtherScopes[0].scope, "provider");

  assert.equal(singleReport.recordsWithoutVersionHistory.disappeared.length, 0);
  assert.deepEqual(
    singleReport.recordsWithoutVersionHistory.remaining.map(
      (entry) => entry.label,
    ),
    ["Acme-Org"],
  );
});

test("counts duplicate observations while keeping deduplicated lookup semantics", () => {
  const observedVersion = fp("e");
  const state = {
    grants: [
      saved(
        grant({
          scope: "organization",
          scopeId: "Acme-Org",
          operations: ["load", "search"],
          observedVersions: [
            { itemId: "skill:dup", version: observedVersion },
            { itemId: "skill:dup", version: observedVersion },
            { itemId: "skill:dup", version: observedVersion },
            { itemId: "skill:other", version: observedVersion },
          ],
        }),
        "Acme duplicated observations",
      ),
    ],
    organizations: [{ login: "Acme-Org", membership: "confirmed" }],
  };

  const markKey = findKey(
    state,
    (row) => row.group === "organization" && row.membership === "confirmed",
  );
  const report = explainOrganizationRemovalVersionEffects(state, markKey);

  assert.equal(report.disappearedObserved.length, 2);
  const dupEntry = report.disappearedObserved.find(
    (entry) => entry.itemId === "skill:dup",
  );
  const otherEntry = report.disappearedObserved.find(
    (entry) => entry.itemId === "skill:other",
  );
  assert.ok(dupEntry);
  assert.ok(otherEntry);
  assert.equal(dupEntry.observationCount, 3);
  assert.equal(otherEntry.observationCount, 1);

  const formatted = formatOrganizationRemovalVersionEffects(report);
  assert.match(formatted, /observations: 3/);
  assert.doesNotMatch(formatted, /skill:other.*observations:/);
});

test("keeps records without version history visible separately when state has no versions", () => {
  const state = {
    grants: [
      saved(
        grant({
          scope: "organization",
          scopeId: "Acme-Org",
          operations: ["search"],
        }),
        "Org search grant without version",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "github.com/acme/index",
          setting: "never-ask",
          operations: ["search"],
          observedVersions: [],
        }),
        "Source without history",
      ),
    ],
    organizations: [{ login: "Acme-Org", membership: "unchecked" }],
  };

  const markKey = findKey(
    state,
    (row) => row.group === "organization" && row.membership === "unchecked",
  );
  const report = explainOrganizationRemovalVersionEffects(state, markKey);

  assert.equal(report.status, "ready");
  assert.equal(report.targetKind, "organization-mark");
  assert.equal(report.versions.length, 0);
  assert.equal(report.disappearedApproved.length, 0);
  assert.equal(report.disappearedObserved.length, 0);
  assert.equal(report.remaining.length, 0);
  assert.deepEqual(
    report.recordsWithoutVersionHistory.disappeared
      .map((entry) => entry.label)
      .sort(),
    ["Acme-Org", "Org search grant without version"],
  );
  assert.deepEqual(
    report.recordsWithoutVersionHistory.remaining.map((entry) => entry.label),
    ["Source without history"],
  );
});

test("preserves invalid grant flag without inferring permission and sanitizes formatted output", () => {
  const version = fp("f");
  const state = {
    grants: [
      saved(
        grant({
          valid: false,
          scope: "organization",
          scopeId: "Acme-Org",
          itemId: "skill:\u202ebad",
          approvedVersion: version,
        }),
        "Invalid\u0007 org grant",
      ),
    ],
    organizations: [{ login: "Acme-Org", membership: "confirmed" }],
  };

  const markKey = findKey(
    state,
    (row) => row.group === "organization" && row.membership === "confirmed",
  );
  const report = explainOrganizationRemovalVersionEffects(state, markKey);

  assert.equal(report.disappearedApproved.length, 1);
  assert.equal(report.disappearedApproved[0].grantValid, false);
  assert.equal(report.disappearedApproved[0].permissionInferred, false);

  const formatted = formatOrganizationRemovalVersionEffects(report);
  assert.match(formatted, /invalid grant/);
  assert.ok(!formatted.includes("\u0007"));
  assert.ok(!formatted.includes("\u202e"));
  assert.ok(formatted.includes(TRUST_VERSION_PERMISSION_NOTICE));
});

test("reports not-found for missing keys and rejects blank keys or malformed state", () => {
  const missing = explainOrganizationRemovalVersionEffects(
    emptyTrustState,
    JSON.stringify(["organization", "missing-org", "membership"]),
  );
  assert.equal(missing.status, "not-found");
  assert.equal(missing.targetKind, null);
  assert.equal(missing.targetRow, null);
  assert.equal(missing.hypothetical, true);
  assert.equal(missing.permissionInferred, false);
  assert.equal(missing.versions.length, 0);
  assert.equal(missing.permissionNotice, TRUST_VERSION_PERMISSION_NOTICE);

  assert.throws(
    () => explainOrganizationRemovalVersionEffects(emptyTrustState, "   "),
    TypeError,
  );
  assert.throws(
    () => explainOrganizationRemovalVersionEffects(emptyTrustState, 42),
    TypeError,
  );
  assert.throws(
    () => explainOrganizationRemovalVersionEffects({}, "some-key"),
    TypeError,
  );
});
