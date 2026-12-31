import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_CANCEL_ACTION,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const GROUPS = [
  ["approval", "Saved approvals", "No saved approvals."],
  ["provider", "Trusted providers", "No trusted providers."],
  ["source", "Trusted sources", "No trusted sources."],
  ["organization", "Marked organizations", "No marked organizations."],
];

function unescapeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function renderedKeys(html) {
  return [
    ...html.matchAll(/<input type="hidden" name="key" value="([^"]*)">/g),
  ].map((match) => unescapeHtml(match[1]));
}

function memoryStore(initial) {
  let state = checkTrustState(initial);
  let updates = 0;
  return {
    get state() {
      return state;
    },
    get updates() {
      return updates;
    },
    async read() {
      return state;
    },
    async update(change) {
      updates += 1;
      state = checkTrustState(change(state));
      return state;
    },
  };
}

function grant(scope, scopeId, suffix) {
  return {
    grant: {
      valid: true,
      scope,
      scopeId,
      setting: scope === "skill" || scope === "belt" ? "one-time" : "never-ask",
      operations: ["load"],
      itemId: scopeId,
      approvedVersion: "v1",
    },
    label: `Shared ${suffix}`,
    savedAt: `2026-12-${suffix === "first" ? "01" : "02"}T00:00:00Z`,
  };
}

function fixture() {
  return checkTrustState({
    grants: [
      grant("skill", "skill:approval-first", "first"),
      grant("belt", "belt:approval-second", "second"),
      grant("provider", "provider:first", "first"),
      grant("provider", "provider:second", "second"),
      grant("source", "source:first", "first"),
      grant("source", "source:second", "second"),
    ],
    organizations: [
      { login: "first-org", membership: "confirmed" },
      { login: "second-org", membership: "unchecked" },
    ],
  });
}

function expectedGroupRows(state) {
  const rows = listTrust(state);
  return Object.fromEntries(
    GROUPS.map(([group]) => [group, rows.filter((row) => row.group === group)]),
  );
}

function assertRenderedMatchesStore(html, state) {
  const rows = listTrust(state);
  assert.deepEqual(
    renderedKeys(html),
    rows.map((row) => row.key),
  );
  const expected = expectedGroupRows(state);
  for (const [group, heading, emptyText] of GROUPS) {
    const section = html.match(
      new RegExp(`<section aria-label="${heading}">([\\s\\S]*?)<\\/section>`),
    );
    assert.ok(section, `missing group section ${group}`);
    assert.match(section[1], new RegExp(`<h2>${heading}</h2>`));
    if (expected[group].length === 0) assert.ok(section[1].includes(emptyText));
    else
      assert.equal(
        (section[1].match(/<li>/g) ?? []).length,
        expected[group].length,
      );
  }
}

test("trust removal remains accurate as each group loses its final row", async () => {
  const store = memoryStore(fixture());
  const screen = createTrustRemovalScreen(store);
  let html = await screen.page();
  assertRenderedMatchesStore(html, store.state);

  const byId = new Map(listTrust(store.state).map((row) => [row.scopeId, row]));
  // Each group's final row is removed after the other groups have already changed.
  const removalOrder = [
    "skill:approval-first",
    "provider:first",
    "source:first",
    "first-org",
    "belt:approval-second",
    "provider:second",
    "source:second",
    "second-org",
  ].map((scopeId) => byId.get(scopeId));
  assert.ok(removalOrder.every(Boolean));

  for (const [index, row] of removalOrder.entries()) {
    assert.ok(
      renderedKeys(html).includes(row.key),
      `control missing for ${row.scopeId}`,
    );
    const result = await screen.actions[TRUST_REMOVE_ACTION]({
      key: [row.key],
    });
    assert.match(result.announcement ?? "", /Removed/);
    assert.ok(
      !listTrust(store.state).some((remaining) => remaining.key === row.key),
    );
    assertRenderedMatchesStore(result.main, store.state);
    html = result.main;

    if (index === removalOrder.length - 2) {
      const updatesBeforeCancel = store.updates;
      const cancel = await screen.actions[TRUST_CANCEL_ACTION]({});
      assert.equal(cancel.main, "No changes made.");
      assert.equal(store.updates, updatesBeforeCancel);
      assertRenderedMatchesStore(await screen.page(), store.state);
    }
  }

  assert.deepEqual(listTrust(store.state), []);
  for (const [, , emptyText] of GROUPS) assert.ok(html.includes(emptyText));

  const updatesBeforeStaleSubmit = store.updates;
  const stale = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [removalOrder.at(-1).key],
  });
  assert.match(stale.main, /no longer present/i);
  assert.equal(store.updates, updatesBeforeStaleSubmit + 1);
  assert.deepEqual(listTrust(store.state), []);
  assertRenderedMatchesStore(stale.main, store.state);

  const refreshed = await screen.actions[TRUST_REFRESH_ACTION]({});
  // A successful refresh reports the empty state in its announcement.
  assert.equal(refreshed.announcement, "List refreshed. No saved entries.");
  assertRenderedMatchesStore(refreshed.main, store.state);

  const reopened = createTrustRemovalScreen(store);
  const reopenedHtml = await reopened.page();
  assertRenderedMatchesStore(reopenedHtml, store.state);
  assert.deepEqual(renderedKeys(reopenedHtml), []);
  for (const [, , emptyText] of GROUPS)
    assert.ok(reopenedHtml.includes(emptyText));
});
