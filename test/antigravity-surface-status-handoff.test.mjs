import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";

function status(size, used, remaining) {
  return {
    context_window: {
      context_window_size: size,
      used_percentage: used,
      remaining_percentage: remaining,
    },
  };
}

test("Antigravity surface handoff isolates status during delayed app opening", async () => {
  let releaseAppOpen;
  const appOpenDelay = new Promise((resolve) => {
    releaseAppOpen = resolve;
  });
  const opened = [];
  const make = (surface, conversationId, openPage) =>
    createAntigravityAdapter({
      surface,
      conversationId,
      openPage,
      savePin: async () => {},
    });

  const app = make("app", "conversation-a", async (url) => {
    opened.push({ surface: "app", url });
    await appOpenDelay;
    return "opened";
  });
  const terminalB = make("terminal", "conversation-b", async (url) => {
    opened.push({ surface: "terminal-b", url });
    return "opened";
  });

  const openingApp = app.adapter.openPicker.use("app://synthetic-a");
  assert.deepEqual(opened, [{ surface: "app", url: "app://synthetic-a" }]);
  assert.equal(app.adapter.contextSize.supported, false);
  assert.match(
    app.adapter.contextSize.reason,
    /does not share the context window/i,
  );

  terminalB.receiveStatusLine(status(96_000, 24, 76), "conversation-b");
  assert.deepEqual(await readContext(terminalB.adapter), {
    totalWindow: 96_000,
    freeSpace: null,
  });
  assert.equal(
    await terminalB.adapter.openPicker.use("terminal://b"),
    "opened",
  );

  const terminalA = make("terminal", "conversation-a", async (url) => {
    opened.push({ surface: "terminal-a", url });
    return "opened";
  });
  assert.equal(
    await terminalA.adapter.openPicker.use("terminal://a"),
    "opened",
  );
  // App status can arrive while its picker opener is still pending. It does
  // not make the app surface claim a context report.
  app.receiveStatusLine(status(128_000, 31, 69), "conversation-a");
  assert.deepEqual(await readContext(app.adapter), {
    totalWindow: null,
    freeSpace: null,
  });
  assert.deepEqual(await readContext(terminalA.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  terminalA.receiveStatusLine(status(128_000, 31, 69), "conversation-a");
  terminalB.receiveStatusLine(status(80_000, 50, 50), "conversation-b");
  assert.deepEqual(await readContext(terminalA.adapter), {
    totalWindow: 128_000,
    freeSpace: null,
  });
  assert.deepEqual(await readContext(terminalB.adapter), {
    totalWindow: 80_000,
    freeSpace: null,
  });

  const recreatedTerminalA = make("terminal", "conversation-a", async (url) => {
    opened.push({ surface: "terminal-a-recreated", url });
    return "opened";
  });
  assert.deepEqual(await readContext(recreatedTerminalA.adapter), {
    totalWindow: null,
    freeSpace: null,
  });
  recreatedTerminalA.receiveStatusLine(
    status(144_000, 10, 90),
    "conversation-a",
  );
  assert.deepEqual(await readContext(recreatedTerminalA.adapter), {
    totalWindow: 144_000,
    freeSpace: null,
  });
  assert.deepEqual(await readContext(terminalB.adapter), {
    totalWindow: 80_000,
    freeSpace: null,
  });

  releaseAppOpen();
  assert.equal(await openingApp, "opened");
  assert.deepEqual(opened, [
    { surface: "app", url: "app://synthetic-a" },
    { surface: "terminal-b", url: "terminal://b" },
    { surface: "terminal-a", url: "terminal://a" },
  ]);
});
