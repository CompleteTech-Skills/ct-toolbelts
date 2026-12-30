import assert from "node:assert/strict";
import test from "node:test";
import { startPiSession } from "../packages/adapters/pi/src/extension.ts";

function createRecordingHost() {
  const events = [];
  let active = null;
  return {
    events,
    get active() {
      return active;
    },
    host: {
      registerServer(name, config) {
        const entry = {
          name,
          command: config.command,
          args: [...config.args],
          exposure: config.exposure,
        };
        events.push({ type: "register", ...entry });
        active = entry;
      },
      unregisterServer(name) {
        events.push({ type: "unregister", name });
        if (active?.name === name) active = null;
      },
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function startRecordedSession({
  host,
  mode = "tui",
  sessionId,
  showPicker,
  usage,
}) {
  return startPiSession({
    host,
    context: {
      mode,
      sessionId,
      getContextUsage: () => usage,
    },
    server: { command: "synthetic-pi-server", args: ["--quiet"] },
    showPicker,
    async savePin() {},
  });
}

function expectedRegister(sessionId) {
  return {
    type: "register",
    name: "ct-toolbelts",
    command: "synthetic-pi-server",
    args: ["--quiet", "--session", sessionId],
    exposure: "direct",
  };
}

const expectedUnregister = {
  type: "unregister",
  name: "ct-toolbelts",
};

test("consecutive terminal sessions keep host order and isolate round listeners when a deferred picker resolves", async () => {
  const recording = createRecordingHost();
  const deferredPicker = createDeferred();
  let firstPickerCalls = 0;
  let secondPickerCalls = 0;

  const first = startRecordedSession({
    host: recording.host,
    mode: "tui",
    sessionId: "session-one",
    showPicker() {
      firstPickerCalls++;
      return deferredPicker.promise;
    },
  });

  const firstEvents = [];
  const lateFirstEvents = [];
  const secondEvents = [];
  first.adapter.rounds.use((event) => firstEvents.push(event));

  first.settled();
  assert.deepEqual(firstEvents, [{ sessionId: "session-one" }]);

  assert.equal(first.adapter.openPicker.supported, true);
  const firstPickerPromise = first.adapter.openPicker.use("unused");
  assert.equal(firstPickerCalls, 1);

  first.stop();

  const second = startRecordedSession({
    host: recording.host,
    mode: "tui",
    sessionId: "session-two",
    showPicker: async () => {
      secondPickerCalls++;
    },
  });

  first.adapter.rounds.use((event) => lateFirstEvents.push(event));
  second.adapter.rounds.use((event) => secondEvents.push(event));

  assert.deepEqual(recording.events, [
    expectedRegister("session-one"),
    expectedUnregister,
    expectedRegister("session-two"),
  ]);

  deferredPicker.resolve();
  assert.equal(await firstPickerPromise, "opened");

  assert.deepEqual(recording.events, [
    expectedRegister("session-one"),
    expectedUnregister,
    expectedRegister("session-two"),
  ]);

  first.stop();
  assert.deepEqual(recording.events, [
    expectedRegister("session-one"),
    expectedUnregister,
    expectedRegister("session-two"),
  ]);
  assert.deepEqual(recording.active, {
    name: "ct-toolbelts",
    command: "synthetic-pi-server",
    args: ["--quiet", "--session", "session-two"],
    exposure: "direct",
  });

  first.settled();
  second.settled();

  assert.deepEqual(firstEvents, [{ sessionId: "session-one" }]);
  assert.deepEqual(lateFirstEvents, []);
  assert.deepEqual(secondEvents, [{ sessionId: "session-two" }]);

  assert.equal(second.adapter.openPicker.supported, true);
  assert.equal(await second.adapter.openPicker.use("unused"), "opened");
  assert.equal(secondPickerCalls, 1);

  second.stop();
  second.settled();

  assert.deepEqual(recording.events, [
    expectedRegister("session-one"),
    expectedUnregister,
    expectedRegister("session-two"),
    expectedUnregister,
  ]);
  assert.equal(recording.active, null);
  assert.deepEqual(secondEvents, [{ sessionId: "session-two" }]);
});

test("a rejected deferred picker from the first session does not disrupt the replacement session", async () => {
  const recording = createRecordingHost();
  const deferredPicker = createDeferred();
  let firstPickerCalls = 0;

  const first = startRecordedSession({
    host: recording.host,
    mode: "tui",
    sessionId: "session-reject-one",
    showPicker() {
      firstPickerCalls++;
      return deferredPicker.promise;
    },
  });

  const firstEvents = [];
  const secondEvents = [];
  first.adapter.rounds.use((event) => firstEvents.push(event));

  assert.equal(first.adapter.openPicker.supported, true);
  const firstPickerPromise = first.adapter.openPicker.use("unused");
  assert.equal(firstPickerCalls, 1);

  first.stop();

  const second = startRecordedSession({
    host: recording.host,
    mode: "tui",
    sessionId: "session-reject-two",
    showPicker: async () => {},
  });
  second.adapter.rounds.use((event) => secondEvents.push(event));

  deferredPicker.reject(new Error("picker cancelled"));
  await assert.rejects(firstPickerPromise, /picker cancelled/);

  first.stop();

  assert.deepEqual(recording.events, [
    expectedRegister("session-reject-one"),
    expectedUnregister,
    expectedRegister("session-reject-two"),
  ]);
  assert.deepEqual(recording.active?.args, [
    "--quiet",
    "--session",
    "session-reject-two",
  ]);

  first.settled();
  second.settled();

  assert.deepEqual(firstEvents, []);
  assert.deepEqual(secondEvents, [{ sessionId: "session-reject-two" }]);

  second.stop();
  assert.deepEqual(recording.events, [
    expectedRegister("session-reject-one"),
    expectedUnregister,
    expectedRegister("session-reject-two"),
    expectedUnregister,
  ]);
  assert.equal(recording.active, null);
});

for (const outcome of ["resolve", "reject"]) {
  test(`noninteractive replacement stays intact when first deferred picker ${outcome}s after restart`, async () => {
    const recording = createRecordingHost();
    const deferredPicker = createDeferred();
    let secondPickerCalls = 0;

    const first = startRecordedSession({
      host: recording.host,
      mode: "tui",
      sessionId: `session-tui-${outcome}`,
      showPicker: () => deferredPicker.promise,
    });

    const firstEvents = [];
    const secondEvents = [];
    first.adapter.rounds.use((event) => firstEvents.push(event));

    assert.equal(first.adapter.openPicker.supported, true);
    const firstPickerPromise = first.adapter.openPicker.use("unused");

    first.stop();

    const second = startRecordedSession({
      host: recording.host,
      mode: "rpc",
      sessionId: `session-rpc-${outcome}`,
      showPicker: async () => {
        secondPickerCalls++;
      },
    });
    second.adapter.rounds.use((event) => secondEvents.push(event));

    assert.equal(second.adapter.openPicker.supported, false);

    if (outcome === "resolve") {
      deferredPicker.resolve();
      assert.equal(await firstPickerPromise, "opened");
    } else {
      deferredPicker.reject(new Error("picker failed"));
      await assert.rejects(firstPickerPromise, /picker failed/);
    }

    first.stop();

    assert.deepEqual(recording.events, [
      expectedRegister(`session-tui-${outcome}`),
      expectedUnregister,
      expectedRegister(`session-rpc-${outcome}`),
    ]);
    assert.deepEqual(recording.active?.args, [
      "--quiet",
      "--session",
      `session-rpc-${outcome}`,
    ]);
    assert.equal(secondPickerCalls, 0);

    first.settled();
    second.settled();

    assert.deepEqual(firstEvents, []);
    assert.deepEqual(secondEvents, [{ sessionId: `session-rpc-${outcome}` }]);

    second.stop();
    assert.deepEqual(recording.events, [
      expectedRegister(`session-tui-${outcome}`),
      expectedUnregister,
      expectedRegister(`session-rpc-${outcome}`),
      expectedUnregister,
    ]);
    assert.equal(recording.active, null);
  });
}
