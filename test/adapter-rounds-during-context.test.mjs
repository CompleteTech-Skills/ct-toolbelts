import assert from "node:assert/strict";
import test from "node:test";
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

function syntheticAdapter(contextSize) {
  const listeners = new Set();
  const calls = { context: 0, reload: 0, select: 0, deliver: 0 };
  const adapter = {
    agent: "claude-code",
    openPicker: { supported: false, reason: "not used" },
    contextSize: {
      supported: contextSize.supported,
      ...(contextSize.supported
        ? {
            use: () => {
              calls.context += 1;
              return contextSize.use();
            },
          }
        : { reason: contextSize.reason }),
    },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    pinning: {
      supported: true,
      use: {
        select: async () => {
          calls.select += 1;
          return { by: "server" };
        },
        deliver: async () => {
          calls.deliver += 1;
        },
      },
    },
    reload: {
      supported: true,
      use: async () => {
        calls.reload += 1;
        return "reloaded";
      },
    },
    presence: { supported: false, reason: "not used" },
  };
  return {
    adapter,
    calls,
    finishRound(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
  };
}

test("round listeners remain independent while context reads are pending", async (t) => {
  await t.test(
    "successful read preserves its snapshot and round order",
    async () => {
      const measurement = deferred();
      const synthetic = syntheticAdapter({
        supported: true,
        use: () => measurement.promise,
      });
      const deliveries = [];
      const disposeFirst = synthetic.adapter.rounds.use((event) => {
        deliveries.push(["first", event.sessionId]);
      });
      const disposeSecond = synthetic.adapter.rounds.use((event) => {
        deliveries.push(["second", event.sessionId]);
      });

      const pendingRead = readContext(synthetic.adapter);
      synthetic.finishRound("session-a");
      disposeFirst();
      synthetic.finishRound("session-b");

      const report = { totalWindow: 120_000, freeSpace: 80_000 };
      measurement.resolve(report);
      const snapshot = await pendingRead;
      report.totalWindow = 1;
      report.freeSpace = 2;

      assert.deepEqual(snapshot, { totalWindow: 120_000, freeSpace: 80_000 });
      assert.deepEqual(deliveries, [
        ["first", "session-a"],
        ["second", "session-a"],
        ["second", "session-b"],
      ]);

      const nextMeasurement = deferred();
      synthetic.adapter.contextSize.use = () => {
        synthetic.calls.context += 1;
        return nextMeasurement.promise;
      };
      const freshRead = readContext(synthetic.adapter);
      synthetic.finishRound("session-c");
      disposeSecond();
      synthetic.finishRound("session-d");
      nextMeasurement.resolve({ totalWindow: 90_000, freeSpace: 40_000 });
      assert.deepEqual(await freshRead, {
        totalWindow: 90_000,
        freeSpace: 40_000,
      });
      assert.deepEqual(deliveries.slice(3), [["second", "session-c"]]);
      assert.deepEqual(synthetic.calls, {
        context: 2,
        reload: 0,
        select: 0,
        deliver: 0,
      });
    },
  );

  await t.test(
    "rejected read leaves round delivery and later reads usable",
    async () => {
      const measurement = deferred();
      const synthetic = syntheticAdapter({
        supported: true,
        use: () => measurement.promise,
      });
      const deliveries = [];
      const dispose = synthetic.adapter.rounds.use((event) => {
        deliveries.push(event.sessionId);
      });

      const pendingRead = readContext(synthetic.adapter);
      synthetic.finishRound("rejected-session");
      measurement.reject(new Error("measurement failed"));
      await assert.rejects(pendingRead, /measurement failed/);

      const freshMeasurement = deferred();
      synthetic.adapter.contextSize.use = () => {
        synthetic.calls.context += 1;
        return freshMeasurement.promise;
      };
      const freshRead = readContext(synthetic.adapter);
      synthetic.finishRound("after-rejection");
      freshMeasurement.resolve({ totalWindow: 64_000, freeSpace: null });
      assert.deepEqual(await freshRead, {
        totalWindow: 64_000,
        freeSpace: null,
      });
      dispose();
      synthetic.finishRound("after-disposal");

      assert.deepEqual(deliveries, ["rejected-session", "after-rejection"]);
      assert.deepEqual(synthetic.calls, {
        context: 2,
        reload: 0,
        select: 0,
        deliver: 0,
      });
    },
  );

  await t.test(
    "unsupported context reports nulls without affecting rounds",
    async () => {
      const synthetic = syntheticAdapter({
        supported: false,
        reason: "context unavailable",
      });
      const deliveries = [];
      const dispose = synthetic.adapter.rounds.use((event) => {
        deliveries.push(event.sessionId);
      });

      assert.deepEqual(await readContext(synthetic.adapter), {
        totalWindow: null,
        freeSpace: null,
      });
      synthetic.finishRound("unsupported-session");
      dispose();
      synthetic.finishRound("after-disposal");

      assert.deepEqual(deliveries, ["unsupported-session"]);
      assert.deepEqual(synthetic.calls, {
        context: 0,
        reload: 0,
        select: 0,
        deliver: 0,
      });
    },
  );
});
