import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

function unsupported(reason) {
  return { supported: false, reason };
}

function quietCapabilities() {
  return {
    rounds: unsupported("round events are unavailable"),
    pinning: unsupported("pinning is unavailable"),
  };
}

test("context reporting works without presence and preserves its own unsupported reason", async () => {
  const calls = { context: 0, picker: 0, reload: 0 };
  const adapter = {
    agent: "pi",
    openPicker: {
      supported: true,
      use: async () => {
        calls.picker++;
        return "opened";
      },
    },
    contextSize: {
      supported: true,
      use: async () => {
        calls.context++;
        return { totalWindow: 1200, freeSpace: 425 };
      },
    },
    ...quietCapabilities(),
    reload: {
      supported: true,
      use: async () => {
        calls.reload++;
        return "reloaded";
      },
    },
    presence: unsupported("presence cannot be observed in this host"),
  };

  assert.deepEqual(await checkAdapter(adapter), []);
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 1200,
    freeSpace: 425,
  });
  assert.equal(await personIsPresent(adapter), false);
  assert.deepEqual(calls, { context: 2, picker: 1, reload: 1 });
  assert.equal(
    adapter.presence.reason,
    "presence cannot be observed in this host",
  );
});

test("presence works without context and unsupported context has the exact fallback", async () => {
  const calls = { presence: 0, reload: 0 };
  const adapter = {
    agent: "codex",
    openPicker: unsupported("picker is unavailable"),
    contextSize: unsupported("context size is not exposed"),
    ...quietCapabilities(),
    reload: {
      supported: true,
      use: async () => {
        calls.reload++;
        return "reloaded";
      },
    },
    presence: {
      supported: true,
      use: async () => {
        calls.presence++;
        return "present";
      },
    },
  };

  assert.deepEqual(await checkAdapter(adapter), []);
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });
  assert.equal(await personIsPresent(adapter), true);
  assert.deepEqual(calls, { presence: 2, reload: 1 });
  assert.equal(adapter.contextSize.reason, "context size is not exposed");
  assert.equal(adapter.openPicker.reason, "picker is unavailable");
});

test("new-session reload can be supported while picker is unsupported", async () => {
  const calls = { reload: 0 };
  const adapter = {
    agent: "antigravity",
    openPicker: unsupported("picker cannot open pages in this host"),
    contextSize: unsupported("context size is not exposed"),
    ...quietCapabilities(),
    reload: {
      supported: true,
      use: async () => {
        calls.reload++;
        return "new-session-needed";
      },
    },
    presence: unsupported("presence cannot be observed in this host"),
  };

  assert.deepEqual(await checkAdapter(adapter), []);
  assert.deepEqual(calls, { reload: 1 });
  assert.equal(
    adapter.openPicker.reason,
    "picker cannot open pages in this host",
  );
  assert.equal(adapter.reload.supported, true);
});

test("a missing reason identifies only that capability", async () => {
  const adapter = {
    agent: "claude-code",
    openPicker: unsupported("picker is unavailable"),
    contextSize: unsupported("context size is unavailable"),
    ...quietCapabilities(),
    reload: unsupported("reload is unavailable"),
    presence: { supported: false },
  };

  assert.deepEqual(await checkAdapter(adapter), [
    "presence is missing or malformed",
  ]);
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });
  assert.equal(await personIsPresent(adapter), false);
});
