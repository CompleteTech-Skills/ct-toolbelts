import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  TRUST_LOOKUP_ACTION,
  TRUST_LOOKUP_BACK_ACTION,
  TRUST_LOOKUP_CANCEL_ACTION,
  TRUST_LOOKUP_CONFIRM_REMOVE_ACTION,
  TRUST_LOOKUP_OPEN_REVIEW_ACTION,
  TRUST_LOOKUP_REFRESH_ACTION,
  buildContextualVersionLookup,
  createTrustSettingsRemovalReturnScreen,
} from "../packages/picker/src/trust-settings-removal-return.ts";
import { lookupTrustByVersion } from "../packages/picker/src/trust-settings-version-lookup.ts";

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

function createMemoryStore(initialState) {
  let state = structuredClone(initialState);
  let readCount = 0;
  let updateCount = 0;
  let failNextRead = false;
  let failNextUpdate = false;
  let beforeNextUpdate = null;

  return {
    get state() {
      return state;
    },
    get readCount() {
      return readCount;
    },
    get updateCount() {
      return updateCount;
    },
    setState(next) {
      state = structuredClone(next);
    },
    failNextReadWith(value = true) {
      failNextRead = value;
    },
    failNextUpdateWith(value = true) {
      failNextUpdate = value;
    },
    runBeforeNextUpdate(fn) {
      beforeNextUpdate = fn;
    },
    async read() {
      readCount += 1;
      if (failNextRead) {
        failNextRead = false;
        throw new Error("Synthetic read failure");
      }
      return structuredClone(state);
    },
    async update(change) {
      updateCount += 1;
      if (beforeNextUpdate) {
        const hook = beforeNextUpdate;
        beforeNextUpdate = null;
        hook();
      }
      if (failNextUpdate) {
        failNextUpdate = false;
        throw new Error("Synthetic update failure");
      }
      state = structuredClone(change(structuredClone(state)));
      return structuredClone(state);
    },
  };
}

function rowKeyFor(state, predicate) {
  const row = listTrust(state).find(predicate);
  assert.ok(row, "expected matching row in listTrust");
  return row.key;
}

function decodeHtml(text) {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractHiddenValue(html, name) {
  const pattern = new RegExp(
    `type="hidden" name="${name}" value="([^"]*)"`,
    "g",
  );
  const values = [];
  let match;
  while ((match = pattern.exec(html)) !== null) {
    values.push(decodeHtml(match[1]));
  }
  return values;
}

test("rejects invalid store without read or update", () => {
  assert.throws(() => createTrustSettingsRemovalReturnScreen(null), TypeError);
  assert.throws(
    () =>
      createTrustSettingsRemovalReturnScreen({
        read: async () => emptyTrustState,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      createTrustSettingsRemovalReturnScreen({
        update: async () => emptyTrustState,
      }),
    TypeError,
  );
});

test("links lookup results to removal review and rebuilds lookup showing wider scopes after removal", async () => {
  const version = fp("1");
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:alpha",
          itemId: "skill:alpha",
          approvedVersion: version,
          operations: ["load"],
        }),
        "Alpha skill",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:acme",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["load", "download"],
        }),
        "Acme provider",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "github.com/acme/index",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["load"],
        }),
        "Acme source",
      ),
    ],
    organizations: [],
  };
  const store = createMemoryStore(state);
  const screen = createTrustSettingsRemovalReturnScreen(store);
  const skillKey = rowKeyFor(state, (row) => row.scopeId === "skill:alpha");

  const lookedUp = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(lookedUp.main, /Found 3 matches/);
  assert.match(lookedUp.main, /Alpha skill/);
  assert.match(lookedUp.main, /Acme provider/);
  assert.match(lookedUp.main, /Acme source/);
  assert.match(lookedUp.announcement, /Found 3 matches/);
  assert.match(lookedUp.main, /value="load" selected/);

  const review = await screen.actions[TRUST_LOOKUP_OPEN_REVIEW_ACTION]({
    key: [skillKey],
    version: [version],
    operation: ["load"],
  });
  assert.equal(review.title, "Removal review");
  assert.match(review.main, /Reviewing Alpha skill/);
  assert.match(review.main, /Confirm removal/);
  assert.match(review.main, /Cancel/);
  assert.match(review.main, /Back to lookup/);
  assert.deepEqual(extractHiddenValue(review.main, "operation"), [
    "load",
    "load",
    "load",
  ]);
  assert.deepEqual(extractHiddenValue(review.main, "version"), [
    version,
    version,
    version,
  ]);

  const removed = await screen.actions[TRUST_LOOKUP_CONFIRM_REMOVE_ACTION]({
    key: [skillKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(removed.main, /Removed Alpha skill \(skill:alpha\)/);
  assert.match(removed.main, /2 remaining matches/);
  assert.match(removed.main, /wider-scope matches \(provider, source\)/);
  assert.match(removed.main, /\[wider scope\]/);
  assert.doesNotMatch(removed.main, /Alpha skill — scope: skill/);
  assert.match(removed.main, /value="load" selected/);

  // Next synthetic read reflects the change.
  const nextRead = await store.read();
  assert.equal(
    listTrust(nextRead).some((row) => row.key === skillKey),
    false,
  );
  const nextLookup = lookupTrustByVersion(nextRead, version);
  assert.equal(nextLookup.matches.length, 2);
  assert.deepEqual(nextLookup.matches.map((m) => m.scope).sort(), [
    "provider",
    "source",
  ]);
});

test("distinguishes cancellation from removal and preserves version and operation context", async () => {
  const version = fp("2");
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:beta",
          itemId: "skill:beta",
          approvedVersion: version,
          operations: ["download"],
        }),
        "Beta skill",
      ),
    ],
    organizations: [],
  };
  const store = createMemoryStore(state);
  const screen = createTrustSettingsRemovalReturnScreen(store);
  const betaKey = rowKeyFor(state, (row) => row.scopeId === "skill:beta");

  await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["download"],
  });
  await screen.actions[TRUST_LOOKUP_OPEN_REVIEW_ACTION]({
    key: [betaKey],
    version: [version],
    operation: ["download"],
  });

  const cancelled = await screen.actions[TRUST_LOOKUP_CANCEL_ACTION]({
    version: [version],
    operation: ["download"],
  });
  assert.match(cancelled.main, /Removal cancelled\. No changes were made\./);
  assert.match(cancelled.announcement, /Removal cancelled/);
  assert.doesNotMatch(cancelled.main, /Removed Beta skill/);
  assert.match(cancelled.main, /Beta skill/);
  assert.match(cancelled.main, /value="download" selected/);
  assert.equal(store.updateCount, 0);
  assert.equal((await store.read()).grants.length, 1);

  // Back to lookup also leaves state intact.
  const back = await screen.actions[TRUST_LOOKUP_BACK_ACTION]({
    version: [version],
    operation: ["download"],
  });
  assert.match(back.main, /Returned to lookup/);
  assert.match(back.main, /Beta skill/);
  assert.match(back.main, /value="download" selected/);
  assert.equal(store.updateCount, 0);
});

test("distinguishes concurrent disappearance and never retargets identically named sources", async () => {
  const version = fp("3");
  const state = {
    grants: [
      saved(
        grant({
          scope: "source",
          scopeId: "github.com/org-a/index",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["load"],
        }),
        "Shared Index",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "github.com/org-b/index",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["load"],
        }),
        "Shared Index",
      ),
    ],
    organizations: [],
  };
  const store = createMemoryStore(state);
  const screen = createTrustSettingsRemovalReturnScreen(store);
  const sourceAKey = rowKeyFor(
    state,
    (row) => row.scopeId === "github.com/org-a/index",
  );
  const sourceBKey = rowKeyFor(
    state,
    (row) => row.scopeId === "github.com/org-b/index",
  );

  const lookup = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(lookup.main, /shared label — check scope ID/);

  const review = await screen.actions[TRUST_LOOKUP_OPEN_REVIEW_ACTION]({
    key: [sourceAKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(review.main, /Another entry shares this label/);
  assert.match(review.main, /github\.com\/org-a\/index/);

  // Simulate source A disappearing concurrently before confirm removal.
  store.runBeforeNextUpdate(() => {
    store.setState({
      grants: [state.grants[1]],
      organizations: [],
    });
  });

  const disappeared = await screen.actions[TRUST_LOOKUP_CONFIRM_REMOVE_ACTION]({
    key: [sourceAKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(disappeared.main, /disappeared before removal/i);
  assert.match(disappeared.main, /No namesake was removed/i);
  assert.match(disappeared.main, /value="load" selected/);
  // Identically named source B MUST still exist.
  assert.match(disappeared.main, /github\.com\/org-b\/index/);
  const nextRead = await store.read();
  assert.equal(listTrust(nextRead).length, 1);
  assert.equal(listTrust(nextRead)[0].key, sourceBKey);

  // Opening review for a vanished namesake also never retargets source B.
  const openVanished = await screen.actions[TRUST_LOOKUP_OPEN_REVIEW_ACTION]({
    key: [sourceAKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(openVanished.main, /no longer present/i);
  assert.match(openVanished.main, /No namesake was selected/i);
  assert.match(openVanished.main, /github\.com\/org-b\/index/);
});

test("handles a single provider covering multiple matching records for the same version", async () => {
  const version = fp("4");
  const state = {
    grants: [
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:multi",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["load"],
          observedVersions: [
            { itemId: "skill:one", version },
            { itemId: "skill:two", version },
          ],
        }),
        "Multi provider",
      ),
    ],
    organizations: [],
  };
  const store = createMemoryStore(state);
  const screen = createTrustSettingsRemovalReturnScreen(store);
  const providerKey = rowKeyFor(
    state,
    (row) => row.scopeId === "provider:multi",
  );

  const lookup = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(lookup.main, /Found 3 matches/);

  const review = await screen.actions[TRUST_LOOKUP_OPEN_REVIEW_ACTION]({
    key: [providerKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(review.main, /covers 3 matching records/);
  assert.match(review.main, /Removing it removes all of them/);

  const removed = await screen.actions[TRUST_LOOKUP_CONFIRM_REMOVE_ACTION]({
    key: [providerKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(removed.main, /Removed Multi provider/);
  assert.match(removed.main, /No remaining matches for version/);

  const nextRead = await store.read();
  assert.equal(listTrust(nextRead).length, 0);
  assert.equal(lookupTrustByVersion(nextRead, version).matches.length, 0);
});

test("handles last match disappearing and failed refresh cleanly", async () => {
  const version = fp("5");
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:last",
          itemId: "skill:last",
          approvedVersion: version,
          operations: ["load"],
        }),
        "Last skill",
      ),
    ],
    organizations: [],
  };
  const store = createMemoryStore(state);
  const screen = createTrustSettingsRemovalReturnScreen(store);
  const lastKey = rowKeyFor(state, (row) => row.scopeId === "skill:last");

  // Failed read on initial lookup.
  store.failNextReadWith(true);
  const initialFail = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(initialFail.main, /could not be read/i);
  assert.match(initialFail.main, /value="load" selected/);
  assert.match(initialFail.main, new RegExp(version));

  // Succeed lookup, then fail refresh.
  const ok = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(ok.main, /Found 1 match/);

  store.failNextReadWith(true);
  const refreshFail = await screen.actions[TRUST_LOOKUP_REFRESH_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(refreshFail.main, /could not be refreshed/i);
  assert.match(refreshFail.main, /value="load" selected/);
  assert.doesNotMatch(refreshFail.main, /No remaining matches/);

  // Fail update leaves state untouched.
  store.failNextUpdateWith(true);
  const saveFail = await screen.actions[TRUST_LOOKUP_CONFIRM_REMOVE_ACTION]({
    key: [lastKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(saveFail.main, /Could not save the change/i);
  assert.equal((await store.read()).grants.length, 1);

  // Removal succeeds, then post-removal rebuild read fails.
  store.failNextReadWith(true);
  const postRemoveReadFail = await screen.actions[
    TRUST_LOOKUP_CONFIRM_REMOVE_ACTION
  ]({
    key: [lastKey],
    version: [version],
    operation: ["load"],
  });
  assert.match(postRemoveReadFail.main, /Removed Last skill/);
  assert.match(postRemoveReadFail.main, /could not be read to rebuild lookup/i);
  assert.match(postRemoveReadFail.main, /value="load" selected/);
  assert.equal((await store.read()).grants.length, 0);

  // Subsequent refresh succeeds and shows last match is gone.
  const refreshed = await screen.actions[TRUST_LOOKUP_REFRESH_ACTION]({
    version: [version],
    operation: ["load"],
  });
  assert.match(refreshed.main, /No saved grants matched version/);
  assert.match(refreshed.main, /No remaining matches for version/);
});

test("rejects invalid inputs with no side effects and cleans unsafe text", async () => {
  const version = fp("6");
  const state = {
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:clean",
          itemId: "skill:clean",
          approvedVersion: version,
          operations: ["search"],
        }),
        "Alpha\u202e\nSkill",
      ),
    ],
    organizations: [{ login: "Acme-Org", membership: "confirmed" }],
  };
  const store = createMemoryStore(state);
  const screen = createTrustSettingsRemovalReturnScreen(store);

  const blankVersion = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: ["   "],
    operation: ["load"],
  });
  assert.match(blankVersion.main, /non-blank version/i);
  assert.equal(store.readCount, 0);

  const badOp = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["admin"],
  });
  assert.match(badOp.main, /valid operation/i);
  assert.equal(store.readCount, 0);

  const multiKey = await screen.actions[TRUST_LOOKUP_OPEN_REVIEW_ACTION]({
    key: ["a", "b"],
    version: [version],
    operation: ["search"],
  });
  assert.match(multiKey.main, /Choose one saved match/i);
  assert.equal(store.readCount, 0);

  const lookup = await screen.actions[TRUST_LOOKUP_ACTION]({
    version: [version],
    operation: ["search"],
  });
  assert.doesNotMatch(lookup.main, /\u202e/);
  assert.match(lookup.main, /AlphaSkill/);
  assert.match(lookup.main, /Entries without version history/);
  assert.match(lookup.main, /Acme-Org/);
});

test("buildContextualVersionLookup filters operations, reports wider scopes, and freezes results", () => {
  const version = fp("7");
  const state = {
    grants: [
      saved(
        grant({
          scope: "belt",
          scopeId: "belt:one",
          itemId: "belt:one",
          approvedVersion: version,
          operations: ["load"],
        }),
        "Belt one",
      ),
      saved(
        grant({
          scope: "organization",
          scopeId: "Acme-Org",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["load"],
        }),
        "Acme Org grant",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:download-only",
          setting: "never-ask",
          itemId: undefined,
          approvedVersion: version,
          operations: ["download"],
        }),
        "Download source",
      ),
    ],
    organizations: [],
  };

  const result = buildContextualVersionLookup(
    state,
    { version, operation: "load" },
    "skill",
  );
  assert.equal(result.matches.length, 2);
  assert.equal(result.totalVersionMatches, 3);
  assert.equal(result.widerScopeMatches.length, 2);
  for (const match of result.matches) {
    assert.equal(match.permissionInferred, false);
  }
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.matches));
  assert.ok(Object.isFrozen(result.widerScopeMatches));

  const emptyForUnload = buildContextualVersionLookup(state, {
    version,
    operation: "unload",
  });
  assert.equal(emptyForUnload.matches.length, 0);
  assert.equal(emptyForUnload.totalVersionMatches, 3);
  assert.match(emptyForUnload.explanation, /3 matched other operations/);
});
