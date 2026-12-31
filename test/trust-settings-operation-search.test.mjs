import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  buildTrustOperationSearch,
  classifyTrustSearchEntry,
  createTrustOperationSearchScreen,
  renderTrustOperationSearch,
  TRUST_SEARCH_APPLY_ACTION,
  TRUST_SEARCH_CANCEL_ACTION,
  TRUST_SEARCH_CLEAR_ACTION,
  TRUST_SEARCH_OPEN_REMOVAL_ACTION,
  TRUST_SEARCH_OPERATIONS,
  TRUST_SEARCH_REFRESH_ACTION,
  TRUST_SEARCH_SELECT_ACTION,
  TRUST_SEARCH_STEP_ACTION,
} from "../packages/picker/src/trust-settings-operation-search.ts";
import { createTrustRemovalScreen } from "../packages/picker/src/trust-removal-screen.ts";
import { startPicker } from "../packages/picker/src/picker-server.ts";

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
  for (const key of Object.keys(result)) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
};

const saved = (g, label = g.scopeId, savedAt = "2026-06-01T12:00:00Z") => ({
  grant: g,
  label,
  savedAt,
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

function buildMixedFixture() {
  return checkTrustState({
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:formatter",
          itemId: "skill:formatter",
          approvedVersion: "1.0.0",
          operations: ["load"],
        }),
        "Formatter",
        "2026-01-10T09:00:00Z",
      ),
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:formatter",
          itemId: "skill:formatter",
          approvedVersion: "2.0.0",
          operations: ["load", "unload"],
        }),
        "Formatter",
        "2026-02-10T09:00:00Z",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:shared-hub",
          itemId: undefined,
          approvedVersion: undefined,
          setting: "never-ask",
          operations: ["search", "download"],
        }),
        "Shared Hub",
        "2026-03-01T10:00:00Z",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:shared-hub",
          itemId: undefined,
          approvedVersion: undefined,
          setting: "one-time-plus-updates",
          operations: ["search"],
        }),
        "Shared Hub",
        "2026-03-02T10:00:00Z",
      ),
      saved(
        grant({
          scope: "belt",
          scopeId: "belt:web-check",
          itemId: "belt:web-check",
          approvedVersion: "3.1.0",
          setting: "one-time-plus-updates",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:link-audit", version: "0.4.2" }],
        }),
        "Web Check Belt",
        "2026-04-01T11:00:00Z",
      ),
    ],
    organizations: [
      { login: "acme-org", membership: "confirmed" },
      { login: "pending-org", membership: "unchecked" },
    ],
  });
}

test("unfiltered view accounts for every saved entry from listTrust with counts", () => {
  const state = buildMixedFixture();
  const expectedRows = listTrust(state);
  const model = buildTrustOperationSearch(state);

  assert.equal(model.filters.isFiltered, false);
  assert.equal(model.filters.query, "");
  assert.equal(model.filters.operation, "all");
  assert.equal(model.counts.total, expectedRows.length);
  assert.equal(model.counts.matching, expectedRows.length);
  assert.equal(model.counts.totalGrants, 5);
  assert.equal(model.counts.grants, 5);
  assert.equal(model.counts.totalOrganizationMarkings, 2);
  assert.equal(model.counts.organizationMarkings, 2);

  assert.deepEqual(
    new Set(model.matchingEntries.map((entry) => entry.row.key)),
    new Set(expectedRows.map((row) => row.key)),
  );
  assert.equal(
    new Set(model.matchingEntries.map((entry) => entry.row.key)).size,
    expectedRows.length,
  );

  const view = renderTrustOperationSearch(model);
  const html = JSON.stringify(view);
  assert.match(html, /Active filters: none \(showing all settings\)\./);
  assert.match(
    html,
    /Showing 7 of 7 saved entries \(5 of 5 grants, 2 of 2 organization markings\)\./,
  );
  assert.match(html, /Show all settings/);
  assert.doesNotMatch(html, /trust-remove|removeTrust|value="agent"/i);
});

test("keeps exact distinct row keys for multiple versions and same-label provider and source entries", () => {
  const state = buildMixedFixture();
  const model = buildTrustOperationSearch(state, { query: "Formatter" });

  assert.equal(model.counts.matching, 2);
  assert.equal(model.counts.grants, 2);
  assert.equal(model.counts.organizationMarkings, 0);
  assert.deepEqual(
    model.matchingEntries.map((entry) => entry.row.version).sort(),
    ["1.0.0", "2.0.0"],
  );
  assert.equal(
    new Set(model.matchingEntries.map((entry) => entry.row.key)).size,
    2,
  );

  // Version-specific query narrows to a single version.
  const v2 = buildTrustOperationSearch(state, { query: "2.0.0" });
  assert.equal(v2.counts.matching, 1);
  assert.equal(v2.matchingEntries[0].row.version, "2.0.0");
  assert.deepEqual(v2.matchingEntries[0].operations, ["load", "unload"]);

  // Same-label provider and source entries stay distinct by key, group, scope, and operations.
  const shared = buildTrustOperationSearch(state, { query: "Shared Hub" });
  assert.equal(shared.counts.matching, 2);
  assert.equal(
    new Set(shared.matchingEntries.map((entry) => entry.row.key)).size,
    2,
  );
  const byGroup = new Map(
    shared.matchingEntries.map((entry) => [entry.row.group, entry]),
  );
  assert.equal(byGroup.get("provider")?.scope, "provider");
  assert.deepEqual(byGroup.get("provider")?.operations, ["download", "search"]);
  assert.equal(byGroup.get("source")?.scope, "source");
  assert.deepEqual(byGroup.get("source")?.operations, ["search"]);

  // Filtering by download keeps only the provider entry.
  const sharedDownload = buildTrustOperationSearch(state, {
    query: "Shared Hub",
    operation: "download",
  });
  assert.equal(sharedDownload.counts.matching, 1);
  assert.equal(sharedDownload.matchingEntries[0].row.group, "provider");
  assert.equal(
    sharedDownload.matchingEntries[0].row.scopeId,
    "provider:shared-hub",
  );
});

test("distinguishes unchecked organization markings from grants with explicit operations", () => {
  const state = buildMixedFixture();
  const model = buildTrustOperationSearch(state);

  const pendingOrg = model.allEntries.find(
    (entry) => entry.row.scopeId === "pending-org",
  );
  assert.ok(pendingOrg);
  assert.equal(pendingOrg.kind, "organization-marking");
  assert.equal(pendingOrg.row.membership, "unchecked");
  assert.deepEqual(pendingOrg.operations, []);

  const view = renderTrustOperationSearch(model);
  const html = JSON.stringify(view);
  assert.match(html, /organization marking \(unchecked\)/);
  assert.match(html, /organization marking \(confirmed\)/);
  assert.match(html, /no explicit operations/);
  assert.match(html, /operations: download, search/);
  assert.match(html, /operations: load, unload/);

  // Every explicit operation filter excludes organization markings.
  for (const op of TRUST_SEARCH_OPERATIONS) {
    const filtered = buildTrustOperationSearch(state, { operation: op });
    assert.equal(filtered.counts.organizationMarkings, 0);
    assert.ok(
      filtered.matchingEntries.every(
        (entry) => entry.kind === "grant" && entry.operations.includes(op),
      ),
    );
  }

  // Text query still locates the unchecked organization.
  const orgSearch = buildTrustOperationSearch(state, { query: "unchecked" });
  assert.equal(orgSearch.counts.matching, 1);
  assert.equal(orgSearch.counts.organizationMarkings, 1);
  assert.equal(orgSearch.matchingEntries[0].row.scopeId, "pending-org");

  // Search also matches observed version itemId/version.
  const obsSearch = buildTrustOperationSearch(state, { query: "link-audit" });
  assert.equal(obsSearch.counts.matching, 1);
  assert.equal(obsSearch.matchingEntries[0].row.scopeId, "belt:web-check");

  // Fallback classification still parses canonical keys when matchedGrants is omitted.
  const providerRow = listTrust(state).find(
    (row) => row.scopeId === "provider:shared-hub",
  );
  assert.ok(providerRow);
  const classified = classifyTrustSearchEntry(providerRow);
  assert.equal(classified.kind, "grant");
  assert.deepEqual(classified.operations, ["download", "search"]);
});

test("screen filters, shows active filters and counts, clears back to all settings, and navigates", async () => {
  const state = buildMixedFixture();
  const rows = listTrust(state);
  const sourceKey = rows.find((row) => row.scopeId === "source:shared-hub").key;
  const providerKey = rows.find(
    (row) => row.scopeId === "provider:shared-hub",
  ).key;

  const reader = memoryReader(state);
  const opened = [];
  const screen = createTrustOperationSearchScreen(reader, {
    onOpenRemoval: async (selectedKey) => {
      opened.push(selectedKey);
      const removalScreen = createTrustRemovalScreen({
        read: () => reader.read(),
        update: async () => {
          throw new Error("should not update from search test");
        },
      });
      return {
        title: "Review approvals and trust",
        main: await removalScreen.page(),
        announcement:
          selectedKey === null
            ? "Opened removal screen."
            : `Opened removal screen for ${selectedKey}.`,
      };
    },
  });

  const initialHtml = await screen.page();
  assert.match(initialHtml, /Search approvals and trust settings/);
  assert.match(initialHtml, /Active filters: none \(showing all settings\)\./);
  assert.match(initialHtml, /Showing 7 of 7 saved entries/);

  // Invalid operation filter is rejected without changing results.
  const badFilter = await screen.actions[TRUST_SEARCH_APPLY_ACTION]({
    query: ["Shared Hub"],
    operation: ["delete-everything"],
  });
  assert.match(badFilter.announcement ?? "", /Choose all operations/i);
  assert.match(badFilter.main, /Showing 7 of 7 saved entries/);

  // Apply text + operation filter.
  const filtered = await screen.actions[TRUST_SEARCH_APPLY_ACTION]({
    query: ["Shared Hub"],
    operation: ["search"],
  });
  assert.match(
    filtered.main,
    /Active filters: item or scope text &quot;Shared Hub&quot;, operation &quot;search&quot;\./,
  );
  assert.match(
    filtered.main,
    /Showing 2 of 7 saved entries \(2 of 5 grants, 0 of 2 organization markings\)\./,
  );
  assert.match(filtered.main, /provider:shared-hub/);
  assert.match(filtered.main, /source:shared-hub/);
  assert.doesNotMatch(filtered.main, /pending-org/);

  // Select and step between matches.
  const selected = await screen.actions[TRUST_SEARCH_SELECT_ACTION]({
    key: [providerKey],
  });
  assert.match(selected.main, /Selected record/);
  assert.match(selected.main, /Match 1 of 2/);

  const stepped = await screen.actions[TRUST_SEARCH_STEP_ACTION]({
    direction: ["next"],
  });
  assert.match(stepped.main, /Match 2 of 2/);
  assert.match(stepped.main, /source:shared-hub/);

  const pastEnd = await screen.actions[TRUST_SEARCH_STEP_ACTION]({
    direction: ["next"],
  });
  assert.match(pastEnd.announcement ?? "", /last match/i);

  // Open existing removal screen with the currently selected key.
  const handoff = await screen.actions[TRUST_SEARCH_OPEN_REMOVAL_ACTION]({
    key: [sourceKey],
  });
  assert.deepEqual(opened, [sourceKey]);
  assert.match(handoff.main, /Review approvals and trust/);

  // Reject stale/unknown key when opening removal screen.
  const missingOpen = await screen.actions[TRUST_SEARCH_OPEN_REMOVAL_ACTION]({
    key: ["does-not-exist"],
  });
  assert.match(missingOpen.announcement ?? "", /no longer present/i);
  assert.deepEqual(opened, [sourceKey]);

  // Clear filters returns to all 7 entries.
  const cleared = await screen.actions[TRUST_SEARCH_CLEAR_ACTION]({});
  assert.match(cleared.main, /Active filters: none \(showing all settings\)\./);
  assert.match(cleared.main, /Showing 7 of 7 saved entries/);
  assert.match(cleared.main, /pending-org/);

  // Cancel makes no changes.
  const cancelled = await screen.actions[TRUST_SEARCH_CANCEL_ACTION]({});
  assert.match(cancelled.main, /No changes made/);
});

test("refresh after a fixture removal updates counts and clears removed selection", async () => {
  const initial = buildMixedFixture();
  const rows = listTrust(initial);
  const v2Key = rows.find(
    (row) => row.scopeId === "skill:formatter" && row.version === "2.0.0",
  ).key;
  const v1Key = rows.find(
    (row) => row.scopeId === "skill:formatter" && row.version === "1.0.0",
  ).key;

  const reader = memoryReader(initial);
  const screen = createTrustOperationSearchScreen(reader);
  await screen.page();

  await screen.actions[TRUST_SEARCH_SELECT_ACTION]({ key: [v2Key] });

  // Remove the selected entry via removeTrust in the fixture.
  const removed = removeTrust(initial, v2Key, "user");
  assert.equal(removed.status, "removed");
  reader.set(removed.state);

  const refreshed = await screen.actions[TRUST_SEARCH_REFRESH_ACTION]({});
  assert.match(refreshed.announcement ?? "", /no longer present/i);
  assert.match(refreshed.main, /Showing 6 of 6 saved entries/);
  assert.doesNotMatch(refreshed.main, /2\.0\.0/);
  assert.match(refreshed.main, /1\.0\.0/);

  // Remaining version is still selectable; removed version is gone.
  const selectV1 = await screen.actions[TRUST_SEARCH_SELECT_ACTION]({
    key: [v1Key],
  });
  assert.match(selectV1.main, /1\.0\.0/);

  const selectV2 = await screen.actions[TRUST_SEARCH_SELECT_ACTION]({
    key: [v2Key],
  });
  assert.match(selectV2.announcement ?? "", /not in the current results/i);
});

test("handles empty state, read failures, and invalid construction without side effects", async () => {
  const emptyScreen = createTrustOperationSearchScreen(
    memoryReader(emptyTrustState),
  );
  const emptyHtml = await emptyScreen.page();
  assert.match(emptyHtml, /Showing 0 of 0 saved entries/);
  assert.match(emptyHtml, /No saved approvals\./);

  const reader = memoryReader(buildMixedFixture());
  const screen = createTrustOperationSearchScreen(reader);
  assert.match(await screen.page(), /skill:formatter/);

  reader.set(new Error("read failed"));
  const refreshed = await screen.actions[TRUST_SEARCH_REFRESH_ACTION]({});
  assert.match(
    refreshed.announcement ?? "",
    /Current settings could not be read/,
  );

  const applyAfterError = await screen.actions[TRUST_SEARCH_APPLY_ACTION]({
    query: ["formatter"],
    operation: ["load"],
  });
  assert.match(
    applyAfterError.announcement ?? "",
    /Current settings could not be read/,
  );
  assert.doesNotMatch(applyAfterError.main, /skill:formatter/);

  assert.throws(() => createTrustOperationSearchScreen(null), TypeError);
  assert.throws(
    () =>
      createTrustOperationSearchScreen(memoryReader(emptyTrustState), {
        onOpenRemoval: "nope",
      }),
    TypeError,
  );
});

test("serves read-only search safely over startPicker and strips unsafe control characters", async () => {
  const state = checkTrustState({
    grants: [
      saved(
        grant({
          scopeId: "skill:http",
          itemId: "skill:http",
          approvedVersion: "1.2.3",
          operations: ["load"],
        }),
        "HTTP\u0007Skill",
        "2026-07-01T12:00:00Z",
      ),
    ],
    organizations: [{ login: "http-org", membership: "unchecked" }],
  });

  for (const query of ["HTTPSkill", "HTTP\u0007Skill", "httpskill"]) {
    const matches = buildTrustOperationSearch(state, { query });
    assert.equal(matches.counts.matching, 1, `query ${JSON.stringify(query)}`);
    assert.equal(matches.matchingEntries[0].row.label, "HTTP\u0007Skill");
  }

  const controller = new AbortController();
  const picker = await startPicker(
    createTrustOperationSearchScreen(memoryReader(state)),
    { sessionEnded: controller.signal },
  );
  try {
    const launch = await fetch(picker.url, { redirect: "manual" });
    assert.equal(launch.status, 303);
    const cookie = launch.headers.get("set-cookie").split(";")[0];
    const origin = new URL(picker.url).origin;

    const page = await fetch(`${origin}/`, { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /HTTPSkill/);
    assert.doesNotMatch(html, /\u0007/);
    assert.doesNotMatch(html, /trust-remove/);

    const post = await fetch(`${origin}/action`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        action: TRUST_SEARCH_APPLY_ACTION,
        query: "http",
        operation: "load",
      }),
    });
    assert.equal(post.status, 200);
    const update = await post.json();
    assert.match(update.main, /Showing 1 of 2 saved entries/);
    assert.match(update.main, /0 of 1 organization markings/);

    const openDefault = await fetch(`${origin}/action`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        action: TRUST_SEARCH_OPEN_REMOVAL_ACTION,
      }),
    });
    assert.equal(openDefault.status, 200);
    const openUpdate = await openDefault.json();
    assert.match(openUpdate.announcement ?? "", /No changes were made here/i);
  } finally {
    controller.abort();
    await picker.close();
  }
});
