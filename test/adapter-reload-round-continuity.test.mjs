import test from "node:test";
import assert from "node:assert/strict";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function supported(use) {
  return { supported: true, use };
}

function unsupported(reason) {
  return { supported: false, reason };
}

function createFakeAdapter(agent, reloadResult) {
  const listeners = new Set();
  const reloadGate = deferred();
  let reloadCalls = 0;

  const adapter = {
    agent,
    openPicker: unsupported("not needed in this scenario"),
    contextSize: unsupported("not needed in this scenario"),
    rounds: supported((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    pinning: unsupported("not needed in this scenario"),
    reload:
      reloadResult === "unsupported"
        ? unsupported("reload is unavailable")
        : supported(() => {
            reloadCalls += 1;
            return reloadGate.promise;
          }),
    presence: unsupported("not needed in this scenario"),
  };

  return {
    adapter,
    finishReload() {
      reloadGate.resolve(reloadResult);
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event);
    },
    listenerCount() {
      return listeners.size;
    },
    reloadCalls() {
      return reloadCalls;
    },
  };
}

function createEventLog() {
  const events = [];
  return {
    events,
    async record(event) {
      events.push(event);
      return event;
    },
  };
}

test("round subscriptions continue across pending reloads for all shared adapter IDs", async (t) => {
  const scenarios = [
    ["claude-code", "reloaded"],
    ["codex", "new-session-needed"],
    ["antigravity", "unsupported"],
    ["pi", "reloaded"],
  ];

  for (const [agent, reloadResult] of scenarios) {
    await t.test(`${agent}: ${reloadResult}`, async () => {
      const fake = createFakeAdapter(agent, reloadResult);
      const original = createEventLog();
      const originalSession = `${agent}-session-original`;
      const initial = subscribeRoundEvents({
        adapter: fake.adapter,
        sessionId: originalSession,
        events: original,
      });
      assert.equal(initial.subscribed, true);
      assert.equal(fake.listenerCount(), 1);

      fake.emit({ sessionId: originalSession });
      fake.emit({ sessionId: "another-session" });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(original.events, [{ type: "round-end" }]);

      if (reloadResult === "unsupported") {
        assert.deepEqual(fake.adapter.reload, {
          supported: false,
          reason: "reload is unavailable",
        });
        fake.emit({ sessionId: originalSession });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(original.events, [
          { type: "round-end" },
          { type: "round-end" },
        ]);
      } else {
        let reloadSettled = false;
        const reload = fake.adapter.reload.use().then((result) => {
          reloadSettled = true;
          return result;
        });
        assert.equal(fake.reloadCalls(), 1);
        assert.equal(reloadSettled, false);

        fake.emit({ sessionId: originalSession });
        fake.emit({ sessionId: "another-session" });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(original.events, [
          { type: "round-end" },
          { type: "round-end" },
        ]);
        assert.equal(reloadSettled, false);

        fake.finishReload();
        assert.equal(await reload, reloadResult);
        assert.equal(reloadSettled, true);

        fake.emit({ sessionId: originalSession });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(original.events, [
          { type: "round-end" },
          { type: "round-end" },
          { type: "round-end" },
        ]);

        if (reloadResult === "new-session-needed") {
          const replacement = createEventLog();
          const replacementSession = `${agent}-session-replacement`;
          const next = subscribeRoundEvents({
            adapter: fake.adapter,
            sessionId: replacementSession,
            events: replacement,
          });
          assert.equal(next.subscribed, true);
          assert.equal(fake.listenerCount(), 2);
          assert.deepEqual(replacement.events, []);

          fake.emit({ sessionId: originalSession });
          fake.emit({ sessionId: replacementSession });
          await new Promise((resolve) => setImmediate(resolve));
          assert.deepEqual(original.events, [
            { type: "round-end" },
            { type: "round-end" },
            { type: "round-end" },
            { type: "round-end" },
          ]);
          assert.deepEqual(replacement.events, [{ type: "round-end" }]);

          await next.dispose();
          assert.equal(fake.listenerCount(), 1);
          fake.emit({ sessionId: replacementSession });
          await new Promise((resolve) => setImmediate(resolve));
          assert.deepEqual(replacement.events, [{ type: "round-end" }]);
        }
      }

      await initial.dispose();
      assert.equal(fake.listenerCount(), 0);
      const eventCountAfterDispose = original.events.length;
      fake.emit({ sessionId: originalSession });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(original.events.length, eventCountAfterDispose);
    });
  }
});
