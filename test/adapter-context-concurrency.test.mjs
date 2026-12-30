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

function makeAdapter(contextSize, onOtherCallback = () => {}) {
  const callback = async () => {
    onOtherCallback();
    return "unknown";
  };
  return {
    agent: "claude-code",
    openPicker: { supported: true, use: callback },
    contextSize,
    rounds: { supported: true, use: callback },
    pinning: {
      supported: true,
      use: {
        select: callback,
        deliver: callback,
      },
    },
    reload: { supported: true, use: callback },
    presence: { supported: true, use: callback },
  };
}

test("overlapping reads keep per-call snapshots through reverse completion and rejection", async () => {
  const reports = [deferred(), deferred(), deferred(), deferred()];
  let reportIndex = 0;
  let otherCallbacks = 0;
  const adapter = makeAdapter(
    {
      supported: true,
      use: () => reports[reportIndex++].promise,
    },
    () => otherCallbacks++,
  );
  const unsupported = makeAdapter(
    { supported: false, reason: "context unavailable" },
    () => otherCallbacks++,
  );

  const first = readContext(adapter);
  const second = readContext(adapter);
  const third = readContext(adapter);
  const unavailable = readContext(unsupported);
  assert.deepEqual(await unavailable, { totalWindow: null, freeSpace: null });
  assert.equal(reportIndex, 3);

  const thirdReport = { totalWindow: 0, freeSpace: null, source: "third" };
  reports[2].resolve(thirdReport);
  const thirdSnapshot = await third;
  assert.deepEqual(thirdSnapshot, {
    totalWindow: 0,
    freeSpace: null,
    source: "third",
  });
  thirdReport.totalWindow = 30;
  thirdReport.freeSpace = 10;
  thirdReport.source = "changed after resolution";

  reports[1].reject(new Error("intervening report failure"));
  await assert.rejects(second, /intervening report failure/);

  const later = readContext(adapter);
  assert.equal(reportIndex, 4);
  const laterReport = { totalWindow: 500, freeSpace: 0, source: "later" };
  reports[3].resolve(laterReport);
  const laterSnapshot = await later;
  laterReport.totalWindow = 999;
  laterReport.freeSpace = 1;
  laterReport.source = "changed later";

  const firstReport = { totalWindow: 100, freeSpace: 40, source: "first" };
  reports[0].resolve(firstReport);
  const firstSnapshot = await first;
  firstReport.totalWindow = 200;
  firstReport.freeSpace = 20;
  firstReport.source = "changed first";

  assert.deepEqual(firstSnapshot, {
    totalWindow: 100,
    freeSpace: 40,
    source: "first",
  });
  assert.deepEqual(thirdSnapshot, {
    totalWindow: 0,
    freeSpace: null,
    source: "third",
  });
  assert.deepEqual(laterSnapshot, {
    totalWindow: 500,
    freeSpace: 0,
    source: "later",
  });
  assert.notEqual(firstSnapshot, firstReport);
  assert.notEqual(thirdSnapshot, thirdReport);
  assert.notEqual(laterSnapshot, laterReport);
  assert.equal(otherCallbacks, 0);
});

test("each missing measurement field rejects without invoking other adapter callbacks", async () => {
  let otherCallbacks = 0;
  for (const report of [{ freeSpace: 10 }, { totalWindow: 20 }]) {
    const adapter = makeAdapter(
      { supported: true, use: async () => report },
      () => otherCallbacks++,
    );
    await assert.rejects(readContext(adapter), RangeError);
  }

  const unsupported = makeAdapter(
    { supported: false, reason: "context unavailable" },
    () => otherCallbacks++,
  );
  assert.deepEqual(await readContext(unsupported), {
    totalWindow: null,
    freeSpace: null,
  });
  assert.equal(otherCallbacks, 0);
});
