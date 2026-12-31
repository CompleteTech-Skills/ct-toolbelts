import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { openPickerWithOutcome } from "../packages/adapters/src/adapter-picker-outcomes.ts";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

const agentIds = ["claude-code", "codex", "antigravity", "pi"];
const unsupported = { supported: false, reason: "unsupported by this fixture" };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAdapter(agent, { contextSize, presence, openPicker, reload }) {
  const listeners = new Set();
  const calls = { contextSize: 0, presence: 0, picker: 0, reload: 0 };
  return {
    calls,
    adapter: {
      agent,
      openPicker: openPicker
        ? {
            supported: true,
            async use(url) {
              calls.picker += 1;
              return openPicker(url);
            },
          }
        : unsupported,
      contextSize: {
        supported: true,
        async use() {
          calls.contextSize += 1;
          return contextSize();
        },
      },
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      pinning: unsupported,
      reload: {
        supported: true,
        async use() {
          calls.reload += 1;
          return reload();
        },
      },
      presence: {
        supported: true,
        async use() {
          calls.presence += 1;
          return presence();
        },
      },
    },
    emit(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function roundLog() {
  const events = [];
  return {
    events,
    async record(event) {
      events.push(event);
      return event;
    },
  };
}

test("rejected presence stays false while a pending context read and round events finish", async (t) => {
  for (const agent of agentIds) {
    await t.test(agent, async () => {
      const context = deferred();
      const sessionId = `${agent}-active-session`;
      const otherSessionId = `${agent}-other-session`;
      const fixture = makeAdapter(agent, {
        contextSize: () => context.promise,
        presence: () => Promise.reject(new Error("presence unavailable")),
        reload: () => "new-session-needed",
      });
      const log = roundLog();
      const subscription = subscribeRoundEvents({
        adapter: fixture.adapter,
        sessionId,
        events: log,
      });
      assert.equal(subscription.subscribed, true);

      const contextRead = readContext(fixture.adapter);
      const presenceCheck = personIsPresent(fixture.adapter);
      assert.equal(await presenceCheck, false);
      assert.equal(await fixture.adapter.reload.use(), "new-session-needed");
      assert.deepEqual(
        await openPickerWithOutcome(fixture.adapter, "http://127.0.0.1:1/"),
        { status: "unsupported", reason: "unsupported by this fixture" },
      );

      fixture.emit(otherSessionId);
      fixture.emit(sessionId);
      fixture.emit(sessionId);
      await subscription.dispose();
      context.resolve({ totalWindow: 120_000, freeSpace: 80_000 });

      assert.deepEqual(await contextRead, {
        totalWindow: 120_000,
        freeSpace: 80_000,
      });
      assert.deepEqual(log.events, [
        { type: "round-end" },
        { type: "round-end" },
      ]);
      assert.equal(fixture.listenerCount(), 0);
      assert.deepEqual(fixture.calls, {
        contextSize: 1,
        presence: 1,
        picker: 0,
        reload: 1,
      });
    });
  }
});

test("a rejected context read does not block a successful presence check or later operations", async (t) => {
  for (const agent of agentIds) {
    await t.test(agent, async () => {
      const measurement = deferred();
      const presence = deferred();
      const sessionId = `${agent}-measured-session`;
      const fixture = makeAdapter(agent, {
        contextSize: () => measurement.promise,
        presence: () => presence.promise,
        openPicker: async () => "opened",
        reload: () => "reloaded",
      });
      const log = roundLog();
      const subscription = subscribeRoundEvents({
        adapter: fixture.adapter,
        sessionId,
        events: log,
      });
      assert.equal(subscription.subscribed, true);

      const contextRead = readContext(fixture.adapter);
      const presenceCheck = personIsPresent(fixture.adapter);
      measurement.reject(new Error("measurement failed"));
      await assert.rejects(contextRead, /measurement failed/);
      presence.resolve("present");
      assert.equal(await presenceCheck, true);

      fixture.emit(sessionId);
      fixture.emit(`${agent}-unrelated-session`);
      assert.equal(await fixture.adapter.reload.use(), "reloaded");
      assert.deepEqual(
        await openPickerWithOutcome(fixture.adapter, "http://127.0.0.1:2/"),
        { status: "opened", url: "http://127.0.0.1:2/" },
      );
      await subscription.dispose();

      assert.deepEqual(log.events, [{ type: "round-end" }]);
      assert.equal(fixture.listenerCount(), 0);
      assert.deepEqual(fixture.calls, {
        contextSize: 1,
        presence: 1,
        picker: 1,
        reload: 1,
      });
    });
  }
});
