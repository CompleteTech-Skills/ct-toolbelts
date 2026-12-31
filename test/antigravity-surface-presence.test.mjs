import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSurface(surface, conversationId, presence) {
  const statusCalls = [];
  const created = createAntigravityAdapter({
    surface,
    conversationId,
    openPage: async () => "link-shown",
    savePin: async () => {},
    ...(presence ? { presence } : {}),
  });

  return {
    adapter: created.adapter,
    statusCalls,
    receiveStatusLine(raw, id) {
      statusCalls.push({ raw, id });
      created.receiveStatusLine(raw, id);
    },
  };
}

test("Antigravity app and terminal keep presence capabilities independent", async () => {
  const conversationId = "shared-conversation";
  const appFirst = deferred();
  const terminalFirst = deferred();
  const appCalls = [];
  const terminalCalls = [];
  const app = makeSurface("app", conversationId, () => {
    appCalls.push("app-first");
    return appFirst.promise;
  });
  const terminal = makeSurface("terminal", conversationId, () => {
    terminalCalls.push("terminal-first");
    return terminalFirst.promise;
  });

  const appRead = personIsPresent(app.adapter);
  const terminalRead = personIsPresent(terminal.adapter);
  assert.deepEqual(appCalls, ["app-first"]);
  assert.deepEqual(terminalCalls, ["terminal-first"]);

  // Resolve in reverse order: each in-flight read must retain its own surface.
  terminalFirst.resolve("present");
  assert.equal(await terminalRead, true);
  appFirst.resolve("absent");
  assert.equal(await appRead, false);

  const appUnknown = makeSurface("app", conversationId, async () => "unknown");
  const terminalRejected = makeSurface("terminal", conversationId, async () => {
    throw new Error("synthetic presence failure");
  });
  assert.equal(await personIsPresent(appUnknown.adapter), false);
  assert.equal(await personIsPresent(terminalRejected.adapter), false);

  const appRecreated = makeSurface("app", conversationId);
  assert.equal(appRecreated.adapter.presence.supported, false);
  assert.equal(await personIsPresent(appRecreated.adapter), false);

  terminal.receiveStatusLine(
    { context_window: { context_window_size: 128_000 } },
    conversationId,
  );
  terminal.receiveStatusLine(
    { context_window: { context_window_size: 999_000 } },
    "another-conversation",
  );
  assert.deepEqual(await readContext(terminal.adapter), {
    totalWindow: 128_000,
    freeSpace: null,
  });
  assert.deepEqual(await readContext(appRecreated.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Recreating the app with no presence callback does not change terminal
  // capabilities or route status data into the app adapter.
  const terminalAfterAppRecreation = personIsPresent(terminal.adapter);
  assert.equal(await terminalAfterAppRecreation, true);
  assert.deepEqual(terminalCalls, ["terminal-first", "terminal-first"]);
  assert.deepEqual(appCalls, ["app-first"]);
  assert.equal(terminal.statusCalls.length, 2);
  assert.equal(appRecreated.statusCalls.length, 0);
});
