import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
} from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const populated = checkTrustState({
  grants: [
    {
      grant: {
        valid: true,
        scope: "skill",
        scopeId: "skill:alpha",
        setting: "one-time",
        operations: ["load"],
        itemId: "skill:alpha",
        approvedVersion: "v1",
      },
      label: "Alpha",
      savedAt: "2026-12-30T00:00:00Z",
    },
  ],
  organizations: [],
});

test("refresh reports read failures and shows empty-list details only on the page", async () => {
  const reads = [
    populated,
    new Error("synthetic read failure"),
    emptyTrustState,
    populated,
  ];
  let updates = 0;
  const store = {
    async read() {
      const next = reads.shift();
      if (next instanceof Error) throw next;
      assert.ok(next, "unexpected extra read");
      return next;
    },
    async update() {
      updates += 1;
      throw new Error("refresh must not update trust settings");
    },
  };
  const screen = createTrustRemovalScreen(store);

  const first = await screen.page();
  assert.match(first, /Alpha/);
  assert.match(first, /trust-remove/);

  const failed = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(failed.main, /could not be refreshed/i);
  assert.match(failed.announcement ?? "", /could not be refreshed/i);
  assert.doesNotMatch(failed.main, /list refreshed\./i);
  assert.doesNotMatch(failed.announcement ?? "", /list refreshed\./i);
  assert.doesNotMatch(failed.main, /No saved entries/);
  assert.doesNotMatch(failed.announcement ?? "", /No saved entries/);
  assert.doesNotMatch(failed.main, /trust-remove/);
  assert.match(failed.main, /Refresh/);

  const empty = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(empty.main, /No saved approvals\./);
  assert.match(empty.main, /<p>List refreshed\. No saved entries\.<\/p>/);
  assert.equal(empty.announcement, "List refreshed.");
  assert.doesNotMatch(empty.main, /trust-remove/);

  const recovered = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(recovered.main, /Alpha/);
  assert.match(recovered.main, /<p>List refreshed\.<\/p>/);
  assert.equal(recovered.announcement, "List refreshed.");
  assert.doesNotMatch(recovered.main, /No saved entries/);
  assert.match(recovered.main, /trust-remove/);
  assert.equal(updates, 0);
});

test("refresh keeps the same announcement when the last marked organization disappears", async () => {
  let state = checkTrustState({
    grants: [],
    organizations: [{ login: "example-org", membership: "confirmed" }],
  });
  const screen = createTrustRemovalScreen({
    async read() {
      return state;
    },
    async update() {
      throw new Error("refresh must not update trust settings");
    },
  });

  const marked = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(marked.main, /example-org/);
  assert.doesNotMatch(marked.main, /No saved entries/);
  assert.equal(marked.announcement, "List refreshed.");

  state = emptyTrustState;
  const empty = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(empty.main, /<p>List refreshed\. No saved entries\.<\/p>/);
  assert.equal(empty.announcement, marked.announcement);
});

test("missing-row feedback does not claim refresh succeeded when its read fails", async () => {
  let reads = 0;
  const store = {
    async read() {
      reads += 1;
      if (reads > 1) throw new Error("synthetic read failure");
      return populated;
    },
    async update(change) {
      return change(emptyTrustState);
    },
  };
  const screen = createTrustRemovalScreen(store);
  await screen.page();

  const result = await screen.actions[TRUST_REMOVE_ACTION]({
    key: ["missing"],
  });
  assert.match(result.main, /entry is no longer present/i);
  assert.match(result.main, /could not be read/i);
  assert.match(result.main, /Refresh/);
  assert.match(result.announcement ?? "", /could not be read/i);
  assert.doesNotMatch(result.main, /list has been refreshed/i);
  assert.doesNotMatch(result.announcement ?? "", /list has been refreshed/i);
  assert.doesNotMatch(result.main, /trust-remove/);
});
