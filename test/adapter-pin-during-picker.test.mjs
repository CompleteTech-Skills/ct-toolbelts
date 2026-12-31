import assert from "node:assert/strict";
import test from "node:test";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { pinDuringPickerProblems } from "../packages/adapters/src/adapter-pin-during-picker.ts";

const pin = {
  belt: "design-review",
  agent: "codex",
  project: "/work/review-app",
};
const unsupported = {
  supported: false,
  reason: "pinning is not available in this agent",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function makeAdapter({ page, storage, picker = "opened", supported = true }) {
  const state = {
    pickerCalls: [],
    deliveries: [],
    storedPins: [],
    folderWrites: 0,
  };
  const adapter = {
    agent: pin.agent,
    openPicker: {
      supported: true,
      async use(url) {
        state.pickerCalls.push({ url, outcome: "pending" });
        const index = state.pickerCalls.length - 1;
        const outcome = await page.promise;
        state.pickerCalls[index] = { url, outcome };
        return outcome;
      },
    },
    contextSize: unsupported,
    rounds: unsupported,
    pinning: supported
      ? {
          supported: true,
          use: {
            async select() {
              return { by: "server" };
            },
            async deliver(received, destination) {
              const record = {
                pin: { ...received },
                destination: { ...destination },
                outcome: "pending",
              };
              state.deliveries.push(record);
              try {
                await storage.promise;
                state.storedPins.push({ ...received });
                record.outcome = "stored";
              } catch {
                record.outcome = "refused";
                throw new Error("synthetic storage refusal");
              }
            },
          },
        }
      : unsupported,
    reload: unsupported,
    presence: unsupported,
  };
  return { adapter, state, picker };
}

async function oneTurn() {
  await Promise.resolve();
  await Promise.resolve();
}

for (const first of ["page", "storage"]) {
  test(`pin started from open picker settles when ${first} completes first`, async () => {
    const page = deferred();
    const storage = deferred();
    const { adapter, state } = makeAdapter({ page, storage });
    const open = adapter.openPicker.use("http://127.0.0.1:1/picker");
    const resultPromise = pinBelt(adapter, pin);
    let callerResults = 0;
    const observedResult = resultPromise.then((result) => {
      callerResults += 1;
      return result;
    });

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.pickerCalls.length, 1);
    assert.equal(state.pickerCalls[0].outcome, "pending");
    assert.equal(state.deliveries.length, 1);
    assert.equal(state.deliveries[0].outcome, "pending");
    assert.deepEqual(state.deliveries[0].pin, pin);
    assert.deepEqual(state.deliveries[0].destination, { by: "server" });

    if (first === "page") {
      page.resolve("opened");
      assert.equal(await open, "opened");
      await oneTurn();
      assert.equal(callerResults, 0);
      storage.resolve();
    } else {
      storage.resolve();
      assert.deepEqual(await observedResult, { by: "server" });
      assert.equal(callerResults, 1);
      assert.equal(state.pickerCalls[0].outcome, "pending");
      page.resolve("opened");
      assert.equal(await open, "opened");
    }

    assert.deepEqual(await observedResult, { by: "server" });
    await oneTurn();
    assert.equal(callerResults, 1);
    assert.deepEqual(state.storedPins, [pin]);
    assert.deepEqual(pinDuringPickerProblems(pin, state, { by: "server" }), []);
  });
}

test("refused storage rejects once and a later retry stores the exact pin", async () => {
  const page = deferred();
  const refused = deferred();
  const accepted = deferred();
  let attempt = 0;
  const { adapter, state } = makeAdapter({ page, storage: refused });
  adapter.pinning.use.deliver = async (received, destination) => {
    const storage = attempt++ === 0 ? refused : accepted;
    const record = {
      pin: { ...received },
      destination: { ...destination },
      outcome: "pending",
    };
    state.deliveries.push(record);
    try {
      await storage.promise;
      state.storedPins.push({ ...received });
      record.outcome = "stored";
    } catch {
      record.outcome = "refused";
      throw new Error("synthetic storage refusal");
    }
  };
  const open = adapter.openPicker.use("http://127.0.0.1:2/picker");
  const first = pinBelt(adapter, pin);
  let firstSettlements = 0;
  const firstObserved = first.then(
    () => {
      firstSettlements += 1;
    },
    () => {
      firstSettlements += 1;
    },
  );
  refused.reject(new Error("read-only fake server"));
  await assert.rejects(first, /synthetic storage refusal/);
  await firstObserved;
  await oneTurn();
  assert.equal(firstSettlements, 1);

  const retry = pinBelt(adapter, pin);
  let retrySettlements = 0;
  const retryObserved = retry.then((result) => {
    retrySettlements += 1;
    return result;
  });
  accepted.resolve();
  assert.deepEqual(await retryObserved, { by: "server" });
  assert.equal(retrySettlements, 1);
  page.resolve("opened");
  assert.equal(await open, "opened");
  assert.deepEqual(state.storedPins, [pin]);
  assert.deepEqual(
    state.deliveries.map((entry) => entry.outcome),
    ["refused", "stored"],
  );
  assert.deepEqual(pinDuringPickerProblems(pin, state, { by: "server" }), []);
});

test("unsupported pinning does not deliver and link-shown is retained", async () => {
  const page = deferred();
  const storage = deferred();
  const { adapter, state } = makeAdapter({ page, storage, supported: false });
  const open = adapter.openPicker.use("http://127.0.0.1:3/picker");
  assert.deepEqual(await pinBelt(adapter, pin), {
    by: "unavailable",
    reason: unsupported.reason,
  });
  assert.equal(state.deliveries.length, 0);
  page.resolve("link-shown");
  assert.equal(await open, "link-shown");
  assert.deepEqual(state.pickerCalls, [
    { url: "http://127.0.0.1:3/picker", outcome: "link-shown" },
  ]);
});

test("a fake that silently drops delivery is detected by injected observers", () => {
  const observation = {
    pickerCalls: [{ url: "http://127.0.0.1:4/picker", outcome: "opened" }],
    deliveries: [],
    storedPins: [],
    folderWrites: 0,
  };
  assert.deepEqual(
    pinDuringPickerProblems(pin, observation, { by: "server" }),
    [
      "successful pin was not stored exactly once on the server",
      "successful pin did not complete exactly one delivery",
    ],
  );
});

test("an unexpected server pin is reported alongside the expected pin", () => {
  const observation = {
    pickerCalls: [{ url: "http://127.0.0.1:5/picker", outcome: "opened" }],
    deliveries: [{ pin, destination: { by: "server" }, outcome: "stored" }],
    storedPins: [pin, { ...pin, belt: "other-belt" }],
    folderWrites: 0,
  };

  assert.deepEqual(
    pinDuringPickerProblems(pin, observation, { by: "server" }),
    ["successful pin was not stored exactly once on the server"],
  );
});
