import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  buildTrustFilterRemovalRefresh,
  createTrustFilterRemovalRefreshScreen,
  renderTrustFilterRemovalRefresh,
  TRUST_FILTER_REMOVAL_APPLY_ACTION,
  TRUST_FILTER_REMOVAL_REFRESH_ACTION,
  TRUST_FILTER_REMOVAL_SELECT_ACTION,
} from "../packages/picker/src/trust-filter-removal-refresh.ts";

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

const makeGrant = (overrides = {}) => ({
  valid: true,
  scope: "skill",
  scopeId: "skill:alpha",
  setting: "one-time",
  operations: ["load"],
  itemId: "skill:alpha",
  approvedVersion: "1.0.0",
  ...overrides,
});

const saved = (
  grant,
  label = grant.scopeId,
  savedAt = "2026-06-01T00:00:00Z",
) => ({
  grant,
  label,
  savedAt,
});

function stateOf(grants, organizations = []) {
  return deepFreeze(checkTrustState({ grants, organizations }));
}

function keyFor(state, predicate) {
  const row = listTrust(state).find(predicate);
  assert.ok(row, "expected matching trust row");
  return row.key;
}

test("explains removal for identical provider names without confusing siblings", () => {
  const before = stateOf([
    saved(
      makeGrant({
        scope: "provider",
        scopeId: "provider:one",
        itemId: "provider:one",
        setting: "never-ask",
        operations: ["search", "load"],
      }),
      "Acme Provider",
      "2026-05-01T00:00:00Z",
    ),
    saved(
      makeGrant({
        scope: "provider",
        scopeId: "provider:two",
        itemId: "provider:two",
        setting: "never-ask",
        operations: ["search", "load"],
      }),
      "Acme Provider",
      "2026-05-02T00:00:00Z",
    ),
  ]);
  const after = stateOf([
    saved(
      makeGrant({
        scope: "provider",
        scopeId: "provider:two",
        itemId: "provider:two",
        setting: "never-ask",
        operations: ["search", "load"],
      }),
      "Acme Provider",
      "2026-05-02T00:00:00Z",
    ),
  ]);

  const removedKey = keyFor(before, (row) => row.scopeId === "provider:one");
  const model = buildTrustFilterRemovalRefresh(before, after, {
    operation: "search",
    fromDate: "2026-05-01",
    toDate: "2026-05-31",
    selectedKey: removedKey,
  });

  assert.equal(model.focusedOutcome.status, "removed");
  assert.match(model.focusedOutcome.explanation, /provider:one/);
  assert.match(model.focusedOutcome.explanation, /removed/i);
  assert.equal(model.selectedKey, null);
  assert.deepEqual(model.activeFilter, {
    mode: "oldest-first",
    operation: "search",
    fromDate: "2026-05-01",
    toDate: "2026-05-31",
  });
  assert.equal(model.afterModel.entries.length, 1);
  assert.equal(model.afterModel.entries[0].row.scopeId, "provider:two");
  assert.equal(model.afterIsEmpty, false);
  assert.equal(model.matchingIsEmpty, false);
});

test("keeps overlapping provider and source records distinct when one is removed and the other moves", () => {
  const before = stateOf([
    saved(
      makeGrant({
        scope: "provider",
        scopeId: "shared:registry",
        itemId: "shared:registry",
        setting: "never-ask",
        operations: ["search", "download"],
      }),
      "Registry",
      "2026-04-01T00:00:00Z",
    ),
    saved(
      makeGrant({
        scope: "source",
        scopeId: "shared:registry",
        itemId: "shared:registry",
        setting: "one-time-plus-updates",
        operations: ["search", "download"],
      }),
      "Registry",
      "2026-04-02T00:00:00Z",
    ),
  ]);
  const after = stateOf([
    saved(
      makeGrant({
        scope: "source",
        scopeId: "shared:registry",
        itemId: "shared:registry",
        setting: "one-time-plus-updates",
        operations: ["search", "download"],
      }),
      "Registry",
      "2026-04-02T00:00:00Z",
    ),
  ]);

  const sourceKey = keyFor(before, (row) => row.group === "source");
  const moved = buildTrustFilterRemovalRefresh(before, after, {
    operation: "search",
    selectedKey: sourceKey,
  });

  assert.equal(moved.focusedOutcome.status, "moved");
  assert.equal(moved.focusedOutcome.beforePosition, 2);
  assert.equal(moved.focusedOutcome.afterPosition, 1);
  assert.equal(moved.selectedKey, sourceKey);
  assert.match(moved.focusedOutcome.explanation, /different position/i);
  assert.match(moved.focusedOutcome.explanation, /source/);

  const providerKey = keyFor(before, (row) => row.group === "provider");
  const removed = buildTrustFilterRemovalRefresh(before, after, {
    operation: "search",
    selectedKey: providerKey,
  });
  assert.equal(removed.focusedOutcome.status, "removed");
  assert.equal(removed.selectedKey, null);
  assert.match(removed.focusedOutcome.explanation, /provider/);
});

test("explains when a version-specific entry is removed or changed out of the active filter", () => {
  const beforeAmbiguous = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:beta",
        itemId: "skill:beta",
        approvedVersion: "1.0.0",
        operations: ["load"],
      }),
      "Beta",
      "2026-05-01T00:00:00Z",
    ),
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:beta",
        itemId: "skill:beta",
        approvedVersion: "2.0.0",
        operations: ["load"],
      }),
      "Beta",
      "2026-05-02T00:00:00Z",
    ),
  ]);
  const afterAmbiguous = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:beta",
        itemId: "skill:beta",
        approvedVersion: "2.0.0",
        operations: ["load"],
      }),
      "Beta",
      "2026-05-02T00:00:00Z",
    ),
  ]);

  const v1Key = keyFor(beforeAmbiguous, (row) => row.version === "1.0.0");
  const removedV1 = buildTrustFilterRemovalRefresh(
    beforeAmbiguous,
    afterAmbiguous,
    {
      operation: "load",
      selectedKey: v1Key,
    },
  );
  assert.equal(removedV1.focusedOutcome.status, "removed");
  assert.equal(removedV1.selectedKey, null);

  // Unambiguous version change that moves outside the active date range.
  const beforeSingle = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:gamma",
        itemId: "skill:gamma",
        approvedVersion: "1.0.0",
        operations: ["load"],
      }),
      "Gamma",
      "2026-05-10T00:00:00Z",
    ),
  ]);
  const afterSingle = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:gamma",
        itemId: "skill:gamma",
        approvedVersion: "1.1.0",
        operations: ["load"],
      }),
      "Gamma",
      "2026-06-10T00:00:00Z",
    ),
  ]);
  const gammaKey = keyFor(beforeSingle, (row) => row.scopeId === "skill:gamma");
  const filteredOut = buildTrustFilterRemovalRefresh(
    beforeSingle,
    afterSingle,
    {
      operation: "load",
      fromDate: "2026-05-01",
      toDate: "2026-05-31",
      selectedKey: gammaKey,
    },
  );
  assert.equal(filteredOut.focusedOutcome.status, "changed-no-longer-matches");
  assert.equal(filteredOut.focusedOutcome.match, "approval-version");
  assert.equal(filteredOut.focusedOutcome.reason, "date");
  assert.equal(filteredOut.selectedKey, null);
  assert.equal(filteredOut.finalMatchingRowDisappeared, true);
  assert.equal(filteredOut.afterIsEmpty, false);
});

test("reports when the final matching row disappears vs when settings are genuinely empty", () => {
  const before = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:last-load",
        operations: ["load"],
      }),
      "Last Load",
      "2026-05-01T00:00:00Z",
    ),
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:only-download",
        operations: ["download"],
      }),
      "Only Download",
      "2026-05-02T00:00:00Z",
    ),
  ]);
  const afterNonEmpty = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:only-download",
        operations: ["download"],
      }),
      "Only Download",
      "2026-05-02T00:00:00Z",
    ),
  ]);
  const loadKey = keyFor(before, (row) => row.scopeId === "skill:last-load");

  const nonEmptyResult = buildTrustFilterRemovalRefresh(before, afterNonEmpty, {
    operation: "load",
    selectedKey: loadKey,
  });
  assert.equal(nonEmptyResult.finalMatchingRowDisappeared, true);
  assert.equal(nonEmptyResult.matchingIsEmpty, true);
  assert.equal(nonEmptyResult.afterIsEmpty, false);
  const nonEmptyView = JSON.stringify(
    renderTrustFilterRemovalRefresh(nonEmptyResult),
  );
  assert.match(nonEmptyView, /final matching row disappeared/i);
  assert.match(nonEmptyView, /not empty/i);

  const emptyResult = buildTrustFilterRemovalRefresh(before, emptyTrustState, {
    operation: "load",
    selectedKey: loadKey,
  });
  assert.equal(emptyResult.finalMatchingRowDisappeared, true);
  assert.equal(emptyResult.matchingIsEmpty, true);
  assert.equal(emptyResult.afterIsEmpty, true);
  assert.equal(emptyResult.diff.status, "cleared");
  const emptyView = JSON.stringify(
    renderTrustFilterRemovalRefresh(emptyResult),
  );
  assert.match(emptyView, /genuinely empty/i);
});

test("newly visible records do not inherit an earlier selection", () => {
  const before = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:old",
        operations: ["load"],
      }),
      "Old",
      "2026-05-01T00:00:00Z",
    ),
  ]);
  const after = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:new",
        operations: ["load"],
      }),
      "New",
      "2026-05-01T00:00:00Z",
    ),
  ]);

  const oldKey = keyFor(before, (row) => row.scopeId === "skill:old");
  const newKey = keyFor(after, (row) => row.scopeId === "skill:new");

  const model = buildTrustFilterRemovalRefresh(before, after, {
    operation: "load",
    selectedKey: oldKey,
  });

  assert.equal(model.focusedOutcome.status, "removed");
  assert.equal(model.selectedKey, null);
  assert.equal(model.selectedEntry, null);
  assert.deepEqual(model.newlyVisibleKeys, [newKey]);
  const view = JSON.stringify(renderTrustFilterRemovalRefresh(model));
  assert.doesNotMatch(view, /\[Selected\]/);
  assert.match(view, /\[New\]/);
  assert.match(view, /did not inherit any earlier selection/i);
});

test("screen keeps active dates and operation on refresh and distinguishes failed rereads from empty results", async () => {
  const initial = stateOf([
    saved(
      makeGrant({
        scope: "provider",
        scopeId: "provider:alpha",
        itemId: "provider:alpha",
        setting: "never-ask",
        operations: ["search"],
      }),
      "Alpha",
      "2026-05-05T00:00:00Z",
    ),
    saved(
      makeGrant({
        scope: "provider",
        scopeId: "provider:beta",
        itemId: "provider:beta",
        setting: "never-ask",
        operations: ["search"],
      }),
      "Beta",
      "2026-05-10T00:00:00Z",
    ),
  ]);
  const alphaKey = keyFor(initial, (row) => row.scopeId === "provider:alpha");

  let next = initial;
  let shouldFail = false;
  const reader = {
    async read() {
      if (shouldFail) throw new Error("Simulated read outage");
      return next;
    },
  };

  const screen = createTrustFilterRemovalRefreshScreen(reader, {
    operation: "search",
    mode: "newest-first",
    fromDate: "2026-05-01",
    toDate: "2026-05-31",
  });
  await screen.page();

  await screen.actions[TRUST_FILTER_REMOVAL_SELECT_ACTION]({
    key: [alphaKey],
  });
  await screen.actions[TRUST_FILTER_REMOVAL_APPLY_ACTION]({
    operation: ["search"],
    fromDate: ["2026-05-01"],
    toDate: ["2026-05-31"],
  });

  // 1) Failed reread must not look like an empty result and must keep filter.
  shouldFail = true;
  const failed = await screen.actions[TRUST_FILTER_REMOVAL_REFRESH_ACTION]({});
  assert.match(failed.main, /failed reread, not an empty result/i);
  assert.match(failed.main, /Simulated read outage/);
  assert.match(failed.main, /Operation: search/);
  assert.match(failed.main, /from 2026-05-01 to 2026-05-31/);
  assert.match(failed.main, /Order: newest-first/);

  // 2) Subsequent genuine empty reread reports empty and still keeps filter.
  shouldFail = false;
  next = emptyTrustState;
  const emptyUpdate = await screen.actions[TRUST_FILTER_REMOVAL_REFRESH_ACTION](
    {},
  );
  assert.match(emptyUpdate.main, /genuinely empty/i);
  assert.match(emptyUpdate.main, /Operation: search/);
  assert.match(emptyUpdate.main, /from 2026-05-01 to 2026-05-31/);
  assert.match(emptyUpdate.main, /Order: newest-first/);
  assert.match(emptyUpdate.main, /removed/i);
});

test("never exposes write or remove actions and preserves immutable snapshots", () => {
  const before = stateOf([
    saved(
      makeGrant({
        scope: "skill",
        scopeId: "skill:safe",
        operations: ["load"],
      }),
      "Safe",
      "2026-05-01T00:00:00Z",
    ),
  ]);
  const after = stateOf([]);
  const beforeCopy = JSON.stringify(before);
  const afterCopy = JSON.stringify(after);

  const model = buildTrustFilterRemovalRefresh(before, after, {
    operation: "load",
    selectedKey: keyFor(before, (row) => row.scopeId === "skill:safe"),
  });
  const view = JSON.stringify(renderTrustFilterRemovalRefresh(model));

  assert.equal(JSON.stringify(before), beforeCopy);
  assert.equal(JSON.stringify(after), afterCopy);

  const allowedActions = new Set([
    TRUST_FILTER_REMOVAL_APPLY_ACTION,
    TRUST_FILTER_REMOVAL_SELECT_ACTION,
    TRUST_FILTER_REMOVAL_REFRESH_ACTION,
    "trust-filter-removal-close",
  ]);
  const actions = [];
  const collectActions = (node) => {
    if (node === null || typeof node !== "object") return;
    if (
      node.tag === "input" &&
      node.attrs?.type === "hidden" &&
      node.attrs?.name === "action"
    ) {
      actions.push(node.attrs.value);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) collectActions(child);
    }
  };
  for (const node of renderTrustFilterRemovalRefresh(model).body) {
    collectActions(node);
  }
  assert.ok(actions.length > 0);
  for (const action of actions) {
    assert.ok(allowedActions.has(action), `unexpected action: ${action}`);
  }
  assert.doesNotMatch(view, /trust-remove|trust-grant|delete-trust/i);
});
