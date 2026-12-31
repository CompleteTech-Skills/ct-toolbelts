import test from "node:test";
import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSettingsFile } from "../packages/core/src/settings-file.ts";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import {
  createTrustRemovalScreen,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const savedAt = "2026-12-30T00:00:00Z";

function savedGrant(scope, scopeId, label, overrides = {}) {
  return {
    grant: {
      valid: true,
      scope,
      scopeId,
      setting: "never-ask",
      operations: ["load"],
      itemId: `item:${scopeId}`,
      approvedVersion: "v1",
      ...overrides,
    },
    label,
    savedAt,
  };
}

function createMemoryFiles() {
  const contents = new Map();
  const locks = new Map();
  let replaceCount = 0;

  return {
    get replaceCount() {
      return replaceCount;
    },
    files: {
      async read(path) {
        return contents.get(path) ?? null;
      },
      async replace(path, text) {
        replaceCount += 1;
        contents.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

async function createInMemoryStore(initial) {
  const dir = await realpath(tmpdir());
  const path = join(dir, "ct-trust-stale-membership-synthetic.json");
  const backend = createMemoryFiles();
  const store = openSettingsFile({
    path,
    files: backend.files,
    check: checkTrustState,
    empty: emptyTrustState,
  });
  await store.update(() => checkTrustState(initial));
  return { store, backend };
}

function baseState() {
  return {
    grants: [
      savedGrant("organization", "Acme", "Acme Org One-Time", {
        setting: "one-time",
        itemId: "skill:acme-one",
        approvedVersion: "v1",
      }),
      savedGrant("organization", "acme", "Acme Org Updates", {
        setting: "one-time-plus-updates",
        itemId: "skill:acme-two",
        approvedVersion: "v2",
      }),
      savedGrant("organization", "ACME", "Acme Org Never-Ask", {
        setting: "never-ask",
        operations: ["search", "download", "load"],
        itemId: "skill:acme-three",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:acme-three", version: "v1" }],
      }),
      savedGrant("provider", "acme", "Provider Named Acme", {
        setting: "never-ask",
        itemId: "skill:provider-acme",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:provider-acme", version: "v1" }],
      }),
      savedGrant("provider", "provider:acme", "Provider Prefix Acme", {
        setting: "never-ask",
        itemId: "skill:provider-prefix",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:provider-prefix", version: "v1" }],
      }),
      savedGrant("provider", "acme-labs", "Provider Acme Labs", {
        setting: "never-ask",
        itemId: "skill:provider-labs",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:provider-labs", version: "v1" }],
      }),
      savedGrant("organization", "acme-labs", "Other Org Acme Labs", {
        setting: "never-ask",
        itemId: "skill:labs-item",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:labs-item", version: "v1" }],
      }),
      savedGrant("organization", "other-org", "Other Org Grant", {
        setting: "one-time",
        itemId: "skill:other-item",
        approvedVersion: "v1",
      }),
      savedGrant("skill", "skill:keep", "Keep Skill", {
        setting: "one-time",
        itemId: "skill:keep",
        approvedVersion: "v1",
      }),
    ],
    organizations: [
      { login: "acme", membership: "confirmed" },
      { login: "acme-labs", membership: "confirmed" },
      { login: "other-org", membership: "unchecked" },
    ],
  };
}

function decisionFor(state, scope, scopeId, itemId, setting, version = "v1") {
  const evidence = state.grants.find(
    ({ grant }) =>
      grant.scope === scope &&
      grant.scopeId === scopeId &&
      grant.setting === setting &&
      (grant.itemId === itemId || setting === "never-ask"),
  )?.grant;
  return decideApproval({
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: "passed",
    evidence,
  });
}

function assertRetainedEvidence(state, html) {
  const rows = listTrust(state);
  const retainedLabels = [
    "Provider Named Acme",
    "Provider Prefix Acme",
    "Provider Acme Labs",
    "Other Org Acme Labs",
    "Other Org Grant",
    "Keep Skill",
  ];
  for (const label of retainedLabels) {
    assert.ok(
      rows.some((row) => row.label === label),
      `Expected retained row "${label}"`,
    );
    assert.match(html, new RegExp(label));
  }
  assert.ok(
    rows.some(
      (row) => row.group === "organization" && row.scopeId === "acme-labs",
    ),
  );
  assert.ok(
    rows.some(
      (row) => row.group === "organization" && row.scopeId === "other-org",
    ),
  );

  // Removed organization grants must all be absent.
  assert.ok(
    !state.organizations.some(
      (organization) => organization.login.toLowerCase() === "acme",
    ),
  );
  assert.ok(
    !state.grants.some(
      ({ grant }) =>
        grant.scope === "organization" &&
        grant.scopeId.toLowerCase() === "acme",
    ),
  );
  assert.doesNotMatch(html, /Acme Org One-Time/);
  assert.doesNotMatch(html, /Acme Org Updates/);
  assert.doesNotMatch(html, /Acme Org Never-Ask/);

  // Simulated decisions for removed org grants require human approval.
  assert.equal(
    decisionFor(state, "organization", "Acme", "skill:acme-one", "one-time")
      .outcome,
    "approval-required",
  );
  assert.equal(
    decisionFor(
      state,
      "organization",
      "acme",
      "skill:acme-two",
      "one-time-plus-updates",
      "v2",
    ).outcome,
    "approval-required",
  );
  assert.equal(
    decisionFor(state, "organization", "ACME", "skill:acme-three", "never-ask")
      .outcome,
    "approval-required",
  );

  // Similarly named providers and other organizations retain allowed decisions.
  assert.equal(
    decisionFor(state, "provider", "acme", "skill:provider-acme", "never-ask")
      .outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(
      state,
      "provider",
      "provider:acme",
      "skill:provider-prefix",
      "never-ask",
    ).outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(
      state,
      "provider",
      "acme-labs",
      "skill:provider-labs",
      "never-ask",
    ).outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(
      state,
      "organization",
      "acme-labs",
      "skill:labs-item",
      "never-ask",
    ).outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(
      state,
      "organization",
      "other-org",
      "skill:other-item",
      "one-time",
    ).outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(state, "skill", "skill:keep", "skill:keep", "one-time").outcome,
    "allowed",
  );

  // Trust-level helper also keeps similarly named provider evidence intact.
  const providerGrants = state.grants.map(({ grant }) => grant);
  assert.equal(
    decideByTrust(
      {
        itemId: "skill:provider-acme",
        version: "v1",
        operation: "load",
        isNewItem: false,
        scan: "passed",
        source: null,
        publisher: { status: "official", providerId: "acme" },
        commitOnDefaultBranch: true,
      },
      providerGrants,
    )?.outcome,
    "allowed",
  );
}

test("stale second screen reports missing child row after first screen removes marked organization", async () => {
  const { store, backend } = await createInMemoryStore(baseState());
  const firstScreen = createTrustRemovalScreen(store);
  const secondScreen = createTrustRemovalScreen(store);

  const firstHtml = await firstScreen.page();
  const secondHtml = await secondScreen.page();
  assert.match(firstHtml, /Acme Org One-Time/);
  assert.match(secondHtml, /Acme Org Updates/);

  const initialRows = listTrust(await store.read());
  const membershipRow = initialRows.find(
    (row) =>
      row.group === "organization" &&
      row.scopeId === "acme" &&
      row.membership === "confirmed",
  );
  const childRows = initialRows.filter(
    (row) =>
      row.group === "organization" &&
      row.membership === null &&
      row.scopeId.toLowerCase() === "acme",
  );
  assert.ok(membershipRow);
  assert.equal(childRows.length, 3);

  // Confirm baseline simulated decisions before removal.
  const beforeState = await store.read();
  assert.equal(
    decisionFor(
      beforeState,
      "organization",
      "Acme",
      "skill:acme-one",
      "one-time",
    ).outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(
      beforeState,
      "organization",
      "ACME",
      "skill:acme-three",
      "never-ask",
    ).outcome,
    "allowed",
  );

  // First screen removes the marked organization and all its child grants.
  const removed = await firstScreen.actions[TRUST_REMOVE_ACTION]({
    key: [membershipRow.key],
  });
  assert.match(removed.announcement ?? "", /Removed/);
  const writesAfterRemoval = backend.replaceCount;

  // Second screen submits an old child row from its stale view.
  const staleSubmit = await secondScreen.actions[TRUST_REMOVE_ACTION]({
    key: [childRows[0].key],
  });
  assert.match(staleSubmit.announcement ?? "", /no longer present/i);
  assert.match(staleSubmit.main, /no longer present/i);
  assert.equal(backend.replaceCount, writesAfterRemoval);

  // Submitting another stale child row also refuses without writing.
  const secondStaleSubmit = await secondScreen.actions[TRUST_REMOVE_ACTION]({
    key: [childRows[1].key],
  });
  assert.match(secondStaleSubmit.announcement ?? "", /no longer present/i);
  assert.equal(backend.replaceCount, writesAfterRemoval);

  // Refresh second screen and inspect state and next simulated decisions.
  const refreshed = await secondScreen.actions[TRUST_REFRESH_ACTION]({});
  assert.equal(refreshed.announcement, "List refreshed.");
  assert.equal(backend.replaceCount, writesAfterRemoval);

  const afterState = await store.read();
  assertRetainedEvidence(afterState, refreshed.main);
});

test("stale child submission after intervening unrelated edit preserves the unrelated edit", async () => {
  const { store, backend } = await createInMemoryStore(baseState());
  const firstScreen = createTrustRemovalScreen(store);
  const secondScreen = createTrustRemovalScreen(store);

  await firstScreen.page();
  await secondScreen.page();

  const initialRows = listTrust(await store.read());
  const membershipRow = initialRows.find(
    (row) =>
      row.group === "organization" &&
      row.scopeId === "acme" &&
      row.membership === "confirmed",
  );
  const childRow = initialRows.find(
    (row) =>
      row.group === "organization" &&
      row.membership === null &&
      row.scopeId === "acme",
  );
  assert.ok(membershipRow);
  assert.ok(childRow);

  const removed = await firstScreen.actions[TRUST_REMOVE_ACTION]({
    key: [membershipRow.key],
  });
  assert.match(removed.announcement ?? "", /Removed/);

  // Intervening unrelated edit adds a new skill grant.
  const unrelatedGrant = savedGrant(
    "skill",
    "skill:intervening",
    "Intervening Skill",
    {
      setting: "one-time",
      itemId: "skill:intervening",
      approvedVersion: "v1",
    },
  );
  await store.update((current) => ({
    ...current,
    grants: [...current.grants, unrelatedGrant],
  }));
  const writesBeforeStale = backend.replaceCount;

  // Stale submit reports missing entry and does not write or revert the edit.
  const staleSubmit = await secondScreen.actions[TRUST_REMOVE_ACTION]({
    key: [childRow.key],
  });
  assert.match(staleSubmit.announcement ?? "", /no longer present/i);
  assert.match(staleSubmit.main, /Intervening Skill/);
  assert.equal(backend.replaceCount, writesBeforeStale);

  const refreshed = await secondScreen.actions[TRUST_REFRESH_ACTION]({});
  assert.equal(refreshed.announcement, "List refreshed.");
  assert.match(refreshed.main, /Intervening Skill/);
  assert.equal(backend.replaceCount, writesBeforeStale);

  const afterState = await store.read();
  assertRetainedEvidence(afterState, refreshed.main);
  assert.equal(
    decisionFor(
      afterState,
      "skill",
      "skill:intervening",
      "skill:intervening",
      "one-time",
    ).outcome,
    "allowed",
  );
});

test("reversed operation ordering removes child first, then membership, with stale views and unrelated edit", async () => {
  const { store, backend } = await createInMemoryStore(baseState());
  const firstScreen = createTrustRemovalScreen(store);
  const secondScreen = createTrustRemovalScreen(store);

  await firstScreen.page();
  await secondScreen.page();

  const initialRows = listTrust(await store.read());
  const membershipRow = initialRows.find(
    (row) =>
      row.group === "organization" &&
      row.scopeId === "acme" &&
      row.membership === "confirmed",
  );
  const childRows = initialRows.filter(
    (row) =>
      row.group === "organization" &&
      row.membership === null &&
      row.scopeId.toLowerCase() === "acme",
  );
  assert.ok(membershipRow);
  assert.equal(childRows.length, 3);

  // Step 1: Second screen removes one child row first.
  const childRemoved = await secondScreen.actions[TRUST_REMOVE_ACTION]({
    key: [childRows[0].key],
  });
  assert.match(childRemoved.announcement ?? "", /Removed/);

  // Intervening unrelated edit happens between child removal and membership removal.
  const unrelatedGrant = savedGrant(
    "skill",
    "skill:between",
    "Between Edit Skill",
    {
      setting: "one-time",
      itemId: "skill:between",
      approvedVersion: "v1",
    },
  );
  await store.update((current) => ({
    ...current,
    grants: [...current.grants, unrelatedGrant],
  }));

  // Membership and other child rows still exist and retain decisions.
  const midState = await store.read();
  assert.ok(
    midState.organizations.some(
      (organization) => organization.login.toLowerCase() === "acme",
    ),
  );
  assert.equal(
    decisionFor(midState, "organization", "Acme", "skill:acme-one", "one-time")
      .outcome,
    "allowed",
  );
  assert.equal(
    decisionFor(midState, "skill", "skill:between", "skill:between", "one-time")
      .outcome,
    "allowed",
  );

  // Step 2: First screen submits the already-removed child row -> missing entry, no write.
  const writesBeforeFirstStale = backend.replaceCount;
  const staleChildFirst = await firstScreen.actions[TRUST_REMOVE_ACTION]({
    key: [childRows[0].key],
  });
  assert.match(staleChildFirst.announcement ?? "", /no longer present/i);
  assert.equal(backend.replaceCount, writesBeforeFirstStale);
  assert.match(staleChildFirst.main, /Between Edit Skill/);

  // Step 3: First screen removes the marked organization membership row.
  const membershipRemoved = await firstScreen.actions[TRUST_REMOVE_ACTION]({
    key: [membershipRow.key],
  });
  assert.match(membershipRemoved.announcement ?? "", /Removed/);
  const writesAfterMembership = backend.replaceCount;

  // Step 4: Second screen submits another old child row from its stale view -> missing entry.
  const staleChildSecond = await secondScreen.actions[TRUST_REMOVE_ACTION]({
    key: [childRows[1].key],
  });
  assert.match(staleChildSecond.announcement ?? "", /no longer present/i);
  assert.equal(backend.replaceCount, writesAfterMembership);

  // Step 5: Refresh and inspect next simulated decisions.
  const refreshed = await secondScreen.actions[TRUST_REFRESH_ACTION]({});
  assert.equal(refreshed.announcement, "List refreshed.");
  assert.match(refreshed.main, /Between Edit Skill/);
  assert.equal(backend.replaceCount, writesAfterMembership);

  const afterState = await store.read();
  assertRetainedEvidence(afterState, refreshed.main);
  assert.equal(
    decisionFor(
      afterState,
      "skill",
      "skill:between",
      "skill:between",
      "one-time",
    ).outcome,
    "allowed",
  );
});
