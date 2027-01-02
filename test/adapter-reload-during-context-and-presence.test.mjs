import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { createDeferred } from "../packages/adapters/src/adapter-reload-during-picker.ts";

function makeAdapter() {
  const contextReads = [];
  const presenceReads = [];
  const reload = createDeferred();
  const calls = { context: 0, presence: 0, reload: 0 };
  const adapter = {
    agent: "claude-code",
    openPicker: { supported: false, reason: "not used" },
    contextSize: {
      supported: true,
      use() {
        calls.context++;
        const observation = createDeferred();
        contextReads.push(observation);
        return observation.promise;
      },
    },
    rounds: { supported: false, reason: "not used" },
    pinning: { supported: false, reason: "not used" },
    reload: {
      supported: true,
      use() {
        calls.reload++;
        return reload.promise;
      },
    },
    presence: {
      supported: true,
      use() {
        calls.presence++;
        const observation = createDeferred();
        presenceReads.push(observation);
        return observation.promise;
      },
    },
  };
  return { adapter, calls, contextReads, presenceReads, reload };
}

test("context and presence observations stay independent across a pending reload", async (t) => {
  for (const order of ["context-first", "presence-first"]) {
    for (const reloadOutcome of [
      "reloaded",
      "new-session-needed",
      "rejected",
    ]) {
      await t.test(`${order}, reload ${reloadOutcome}`, async () => {
        const fixture = makeAdapter();
        const firstContext = readContext(fixture.adapter);
        const firstPresence = personIsPresent(fixture.adapter);
        const reload = fixture.adapter.reload.use();
        assert.deepEqual(fixture.calls, { context: 1, presence: 1, reload: 1 });

        const contextReport = { totalWindow: 128_000, freeSpace: 96_000 };
        let firstSnapshot;
        if (order === "context-first") {
          fixture.contextReads[0].resolve(contextReport);
          firstSnapshot = await firstContext;
          assert.deepEqual(firstSnapshot, contextReport);
        } else {
          fixture.presenceReads[0].resolve("unknown");
          assert.equal(await firstPresence, false);
        }

        if (reloadOutcome === "rejected") {
          fixture.reload.reject(new Error("reload unavailable"));
          await assert.rejects(reload, /reload unavailable/);
        } else {
          fixture.reload.resolve(reloadOutcome);
          assert.equal(await reload, reloadOutcome);
        }

        if (order === "context-first") {
          fixture.presenceReads[0].resolve("unknown");
          assert.equal(await firstPresence, false);
        } else {
          fixture.contextReads[0].resolve(contextReport);
          firstSnapshot = await firstContext;
          assert.deepEqual(firstSnapshot, contextReport);
        }
        contextReport.totalWindow = 1;
        contextReport.freeSpace = 2;
        assert.deepEqual(firstSnapshot, {
          totalWindow: 128_000,
          freeSpace: 96_000,
        });

        const secondContext = readContext(fixture.adapter);
        const secondPresence = personIsPresent(fixture.adapter);
        assert.deepEqual(fixture.calls, { context: 2, presence: 2, reload: 1 });
        const secondReport = { totalWindow: 64_000, freeSpace: 24_000 };
        fixture.contextReads[1].resolve(secondReport);
        fixture.presenceReads[1].resolve("present");
        const secondSnapshot = await secondContext;
        assert.deepEqual(secondSnapshot, secondReport);
        assert.equal(await secondPresence, true);
        secondReport.freeSpace = 0;
        assert.deepEqual(secondSnapshot, {
          totalWindow: 64_000,
          freeSpace: 24_000,
        });
        assert.deepEqual(fixture.calls, { context: 2, presence: 2, reload: 1 });
      });
    }
  }
});
