import assert from "node:assert/strict";
import test from "node:test";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";
import { openPickerWithOutcome } from "../packages/adapters/src/adapter-picker-outcomes.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeAdapter({
  agent,
  contextSize,
  openPicker,
  rounds = { supported: false, reason: "round events unavailable" },
}) {
  const unsupported = { supported: false, reason: "not available" };
  return {
    agent,
    openPicker,
    contextSize,
    rounds,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
}

test("context reads keep their observations while the picker is opening", async () => {
  const firstReport = deferred();
  const secondReport = deferred();
  const failedReport = deferred();
  const recoveryReport = deferred();
  const pickerResult = deferred();
  const reports = [firstReport, secondReport, failedReport, recoveryReport];
  const completedRounds = [];
  const pickerCalls = [];
  let onRoundEnd;

  const adapter = makeAdapter({
    agent: "claude-code",
    contextSize: {
      supported: true,
      use: () => reports.shift().promise,
    },
    openPicker: {
      supported: true,
      use: async (url) => {
        pickerCalls.push(url);
        const result = await pickerResult.promise;
        if (result === "link-shown") {
          onRoundEnd({ sessionId: "s1" });
        }
        return result;
      },
    },
    rounds: {
      supported: true,
      use: (listener) => {
        onRoundEnd = listener;
        return () => {
          onRoundEnd = undefined;
        };
      },
    },
  });

  adapter.rounds.use((event) => completedRounds.push(event));
  const firstRead = readContext(adapter);
  const opening = openPickerWithOutcome(
    adapter,
    "http://127.0.0.1:4301/picker",
  );
  const secondRead = readContext(adapter);

  const secondObservation = { totalWindow: 80_000, freeSpace: 50_000 };
  secondReport.resolve(secondObservation);
  assert.deepEqual(await secondRead, secondObservation);
  assert.deepEqual(pickerCalls, ["http://127.0.0.1:4301/picker"]);

  pickerResult.resolve("link-shown");
  const outcome = await opening;
  assert.deepEqual(outcome, {
    status: "link-shown",
    url: "http://127.0.0.1:4301/picker",
  });
  assert.equal(Object.hasOwn(outcome, "context"), false);
  assert.equal(Object.hasOwn(outcome, "round"), false);
  assert.deepEqual(completedRounds, [{ sessionId: "s1" }]);

  const firstObservation = { totalWindow: 120_000, freeSpace: 90_000 };
  firstReport.resolve(firstObservation);
  assert.deepEqual(await firstRead, firstObservation);

  const failedRead = readContext(adapter);
  failedReport.reject(new Error("report unavailable"));
  await assert.rejects(failedRead, /report unavailable/);

  const recoveredRead = readContext(adapter);
  const recoveredObservation = { totalWindow: 64_000, freeSpace: 0 };
  recoveryReport.resolve(recoveredObservation);
  assert.deepEqual(await recoveredRead, recoveredObservation);

  const otherAdapter = makeAdapter({
    agent: "codex",
    contextSize: {
      supported: false,
      reason: "context reporting unavailable",
    },
    openPicker: {
      supported: false,
      reason: "picker opening unavailable",
    },
  });
  assert.deepEqual(await readContext(otherAdapter), {
    totalWindow: null,
    freeSpace: null,
  });
  assert.deepEqual(await openPickerWithOutcome(otherAdapter, "unused"), {
    status: "unsupported",
    reason: "picker opening unavailable",
  });
});
