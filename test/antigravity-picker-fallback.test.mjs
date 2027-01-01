import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("Antigravity picker fallbacks stay isolated while opens settle in reverse", async () => {
  const calls = [];
  const delayed = new Map([
    ["conversation-a", deferred()],
    ["conversation-b", deferred()],
  ]);
  const attempts = new Map();
  const makeAdapter = (conversationId, surface = "terminal") => {
    const created = createAntigravityAdapter({
      surface,
      conversationId,
      openPage: async (url) => {
        calls.push({ conversationId, url });
        const attempt = (attempts.get(conversationId) ?? 0) + 1;
        attempts.set(conversationId, attempt);
        if (attempt === 1) return delayed.get(conversationId).promise;
        return "opened";
      },
      savePin: async () => {},
    });
    return created;
  };

  const a = makeAdapter("conversation-a");
  const b = makeAdapter("conversation-b");
  const openingA = a.adapter.openPicker.use("https://example.test/a");
  const openingB = b.adapter.openPicker.use("https://example.test/b");

  assert.deepEqual(calls, [
    { conversationId: "conversation-a", url: "https://example.test/a" },
    { conversationId: "conversation-b", url: "https://example.test/b" },
  ]);

  delayed.get("conversation-b").resolve("link-shown");
  assert.equal(await openingB, "link-shown");

  a.receiveStatusLine(
    {
      context_window: {
        context_window_size: 200_000,
        used_percentage: 37,
        remaining_percentage: 63,
      },
    },
    "conversation-a",
  );
  assert.deepEqual(await readContext(a.adapter), {
    totalWindow: 200_000,
    freeSpace: null,
  });

  delayed.get("conversation-a").reject(new Error("temporary opener failure"));
  await assert.rejects(openingA, /temporary opener failure/);

  assert.equal(
    await a.adapter.openPicker.use("https://example.test/a/retry"),
    "opened",
  );
  assert.deepEqual(calls, [
    { conversationId: "conversation-a", url: "https://example.test/a" },
    { conversationId: "conversation-b", url: "https://example.test/b" },
    {
      conversationId: "conversation-a",
      url: "https://example.test/a/retry",
    },
  ]);
  assert.deepEqual(await readContext(b.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  const app = makeAdapter("conversation-app", "app");
  assert.equal(app.adapter.contextSize.supported, false);
  assert.deepEqual(await readContext(app.adapter), {
    totalWindow: null,
    freeSpace: null,
  });
});
