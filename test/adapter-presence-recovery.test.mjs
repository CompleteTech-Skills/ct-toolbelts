import assert from "node:assert/strict";
import test from "node:test";
import { personIsPresent } from "../packages/adapters/src/adapter-contract.ts";

const AGENT_IDS = ["claude-code", "codex", "antigravity", "pi"];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDouble(agent, presence) {
  const unrelatedCalls = [];
  const forbid = (hook) => () => {
    unrelatedCalls.push(hook);
    throw new Error(`unexpected unrelated hook call: ${hook}`);
  };
  const adapter = {
    agent,
    openPicker: { supported: true, use: async () => forbid("openPicker")() },
    contextSize: { supported: true, use: async () => forbid("contextSize")() },
    rounds: { supported: true, use: forbid("rounds") },
    pinning: {
      supported: true,
      use: {
        select: async () => forbid("pinning.select")(),
        deliver: async () => forbid("pinning.deliver")(),
      },
    },
    reload: { supported: true, use: async () => forbid("reload")() },
    presence,
  };
  return { adapter, unrelatedCalls };
}

test("repeated personIsPresent calls follow loss and recovery for every agent id", async (t) => {
  for (const agent of AGENT_IDS) {
    await t.test(agent, async () => {
      const observations = [
        { type: "value", value: "present", expected: true },
        { type: "value", value: "unknown", expected: false },
        { type: "value", value: "absent", expected: false },
        { type: "value", value: "present", expected: true },
        {
          type: "reject",
          error: new Error("synthetic presence failure"),
          expected: false,
        },
        {
          type: "reject",
          error: "synthetic non-error rejection",
          expected: false,
        },
        { type: "value", value: "unknown", expected: false },
        { type: "value", value: "absent", expected: false },
        { type: "value", value: "present", expected: true },
      ];
      let calls = 0;
      const { adapter, unrelatedCalls } = makeDouble(agent, {
        supported: true,
        async use() {
          const step = observations[calls];
          calls += 1;
          if (!step) {
            throw new Error("unexpected extra presence call");
          }
          if (step.type === "reject") {
            throw step.error;
          }
          return step.value;
        },
      });

      const results = [];
      for (let i = 0; i < observations.length; i += 1) {
        results.push(await personIsPresent(adapter));
      }

      assert.equal(calls, observations.length);
      assert.deepEqual(
        results,
        observations.map((step) => step.expected),
      );
      assert.deepEqual(unrelatedCalls, []);
    });
  }
});

test("synchronous throw in presence reporting returns false and recovers without borrowing", async () => {
  let calls = 0;
  const { adapter, unrelatedCalls } = makeDouble("codex", {
    supported: true,
    use() {
      calls += 1;
      if (calls === 1) return Promise.resolve("present");
      if (calls === 2) throw new Error("synthetic synchronous throw");
      return Promise.resolve("present");
    },
  });

  assert.equal(await personIsPresent(adapter), true);
  assert.equal(await personIsPresent(adapter), false);
  assert.equal(await personIsPresent(adapter), true);
  assert.equal(calls, 3);
  assert.deepEqual(unrelatedCalls, []);
});

test("two sessions with overlapping delayed observations resolved in reverse order", async (t) => {
  for (const agent of AGENT_IDS) {
    await t.test(agent, async () => {
      const firstDeferred = createDeferred();
      const secondDeferred = createDeferred();
      const sessionA = makeDouble(agent, {
        supported: true,
        use: () => firstDeferred.promise,
      });
      const sessionB = makeDouble(agent, {
        supported: true,
        use: () => secondDeferred.promise,
      });

      const settledOrder = [];
      const pendingA = personIsPresent(sessionA.adapter).then((value) => {
        settledOrder.push(["session-a", value]);
        return value;
      });
      const pendingB = personIsPresent(sessionB.adapter).then((value) => {
        settledOrder.push(["session-b", value]);
        return value;
      });

      secondDeferred.resolve("absent");
      assert.equal(await pendingB, false);

      firstDeferred.resolve("present");
      assert.equal(await pendingA, true);

      assert.deepEqual(settledOrder, [
        ["session-b", false],
        ["session-a", true],
      ]);
      assert.deepEqual(sessionA.unrelatedCalls, []);
      assert.deepEqual(sessionB.unrelatedCalls, []);
    });
  }
});

test("two sessions keep results isolated when the later observation rejects first", async () => {
  const firstDeferred = createDeferred();
  const secondDeferred = createDeferred();
  const sessionA = makeDouble("claude-code", {
    supported: true,
    use: () => firstDeferred.promise,
  });
  const sessionB = makeDouble("antigravity", {
    supported: true,
    use: () => secondDeferred.promise,
  });

  const pendingA = personIsPresent(sessionA.adapter);
  const pendingB = personIsPresent(sessionB.adapter);

  secondDeferred.reject(new Error("synthetic unavailable session"));
  assert.equal(await pendingB, false);

  firstDeferred.resolve("present");
  assert.equal(await pendingA, true);

  assert.deepEqual(sessionA.unrelatedCalls, []);
  assert.deepEqual(sessionB.unrelatedCalls, []);
});

test("overlapping delayed observations on one adapter resolve in reverse order without borrowing", async () => {
  const deferreds = [
    createDeferred(),
    createDeferred(),
    createDeferred(),
    createDeferred(),
  ];
  let calls = 0;
  const { adapter, unrelatedCalls } = makeDouble("pi", {
    supported: true,
    use: () => {
      const next = deferreds[calls];
      calls += 1;
      return next.promise;
    },
  });

  const p1 = personIsPresent(adapter);
  const p2 = personIsPresent(adapter);
  const p3 = personIsPresent(adapter);
  const p4 = personIsPresent(adapter);

  assert.equal(calls, 4);

  deferreds[3].resolve("present");
  assert.equal(await p4, true);

  deferreds[2].reject(new Error("synthetic drop"));
  assert.equal(await p3, false);

  deferreds[1].resolve("unknown");
  assert.equal(await p2, false);

  deferreds[0].resolve("present");
  assert.equal(await p1, true);

  assert.deepEqual(unrelatedCalls, []);
});

test("unsupported presence always returns false without firing unrelated hooks", async (t) => {
  for (const agent of AGENT_IDS) {
    await t.test(agent, async () => {
      const { adapter, unrelatedCalls } = makeDouble(agent, {
        supported: false,
        reason: "synthetic unsupported presence",
      });

      assert.equal(await personIsPresent(adapter), false);
      assert.equal(await personIsPresent(adapter), false);
      assert.equal(await personIsPresent(adapter), false);
      assert.deepEqual(unrelatedCalls, []);
    });
  }
});

test("transitioning from supported to unsupported and back never borrows earlier presence", async () => {
  let supportedCalls = 0;
  const { adapter, unrelatedCalls } = makeDouble("claude-code", {
    supported: true,
    async use() {
      supportedCalls += 1;
      return "present";
    },
  });

  assert.equal(await personIsPresent(adapter), true);

  adapter.presence = {
    supported: false,
    reason: "synthetic reporting paused",
  };
  assert.equal(await personIsPresent(adapter), false);
  assert.equal(await personIsPresent(adapter), false);

  adapter.presence = {
    supported: true,
    async use() {
      supportedCalls += 1;
      return "present";
    },
  };
  assert.equal(await personIsPresent(adapter), true);
  assert.equal(supportedCalls, 2);
  assert.deepEqual(unrelatedCalls, []);
});
