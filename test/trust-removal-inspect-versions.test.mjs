import test from "node:test";
import assert from "node:assert/strict";
import { listTrust } from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_INSPECT_ACTION,
  TRUST_INSPECT_CANCEL_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const saved = (grant, label = grant.scopeId) => ({
  grant,
  label,
  savedAt: "2026-12-30T00:00:00Z",
});

const grant = (overrides = {}) => ({
  valid: true,
  scope: "provider",
  scopeId: "provider:one",
  setting: "never-ask",
  operations: ["load", "download"],
  observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
  ...overrides,
});

function memoryStore(initial) {
  let state = structuredClone(initial);
  let updates = 0;
  return {
    store: {
      async read() {
        return structuredClone(state);
      },
      async update(change) {
        updates += 1;
        state = change(state);
        return structuredClone(state);
      },
    },
    replace(next) {
      state = structuredClone(next);
    },
    get updates() {
      return updates;
    },
  };
}

const inspect = (screen, key) =>
  screen.actions[TRUST_INSPECT_ACTION]({ key: [key] });

test("inspection shows removed versions, duplicate observations, retention locations and operations without writes", async () => {
  const initial = {
    grants: [
      saved(
        grant({
          itemId: "skill:alpha",
          approvedVersion: "v1",
          observedVersions: [
            { itemId: "skill:alpha", version: "v1" },
            { itemId: "skill:alpha", version: "v1" },
            { itemId: "skill:alpha", version: "v2" },
          ],
        }),
        "Shared label",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:overlap",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:elsewhere",
          operations: ["download", "load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
      ),
    ],
    organizations: [],
  };
  const memory = memoryStore(initial);
  const screen = createTrustRemovalScreen(memory.store);
  const selected = listTrust(initial).find(
    (row) => row.scopeId === "provider:one",
  );
  assert.ok(selected);
  const list = await screen.page();
  assert.match(list, /name="action" value="trust-inspect"/);
  assert.match(list, /name="action" value="trust-remove"/);

  const details = await inspect(screen, selected.key);
  assert.match(details.main, /Observed version impact/);
  assert.match(details.main, /skill:alpha.*v1/);
  assert.match(details.main, /2 observations/);
  assert.match(details.main, /still recorded elsewhere/);
  assert.match(details.main, /provider:overlap.*load/);
  assert.match(details.main, /source:elsewhere.*download, load/);
  assert.match(details.main, /v2/);
  assert.match(details.main, /would no longer be recorded/);
  assert.equal(memory.updates, 0);

  await screen.actions[TRUST_INSPECT_CANCEL_ACTION]({ key: [selected.key] });
  assert.equal(memory.updates, 0);
});

test("stale exact row returns to current list instead of previewing a namesake", async () => {
  const original = { grants: [saved(grant(), "Same")], organizations: [] };
  const memory = memoryStore(original);
  const screen = createTrustRemovalScreen(memory.store);
  const oldKey = listTrust(original)[0].key;
  memory.replace({
    grants: [
      saved(
        grant({ observedVersions: [{ itemId: "skill:other", version: "v9" }] }),
        "Same",
      ),
    ],
    organizations: [],
  });
  const result = await inspect(screen, oldKey);
  assert.match(result.main, /entry is no longer present/i);
  assert.doesNotMatch(result.main, /Observed version impact/);
  assert.match(result.main, /skill:other/);
  assert.equal(memory.updates, 0);
});

test("temporary read failure returns an error list and a later inspection uses a fresh snapshot", async () => {
  const state = { grants: [saved(grant())], organizations: [] };
  let fail = true;
  let updates = 0;
  const store = {
    async read() {
      if (fail) {
        fail = false;
        throw new Error("temporary read failure");
      }
      return structuredClone(state);
    },
    async update() {
      updates += 1;
      throw new Error("inspection must not write");
    },
  };
  const screen = createTrustRemovalScreen(store);
  const key = listTrust(state)[0].key;
  const failed = await inspect(screen, key);
  assert.match(failed.main, /could not be read/i);
  const details = await inspect(screen, key);
  assert.match(details.main, /Observed version impact/);
  assert.equal(updates, 0);
});
