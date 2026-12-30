import assert from "node:assert/strict";
import test from "node:test";
import { startPiSession } from "../packages/adapters/pi/src/extension.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

function setup({ mode = "tui", sessionId = "session-a", usage } = {}) {
  const registrations = [];
  const unregistrations = [];
  const pins = [];
  let pickerCalls = 0;
  const host = {
    registerServer(name, config) {
      registrations.push({ name, config });
    },
    unregisterServer(name) {
      unregistrations.push(name);
    },
  };
  const context = {
    mode,
    sessionId,
    getContextUsage: () => usage,
  };
  const session = startPiSession({
    host,
    context,
    server: { command: "node", args: ["server.js", "--quiet"] },
    async showPicker() {
      pickerCalls++;
    },
    async savePin(pin) {
      pins.push({ ...pin });
    },
  });
  return {
    ...session,
    registrations,
    unregistrations,
    pins,
    get pickerCalls() {
      return pickerCalls;
    },
  };
}

test("passes the shared adapter checks", async () => {
  const instance = setup();
  const problems = await checkAdapter(instance.adapter, {
    endRound: () => instance.settled(),
    inspectServerPins: async () => instance.pins,
    inspectPinWrites: async () => instance.pins.map(() => ({ by: "server" })),
  });
  assert.deepEqual(problems, []);
});

test("shows the six tools directly", () => {
  const { registrations } = setup();
  assert.deepEqual(registrations, [
    {
      name: "ct-toolbelts",
      config: {
        command: "node",
        args: ["server.js", "--quiet", "--session", "session-a"],
        exposure: "direct",
      },
    },
  ]);
});

test("two sessions get different server arguments", () => {
  const first = setup({ sessionId: "first" });
  const second = setup({ sessionId: "second" });
  assert.notDeepEqual(
    first.registrations[0].config.args,
    second.registrations[0].config.args,
  );
  assert.equal(first.registrations[0].config.args.at(-1), "first");
  assert.equal(second.registrations[0].config.args.at(-1), "second");
});

test("a blank session is refused", () => {
  assert.throws(() => setup({ sessionId: " \t " }), /session id/i);
  assert.throws(() => setup({ sessionId: "bad\nname" }), /session id/i);
});

test("no keyboard screen outside the terminal", async () => {
  const terminal = setup();
  assert.equal(terminal.adapter.openPicker.supported, true);
  assert.equal(await terminal.adapter.openPicker.use("unused"), "opened");
  assert.equal(terminal.pickerCalls, 1);

  const rpc = setup({ mode: "rpc" });
  assert.equal(rpc.adapter.openPicker.supported, false);
  assert.equal(rpc.pickerCalls, 0);
});

test("null tokens stay unknown", async () => {
  const instance = setup({ usage: { contextWindow: 100, tokens: null } });
  assert.deepEqual(await instance.adapter.contextSize.use(), {
    totalWindow: 100,
    freeSpace: null,
  });
  const missing = setup();
  assert.deepEqual(await missing.adapter.contextSize.use(), {
    totalWindow: null,
    freeSpace: null,
  });
});

test("stop cleans up once", () => {
  const instance = setup();
  const events = [];
  instance.adapter.rounds.use((event) => events.push(event));
  instance.stop();
  instance.stop();
  instance.settled();
  assert.deepEqual(instance.unregistrations, ["ct-toolbelts"]);
  assert.deepEqual(events, []);
});
