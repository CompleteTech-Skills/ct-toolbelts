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

function makeSession(label) {
  const readings = [deferred(), deferred()];
  const reloadResult = deferred();
  let readingIndex = 0;
  return {
    label,
    readings,
    reloadResult,
    adapter: {
      agent: "claude-code",
      openPicker: { supported: false, reason: "not used" },
      contextSize: {
        supported: true,
        use: () => readings[readingIndex++].promise,
      },
      rounds: { supported: false, reason: "not used" },
      pinning: { supported: false, reason: "not used" },
      reload: { supported: true, use: () => reloadResult.promise },
      presence: { supported: false, reason: "not used" },
    },
    get readingCount() {
      return readingIndex;
    },
  };
}

const unsupported = {
  agent: "pi",
  openPicker: { supported: false, reason: "not used" },
  contextSize: { supported: false, reason: "context is unavailable" },
  rounds: { supported: false, reason: "not used" },
  pinning: { supported: false, reason: "not used" },
  reload: { supported: false, reason: "not used" },
  presence: { supported: false, reason: "not used" },
};

for (const reloadOutcome of ["reloaded", "new-session-needed"]) {
  for (const completionOrder of ["reading-first", "reload-first"]) {
    test(`${reloadOutcome} keeps session context snapshots (${completionOrder})`, async () => {
      const firstSession = makeSession("first");
      const secondSession = makeSession("second");
      const firstReading = readContext(firstSession.adapter);
      const secondReading = readContext(secondSession.adapter);
      const firstReload = firstSession.adapter.reload.use();
      const secondReload = secondSession.adapter.reload.use();

      const firstReport = {
        totalWindow: 80_000,
        freeSpace: 31_000,
        session: "first",
      };
      const secondReport = {
        totalWindow: 160_000,
        freeSpace: 72_000,
        session: "second",
      };

      if (completionOrder === "reading-first") {
        firstSession.readings[0].resolve(firstReport);
        secondSession.readings[0].resolve(secondReport);
        const firstSnapshot = await firstReading;
        const secondSnapshot = await secondReading;
        firstSession.reloadResult.resolve(reloadOutcome);
        secondSession.reloadResult.resolve(reloadOutcome);
        assert.deepEqual(await Promise.all([firstReload, secondReload]), [
          reloadOutcome,
          reloadOutcome,
        ]);

        firstReport.totalWindow = 1;
        secondReport.freeSpace = 2;
        assert.deepEqual(firstSnapshot, {
          totalWindow: 80_000,
          freeSpace: 31_000,
          session: "first",
        });
        assert.deepEqual(secondSnapshot, {
          totalWindow: 160_000,
          freeSpace: 72_000,
          session: "second",
        });
      } else {
        firstSession.reloadResult.resolve(reloadOutcome);
        secondSession.reloadResult.resolve(reloadOutcome);
        assert.deepEqual(await Promise.all([firstReload, secondReload]), [
          reloadOutcome,
          reloadOutcome,
        ]);
        firstSession.readings[0].resolve(firstReport);
        secondSession.readings[0].resolve(secondReport);
        const firstSnapshot = await firstReading;
        const secondSnapshot = await secondReading;
        assert.deepEqual(firstSnapshot, {
          totalWindow: 80_000,
          freeSpace: 31_000,
          session: "first",
        });
        assert.deepEqual(secondSnapshot, {
          totalWindow: 160_000,
          freeSpace: 72_000,
          session: "second",
        });
      }

      assert.deepEqual(await readContext(unsupported), {
        totalWindow: null,
        freeSpace: null,
      });

      const failedSession = makeSession("failed-reload");
      const inFlight = readContext(failedSession.adapter);
      const failedReload = failedSession.adapter.reload.use();
      failedSession.reloadResult.reject(new Error("reload failed"));
      await assert.rejects(failedReload, /reload failed/);
      assert.equal(failedSession.readingCount, 1);
      failedSession.readings[0].resolve({
        totalWindow: 90_000,
        freeSpace: 40_000,
      });
      const earlierSnapshot = await inFlight;

      const nextReading = readContext(failedSession.adapter);
      assert.equal(failedSession.readingCount, 2);
      const nextReport = { totalWindow: 210_000, freeSpace: 135_000 };
      failedSession.readings[1].resolve(nextReport);
      const laterSnapshot = await nextReading;
      nextReport.totalWindow = 5;
      assert.deepEqual(earlierSnapshot, {
        totalWindow: 90_000,
        freeSpace: 40_000,
      });
      assert.deepEqual(laterSnapshot, {
        totalWindow: 210_000,
        freeSpace: 135_000,
      });
    });
  }
}
