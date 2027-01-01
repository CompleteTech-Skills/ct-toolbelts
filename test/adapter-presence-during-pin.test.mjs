import assert from "node:assert/strict";
import test from "node:test";
import {
  checkOverlappingPresenceDuringPin,
  checkPresenceDuringPin,
} from "../packages/adapters/src/adapter-presence-during-pin.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeAdapter({
  agent = "codex",
  pinningSupported = true,
  pinningReason = "pinning not supported in this fixture",
  presenceSupported = true,
  presenceReason = "presence not supported in this fixture",
  selectWrites = false,
  selectDestination = { by: "server" },
  deliveryGate = deferred(),
  failDelivery = false,
} = {}) {
  const serverPins = [];
  const writes = [];
  const deliveryStarted = deferred();
  let presenceQueue = [];
  let presenceCalls = 0;

  const adapter = {
    agent,
    pinning: pinningSupported
      ? {
          supported: true,
          use: {
            async select() {
              if (selectWrites) {
                writes.push({ by: "folder", folder: "/unexpected-select" });
              }
              return selectDestination;
            },
            async deliver(received, destination) {
              deliveryStarted.resolve();
              await deliveryGate.promise;
              if (failDelivery) {
                throw new Error("synthetic pin delivery refusal");
              }
              if (destination.by === "server") {
                writes.push({ by: "server" });
                serverPins.push({ ...received });
              } else {
                writes.push({ by: "folder", folder: destination.folder });
              }
            },
          },
        }
      : { supported: false, reason: pinningReason },
    presence: presenceSupported
      ? {
          supported: true,
          use() {
            presenceCalls += 1;
            const next = presenceQueue.shift();
            if (!next) {
              return Promise.reject(new Error("no presence response queued"));
            }
            return next.promise;
          },
        }
      : { supported: false, reason: presenceReason },
  };

  function queuePresenceValue(value) {
    const d = deferred();
    d.resolve(value);
    presenceQueue.push(d);
    return d;
  }

  function queuePresenceRejection(error = new Error("presence read failed")) {
    const d = deferred();
    d.reject(error);
    presenceQueue.push(d);
    return d;
  }

  function queueDeferredPresence() {
    const d = deferred();
    presenceQueue.push(d);
    return d;
  }

  return {
    adapter,
    deliveryGate,
    deliveryStarted,
    queuePresenceValue,
    queuePresenceRejection,
    queueDeferredPresence,
    inspectServerPins: async () => [...serverPins],
    inspectPinWrites: async () => [...writes],
    getPresenceCalls: () => presenceCalls,
  };
}

test("present person becoming absent during suspended pin delivery (succeed)", async () => {
  const fixture = makeFakeAdapter({ agent: "codex" });
  const pin = {
    belt: "review-belt",
    agent: "codex",
    project: "/work/app-a",
  };
  fixture.queuePresenceValue("present");
  fixture.queuePresenceValue("absent");

  const result = await checkPresenceDuringPin(fixture.adapter, {
    pin,
    pinOutcome: "succeed",
    inspectServerPins: fixture.inspectServerPins,
    inspectPinWrites: fixture.inspectPinWrites,
    expectedPresenceReads: [true, false],
    observeWhileSuspended: async ({ readPresence, isDeliverySettled }) => {
      assert.equal(isDeliverySettled(), false);
      assert.equal(await readPresence(), true);
      assert.equal(isDeliverySettled(), false);
      assert.equal(await readPresence(), false);
      assert.equal(isDeliverySettled(), false);
    },
    settlePin: () => fixture.deliveryGate.resolve(),
  });

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.presenceReads, [true, false]);
  assert.deepEqual(result.pinResult, { by: "server" });
  assert.equal(result.selectionWrites, 0);
  assert.equal(result.deliveries, 1);
  assert.deepEqual(await fixture.inspectServerPins(), [pin]);
});

test("rejected presence read followed by recovery while pin delivery fails", async () => {
  const fixture = makeFakeAdapter({
    agent: "claude-code",
    failDelivery: true,
  });
  const pin = {
    belt: "safety-belt",
    agent: "claude-code",
    project: "/work/app-b",
  };
  fixture.queuePresenceRejection(new Error("transient presence error"));
  fixture.queuePresenceValue("present");

  const result = await checkPresenceDuringPin(fixture.adapter, {
    pin,
    pinOutcome: "fail",
    inspectServerPins: fixture.inspectServerPins,
    inspectPinWrites: fixture.inspectPinWrites,
    expectedPresenceReads: [false, true],
    observeWhileSuspended: async ({ readPresence, isDeliverySettled }) => {
      assert.equal(isDeliverySettled(), false);
      assert.equal(await readPresence(), false);
      assert.equal(await readPresence(), true);
      assert.equal(isDeliverySettled(), false);
    },
    settlePin: () => fixture.deliveryGate.resolve(),
  });

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.presenceReads, [false, true]);
  assert.equal(result.pinResult, "rejected");
  assert.equal(result.selectionWrites, 0);
  assert.equal(result.deliveries, 1);
  assert.deepEqual(await fixture.inspectServerPins(), []);
});

test("presence stays independent while pin delivery remains pending", async () => {
  const fixture = makeFakeAdapter({ agent: "codex" });
  const pin = {
    belt: "pending-belt",
    agent: "codex",
    project: "/work/app-pending",
  };
  const firstRead = fixture.queueDeferredPresence();
  const secondRead = fixture.queueDeferredPresence();

  const result = await checkPresenceDuringPin(fixture.adapter, {
    pin,
    pinOutcome: "pending",
    inspectServerPins: fixture.inspectServerPins,
    inspectPinWrites: fixture.inspectPinWrites,
    expectedPresenceReads: [true, false],
    observeWhileSuspended: async ({ readPresence, isDeliverySettled }) => {
      const p1 = readPresence();
      firstRead.resolve("present");
      assert.equal(await p1, true);
      assert.equal(isDeliverySettled(), false);

      const p2 = readPresence();
      secondRead.resolve("absent");
      assert.equal(await p2, false);
      assert.equal(isDeliverySettled(), false);
    },
    releasePendingPin: () => fixture.deliveryGate.resolve(),
  });

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.presenceReads, [true, false]);
  assert.equal(result.pinResult, "pending");
  assert.equal(result.selectionWrites, 0);
  assert.equal(result.deliveries, 1);
});

test("unsupported presence is reported separately while pinning still works", async () => {
  const fixture = makeFakeAdapter({
    agent: "codex",
    presenceSupported: false,
    presenceReason: "agent does not expose presence",
  });
  const pin = {
    belt: "no-presence-belt",
    agent: "codex",
    project: "/work/no-presence",
  };

  const result = await checkPresenceDuringPin(fixture.adapter, {
    pin,
    pinOutcome: "succeed",
    inspectServerPins: fixture.inspectServerPins,
    inspectPinWrites: fixture.inspectPinWrites,
    expectedPresenceReads: [false],
    observeWhileSuspended: async ({ readPresence, isDeliverySettled }) => {
      assert.equal(isDeliverySettled(), false);
      assert.equal(await readPresence(), false);
    },
    settlePin: () => fixture.deliveryGate.resolve(),
  });

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "presence unsupported (agent does not expose presence)",
  ]);
  assert.deepEqual(result.presenceReads, [false]);
  assert.deepEqual(result.pinResult, { by: "server" });
  assert.equal(result.deliveries, 1);
});

test("unsupported pinning is reported separately while presence still works", async () => {
  const fixture = makeFakeAdapter({
    agent: "claude-code",
    pinningSupported: false,
    pinningReason: "agent has no pinning API",
  });
  const pin = {
    belt: "no-pin-belt",
    agent: "claude-code",
    project: "/work/no-pin",
  };
  fixture.queuePresenceValue("present");
  fixture.queuePresenceValue("unknown");

  const result = await checkPresenceDuringPin(fixture.adapter, {
    pin,
    pinOutcome: "succeed",
    inspectServerPins: fixture.inspectServerPins,
    inspectPinWrites: fixture.inspectPinWrites,
    expectedPresenceReads: [true, false],
    observeWhileSuspended: async ({ readPresence }) => {
      assert.equal(await readPresence(), true);
      assert.equal(await readPresence(), false);
    },
  });

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "pinning unsupported (agent has no pinning API)",
  ]);
  assert.deepEqual(result.pinResult, {
    by: "unavailable",
    reason: "agent has no pinning API",
  });
  assert.equal(result.deliveries, 0);
  assert.deepEqual(await fixture.inspectPinWrites(), []);
});

test("selection alone writing to the environment is flagged", async () => {
  const fixture = makeFakeAdapter({
    agent: "codex",
    selectWrites: true,
  });
  const pin = {
    belt: "leaky-select",
    agent: "codex",
    project: "/work/leaky",
  };
  fixture.queuePresenceValue("present");

  const result = await checkPresenceDuringPin(fixture.adapter, {
    pin,
    pinOutcome: "succeed",
    inspectServerPins: fixture.inspectServerPins,
    inspectPinWrites: fixture.inspectPinWrites,
    observeWhileSuspended: async ({ readPresence }) => {
      assert.equal(await readPresence(), true);
    },
    settlePin: () => fixture.deliveryGate.resolve(),
  });

  assert.equal(result.selectionWrites, 1);
  assert.ok(
    result.problems.includes("pinning selection wrote to the environment"),
  );
  assert.ok(result.problems.includes("pinning wrote to an unintended folder"));
});

test("two fake adapters overlap without interfering or sleeping", async () => {
  const leftFixture = makeFakeAdapter({ agent: "codex" });
  const rightFixture = makeFakeAdapter({
    agent: "claude-code",
    failDelivery: true,
  });
  const leftPin = {
    belt: "left-belt",
    agent: "codex",
    project: "/work/left",
  };
  const rightPin = {
    belt: "right-belt",
    agent: "claude-code",
    project: "/work/right",
  };

  const bothEntered = deferred();
  let enteredCount = 0;
  function markEntered() {
    enteredCount += 1;
    if (enteredCount === 2) bothEntered.resolve();
  }

  leftFixture.queuePresenceValue("present");
  leftFixture.queuePresenceValue("absent");
  rightFixture.queuePresenceRejection(new Error("right presence outage"));
  rightFixture.queuePresenceValue("present");

  const result = await checkOverlappingPresenceDuringPin(
    {
      label: "left-codex",
      adapter: leftFixture.adapter,
      options: {
        pin: leftPin,
        pinOutcome: "succeed",
        inspectServerPins: leftFixture.inspectServerPins,
        inspectPinWrites: leftFixture.inspectPinWrites,
        expectedPresenceReads: [true, false],
        observeWhileSuspended: async ({ readPresence, isDeliverySettled }) => {
          markEntered();
          await bothEntered.promise;
          assert.equal(isDeliverySettled(), false);
          assert.equal(await readPresence(), true);
          assert.equal(await readPresence(), false);
          assert.equal(isDeliverySettled(), false);
        },
        settlePin: () => leftFixture.deliveryGate.resolve(),
      },
    },
    {
      label: "right-claude",
      adapter: rightFixture.adapter,
      options: {
        pin: rightPin,
        pinOutcome: "fail",
        inspectServerPins: rightFixture.inspectServerPins,
        inspectPinWrites: rightFixture.inspectPinWrites,
        expectedPresenceReads: [false, true],
        observeWhileSuspended: async ({ readPresence, isDeliverySettled }) => {
          markEntered();
          await bothEntered.promise;
          assert.equal(isDeliverySettled(), false);
          assert.equal(await readPresence(), false);
          assert.equal(await readPresence(), true);
          assert.equal(isDeliverySettled(), false);
        },
        settlePin: () => rightFixture.deliveryGate.resolve(),
      },
    },
  );

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.left.presenceReads, [true, false]);
  assert.deepEqual(result.left.pinResult, { by: "server" });
  assert.deepEqual(result.right.presenceReads, [false, true]);
  assert.equal(result.right.pinResult, "rejected");
  assert.deepEqual(await leftFixture.inspectServerPins(), [leftPin]);
  assert.deepEqual(await rightFixture.inspectServerPins(), []);
});
