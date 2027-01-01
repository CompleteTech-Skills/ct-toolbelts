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
import {
  createTrustRemovalScreen,
  TRUST_REFRESH_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const savedAt = "2026-12-30T00:00:00Z";

function grant(scope, scopeId, label, overrides = {}) {
  return {
    grant: {
      valid: true,
      scope,
      scopeId,
      setting: "never-ask",
      operations: ["load"],
      itemId: scopeId,
      approvedVersion: "v1",
      ...overrides,
    },
    label,
    savedAt,
  };
}

function memoryFiles() {
  const contents = new Map();
  let failReplace = false;
  let failRead = false;
  let replaceCount = 0;
  const locks = new Map();

  return {
    get replaceCount() {
      return replaceCount;
    },
    failReplace(value) {
      failReplace = value;
    },
    failRead(value) {
      failRead = value;
    },
    files: {
      async read(path) {
        if (failRead) throw new Error("synthetic read unavailable");
        return contents.get(path) ?? null;
      },
      async replace(path, text) {
        replaceCount += 1;
        if (failReplace) throw new Error("synthetic replacement failed");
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

function openStore(path, files) {
  return openSettingsFile({
    path,
    files,
    check: checkTrustState,
    empty: emptyTrustState,
  });
}

async function fixture(initial) {
  const dir = await realpath(tmpdir());
  const path = join(dir, "ct-trust-removal-reopen-synthetic.json");
  const backend = memoryFiles();
  const seed = openStore(path, backend.files);
  await seed.update(() => checkTrustState(initial));
  return { backend, path, open: () => openStore(path, backend.files) };
}

const initialState = () => ({
  grants: [
    grant("skill", "skill:remove-me", "Remove me", {
      setting: "one-time-plus-updates",
    }),
    grant("provider", "provider:keep-me", "Keep provider"),
  ],
  organizations: [{ login: "keep-org", membership: "confirmed" }],
});

test("trust removal survives replacement failure and reopen evidence after an unavailable read", async () => {
  await tFailureReplacement();
  await tRemovalThenUnavailableRead();
});

async function tFailureReplacement() {
  const initial = initialState();
  const { backend, open } = await fixture(initial);
  const store = open();
  const rows = listTrust(await store.read());
  const target = rows.find((row) => row.label === "Remove me");
  assert.ok(target);

  backend.failReplace(true);
  const screen = createTrustRemovalScreen(store);
  const result = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [target.key],
  });
  assert.match(result.main, /Could not save/i);
  assert.doesNotMatch(result.announcement ?? "", /Removed/i);

  const reopened = await open().read();
  assert.deepEqual(reopened, checkTrustState(initial));
  assert.deepEqual(listTrust(reopened), rows);
  assert.equal(backend.replaceCount, 2);
}

async function tRemovalThenUnavailableRead() {
  const initial = initialState();
  const { backend, open } = await fixture(initial);
  const store = open();
  const rows = listTrust(await store.read());
  const target = rows.find((row) => row.label === "Remove me");
  assert.ok(target);
  const screen = createTrustRemovalScreen(store);

  const removed = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [target.key],
  });
  assert.match(removed.announcement ?? "", /Removed/);
  assert.equal(backend.replaceCount, 2);

  backend.failRead(true);
  const unavailable = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(unavailable.main, /could not be read/i);
  assert.equal(backend.replaceCount, 2);

  backend.failRead(false);
  const reopened = await open().read();
  assert.deepEqual(
    reopened.grants.map(({ label }) => label),
    ["Keep provider"],
  );
  assert.deepEqual(reopened.organizations, [
    { login: "keep-org", membership: "confirmed" },
  ]);

  const nextLoad = decideApproval({
    operation: "load",
    scope: "skill",
    scopeId: "skill:remove-me",
    setting: "one-time-plus-updates",
    itemId: "skill:remove-me",
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence: reopened.grants.find(
      ({ grant: evidence }) => evidence.scopeId === "skill:remove-me",
    )?.grant,
  });
  assert.equal(nextLoad.outcome, "approval-required");

  const beforeRefresh = backend.replaceCount;
  backend.failRead(true);
  const retry = await screen.actions[TRUST_REFRESH_ACTION]({});
  assert.match(retry.main, /could not be read/i);
  assert.equal(backend.replaceCount, beforeRefresh);
  backend.failRead(false);
  assert.deepEqual(await open().read(), reopened);
}
