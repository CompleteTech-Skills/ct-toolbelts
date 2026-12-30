import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  checkTrustState,
  listTrust,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_CANCEL_ACTION,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const SHARED_LABEL = "Acme";

function unescapeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractHiddenKeys(html) {
  const keys = [];
  const pattern = /<input type="hidden" name="key" value="([^"]*)">/g;
  for (const match of html.matchAll(pattern)) {
    keys.push(unescapeHtml(match[1]));
  }
  return keys;
}

function extractRemoveLabels(html) {
  const labels = [];
  const pattern = /aria-label="(Remove [^"]*)"/g;
  for (const match of html.matchAll(pattern)) {
    labels.push(unescapeHtml(match[1]));
  }
  return labels;
}

function createMemoryStore(initialState) {
  let current = checkTrustState(initialState);
  let reads = 0;
  let updates = 0;
  return {
    get state() {
      return current;
    },
    get reads() {
      return reads;
    },
    get updates() {
      return updates;
    },
    async read() {
      reads += 1;
      return current;
    },
    async update(change) {
      updates += 1;
      const next = checkTrustState(change(current));
      current = next;
      return current;
    },
  };
}

function buildCollisionFixture({ includeOrgGrant = false } = {}) {
  const skillGrant = {
    valid: true,
    scope: "skill",
    scopeId: "skill:acme-tool",
    setting: "one-time",
    operations: ["load"],
    itemId: "skill:acme-tool",
    approvedVersion: "1.0.0",
  };
  const beltGrant = {
    valid: true,
    scope: "belt",
    scopeId: "belt:acme-kit",
    setting: "one-time-plus-updates",
    operations: ["load"],
    itemId: "belt:acme-kit",
    approvedVersion: "2.0.0",
  };
  const providerGrant = {
    valid: true,
    scope: "provider",
    scopeId: "provider:acme-hub",
    setting: "never-ask",
    operations: ["search", "download", "load"],
    itemId: "skill:hub-item",
    approvedVersion: "3.0.0",
  };
  const sourceGrant = {
    valid: true,
    scope: "source",
    scopeId: "source:acme-index",
    setting: "one-time-plus-updates",
    operations: ["search", "load"],
    itemId: "skill:index-item",
    approvedVersion: "4.0.0",
  };
  const orgGrant = {
    valid: true,
    scope: "organization",
    scopeId: "acme-org",
    setting: "never-ask",
    operations: ["search", "download", "load"],
    itemId: "skill:org-item",
    approvedVersion: "5.0.0",
  };

  const grants = [
    {
      grant: skillGrant,
      label: SHARED_LABEL,
      savedAt: "2026-12-01T09:00:00Z",
    },
    {
      grant: beltGrant,
      label: SHARED_LABEL,
      savedAt: "2026-12-02T10:00:00Z",
    },
    {
      grant: providerGrant,
      label: SHARED_LABEL,
      savedAt: "2026-12-03T11:00:00Z",
    },
    {
      grant: sourceGrant,
      label: SHARED_LABEL,
      savedAt: "2026-12-04T12:00:00Z",
    },
  ];
  if (includeOrgGrant) {
    grants.push({
      grant: orgGrant,
      label: SHARED_LABEL,
      savedAt: "2026-12-05T13:00:00Z",
    });
  }

  return checkTrustState({
    grants,
    organizations: [{ login: "acme-org", membership: "confirmed" }],
  });
}

function lookupEvidence(state, scope, scopeId) {
  return state.grants.find(
    (entry) => entry.grant.scope === scope && entry.grant.scopeId === scopeId,
  )?.grant;
}

function evaluateLookup(state, entry) {
  const { scope, scopeId, setting, itemId, approvedVersion } = entry;
  return decideApproval({
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: approvedVersion,
    isNewItem: false,
    scan: "passed",
    evidence: lookupEvidence(state, scope, scopeId),
  });
}

test("listTrust and removal screen present identical row identities and distinguishing metadata for colliding labels", async () => {
  const fixture = buildCollisionFixture();
  const rows = listTrust(fixture);
  assert.deepEqual(
    rows.map(({ group, scopeId, savedAt, membership }) => ({
      group,
      scopeId,
      savedAt,
      membership,
    })),
    [
      {
        group: "approval",
        scopeId: "belt:acme-kit",
        savedAt: "2026-12-02T10:00:00Z",
        membership: null,
      },
      {
        group: "approval",
        scopeId: "skill:acme-tool",
        savedAt: "2026-12-01T09:00:00Z",
        membership: null,
      },
      {
        group: "provider",
        scopeId: "provider:acme-hub",
        savedAt: "2026-12-03T11:00:00Z",
        membership: null,
      },
      {
        group: "source",
        scopeId: "source:acme-index",
        savedAt: "2026-12-04T12:00:00Z",
        membership: null,
      },
      {
        group: "organization",
        scopeId: "acme-org",
        savedAt: null,
        membership: "confirmed",
      },
    ],
  );

  const store = createMemoryStore(fixture);
  const html = await createTrustRemovalScreen(store).page();

  assert.match(html, /Saved approvals/);
  assert.match(html, /Trusted providers/);
  assert.match(html, /Trusted sources/);
  assert.match(html, /Marked organizations/);

  // Hidden form keys match listTrust output exactly in order.
  assert.deepEqual(
    extractHiddenKeys(html),
    rows.map((row) => row.key),
  );

  // Screen aria-labels are all distinct despite sharing the label "Acme".
  const ariaLabels = extractRemoveLabels(html);
  assert.equal(ariaLabels.length, rows.length);
  assert.equal(new Set(ariaLabels).size, rows.length);

  for (const row of rows) {
    if (row.membership !== null) {
      assert.match(html, /acme-org/);
      assert.match(html, /marked organization \(confirmed\)/);
    } else {
      assert.ok(html.includes(row.scopeId), `missing scopeId ${row.scopeId}`);
      assert.ok(html.includes(row.savedAt), `missing savedAt ${row.savedAt}`);
      assert.ok(html.includes(row.version), `missing version ${row.version}`);
      assert.ok(html.includes(row.setting), `missing setting ${row.setting}`);
    }
  }
  assert.equal(store.updates, 0);
});

test("removing each colliding-label row independently from a fresh copy removes only that identity and drops its lookup evidence", async () => {
  const fixture = buildCollisionFixture();
  const originalRows = listTrust(fixture);
  const allGrants = fixture.grants.map((entry) => entry.grant);

  // Sanity check: before removal every grant lookup is allowed.
  for (const grant of allGrants) {
    assert.equal(evaluateLookup(fixture, grant).outcome, "allowed");
  }

  for (const target of originalRows) {
    const store = createMemoryStore(fixture);
    const screen = createTrustRemovalScreen(store);

    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [target.key],
    });
    assert.equal(store.updates, 1);
    assert.match(result.announcement ?? "", /Removed/);
    assert.ok((result.announcement ?? "").includes(target.scopeId));

    const remainingRows = listTrust(store.state);
    const expectedKeys = originalRows
      .filter((row) => row.key !== target.key)
      .map((row) => row.key);
    assert.deepEqual(
      remainingRows.map((row) => row.key),
      expectedKeys,
    );
    assert.deepEqual(extractHiddenKeys(result.main), expectedKeys);

    // Next hypothetical lookup: only the removed grant loses its evidence.
    for (const grant of allGrants) {
      const decision = evaluateLookup(store.state, grant);
      const isRemovedGrant =
        target.membership === null &&
        grant.scope ===
          (target.scopeId.startsWith("belt:")
            ? "belt"
            : target.scopeId.startsWith("skill:")
              ? "skill"
              : target.group) &&
        grant.scopeId === target.scopeId;
      assert.equal(
        decision.outcome,
        isRemovedGrant ? "approval-required" : "allowed",
        `unexpected outcome for ${grant.scopeId} after removing ${target.scopeId}`,
      );
    }

    // Marked organization presence matches whether it was the removed row.
    assert.equal(
      store.state.organizations.some((org) => org.login === "acme-org"),
      target.membership === null,
    );
  }

  // Original fixture was never mutated.
  assert.equal(listTrust(fixture).length, originalRows.length);
});

test("reordered entries produce identical listTrust output, rendered HTML, and independent removal results", async () => {
  const original = buildCollisionFixture();
  const reordered = checkTrustState({
    grants: [
      original.grants[3],
      original.grants[1],
      original.grants[0],
      original.grants[2],
    ],
    organizations: [...original.organizations],
  });

  const originalRows = listTrust(original);
  const reorderedRows = listTrust(reordered);
  assert.deepEqual(reorderedRows, originalRows);

  const originalHtml = await createTrustRemovalScreen(
    createMemoryStore(original),
  ).page();
  const reorderedHtml = await createTrustRemovalScreen(
    createMemoryStore(reordered),
  ).page();
  assert.equal(reorderedHtml, originalHtml);

  for (const target of reorderedRows) {
    const store = createMemoryStore(reordered);
    const screen = createTrustRemovalScreen(store);
    await screen.actions[TRUST_REMOVE_ACTION]({ key: [target.key] });
    assert.deepEqual(
      listTrust(store.state).map((row) => row.key),
      originalRows.filter((row) => row.key !== target.key).map((r) => r.key),
    );
  }
});

test("cancelling and refreshing the review leave all colliding entries and lookup evidence intact", async () => {
  const fixture = buildCollisionFixture();
  const originalRows = listTrust(fixture);
  const store = createMemoryStore(fixture);
  const screen = createTrustRemovalScreen(store);

  const refreshed = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.equal(refreshed.announcement, "List refreshed.");
  assert.deepEqual(
    extractHiddenKeys(refreshed.main),
    originalRows.map((row) => row.key),
  );

  const cancelled = await screen.actions[TRUST_CANCEL_ACTION]({});
  assert.equal(cancelled.announcement, "No changes made.");
  assert.equal(cancelled.main, "No changes made.");
  assert.equal(store.updates, 0);

  const afterHtml = await screen.page();
  assert.deepEqual(
    extractHiddenKeys(afterHtml),
    originalRows.map((row) => row.key),
  );
  for (const { grant } of fixture.grants) {
    assert.equal(evaluateLookup(store.state, grant).outcome, "allowed");
  }
});

test("agent removal refusal and malformed removal actions have no side effects on colliding entries", async () => {
  const fixture = buildCollisionFixture();
  const rows = listTrust(fixture);

  for (const row of rows) {
    const refused = removeTrust(fixture, row.key, "agent");
    assert.equal(refused.status, "refused");
    assert.equal(refused.state, fixture);
  }

  const store = createMemoryStore(fixture);
  const screen = createTrustRemovalScreen(store);
  const missing = await screen.actions[TRUST_REMOVE_ACTION]({});
  assert.match(missing.main, /Choose one saved entry/);
  const ambiguous = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [rows[0].key, rows[1].key],
  });
  assert.match(ambiguous.main, /Choose one saved entry/);
  assert.equal(store.updates, 0);
  assert.deepEqual(listTrust(store.state), rows);
});

test("marked organization grant removal differs from membership removal when both share the label", async () => {
  const fixture = buildCollisionFixture({ includeOrgGrant: true });
  const rows = listTrust(fixture);
  const orgGrantRow = rows.find(
    (row) => row.group === "organization" && row.membership === null,
  );
  const membershipRow = rows.find((row) => row.membership === "confirmed");
  assert.ok(orgGrantRow);
  assert.ok(membershipRow);
  assert.notEqual(orgGrantRow.key, membershipRow.key);

  // Removing only the org grant leaves the marked organization and all other grants.
  const grantStore = createMemoryStore(fixture);
  await createTrustRemovalScreen(grantStore).actions[TRUST_REMOVE_ACTION]({
    key: [orgGrantRow.key],
  });
  assert.equal(grantStore.state.organizations.length, 1);
  assert.equal(
    evaluateLookup(
      grantStore.state,
      fixture.grants.find((e) => e.grant.scope === "organization").grant,
    ).outcome,
    "approval-required",
  );
  for (const { grant } of fixture.grants.filter(
    (e) => e.grant.scope !== "organization",
  )) {
    assert.equal(evaluateLookup(grantStore.state, grant).outcome, "allowed");
  }

  // Removing the marked organization membership removes its org grant too,
  // while leaving the same-label skill, belt, provider, and source grants.
  const orgStore = createMemoryStore(fixture);
  await createTrustRemovalScreen(orgStore).actions[TRUST_REMOVE_ACTION]({
    key: [membershipRow.key],
  });
  assert.deepEqual(orgStore.state.organizations, []);
  assert.equal(
    evaluateLookup(
      orgStore.state,
      fixture.grants.find((e) => e.grant.scope === "organization").grant,
    ).outcome,
    "approval-required",
  );
  for (const { grant } of fixture.grants.filter(
    (e) => e.grant.scope !== "organization",
  )) {
    assert.equal(evaluateLookup(orgStore.state, grant).outcome, "allowed");
  }
});
