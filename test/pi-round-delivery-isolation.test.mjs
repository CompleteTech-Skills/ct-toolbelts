import assert from "node:assert/strict";
import test from "node:test";
import { startPiSession } from "../packages/adapters/pi/src/extension.ts";

test("isolates Pi round listener failures and stops delivery once", async () => {
  const registrations = [];
  const unregistrations = [];
  const host = {
    registerServer(name, config) {
      registrations.push({ name, config });
    },
    unregisterServer(name) {
      unregistrations.push(name);
    },
  };
  const session = startPiSession({
    host,
    context: {
      mode: "tui",
      sessionId: "session-rounds",
      getContextUsage: () => undefined,
    },
    server: { command: "node", args: ["server.js"] },
    showPicker: async () => {},
    savePin: async () => {},
  });

  const firstListenerEvents = [];
  const secondListenerEvents = [];
  let disposeFirst;
  disposeFirst = session.adapter.rounds.use((event) => {
    firstListenerEvents.push(event);
    if (firstListenerEvents.length === 1) {
      throw new Error("first listener failed");
    }
    disposeFirst();
  });
  session.adapter.rounds.use((event) => {
    secondListenerEvents.push(event);
    if (secondListenerEvents.length === 1) {
      return Promise.reject(new Error("second listener failed"));
    }
  });

  session.settled();
  assert.deepEqual(firstListenerEvents, [{ sessionId: "session-rounds" }]);
  assert.deepEqual(secondListenerEvents, [{ sessionId: "session-rounds" }]);

  session.settled();
  assert.deepEqual(firstListenerEvents, [
    { sessionId: "session-rounds" },
    { sessionId: "session-rounds" },
  ]);
  assert.deepEqual(secondListenerEvents, [
    { sessionId: "session-rounds" },
    { sessionId: "session-rounds" },
  ]);

  session.stop();
  session.stop();
  session.settled();
  assert.equal(firstListenerEvents.length, 2);
  assert.equal(secondListenerEvents.length, 2);
  assert.deepEqual(unregistrations, ["ct-toolbelts"]);
  assert.equal(registrations.length, 1);
});
