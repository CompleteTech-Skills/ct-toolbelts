import assert from "node:assert/strict";
import test from "node:test";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function makeAdapter(contextSize) {
  return {
    agent: "claude-code",
    openPicker: unsupported,
    contextSize,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
}

test("reused report mutations do not alter earlier snapshots across numbers, zero, and null", async () => {
  const shared = { totalWindow: 200, freeSpace: 120, source: "initial" };
  const adapter = makeAdapter({
    supported: true,
    use: async () => shared,
  });

  const first = await readContext(adapter);
  shared.totalWindow = 0;
  shared.freeSpace = 0;
  shared.source = "zeroed";
  const second = await readContext(adapter);

  shared.totalWindow = null;
  shared.freeSpace = null;
  shared.source = "cleared";
  const third = await readContext(adapter);

  assert.notEqual(first, shared);
  assert.notEqual(second, shared);
  assert.notEqual(third, shared);
  assert.notEqual(first, second);
  assert.notEqual(second, third);

  assert.deepEqual(first, {
    totalWindow: 200,
    freeSpace: 120,
    source: "initial",
  });
  assert.deepEqual(second, {
    totalWindow: 0,
    freeSpace: 0,
    source: "zeroed",
  });
  assert.deepEqual(third, {
    totalWindow: null,
    freeSpace: null,
    source: "cleared",
  });
});

test("mutating the caller snapshot does not affect the reused report or later reads", async () => {
  const shared = { totalWindow: 100, freeSpace: 40, source: "agent" };
  const adapter = makeAdapter({
    supported: true,
    use: async () => shared,
  });

  const first = await readContext(adapter);
  first.totalWindow = 999;
  first.freeSpace = 1;
  first.source = "mutated-by-caller";

  assert.deepEqual(shared, {
    totalWindow: 100,
    freeSpace: 40,
    source: "agent",
  });

  const second = await readContext(adapter);
  assert.deepEqual(second, {
    totalWindow: 100,
    freeSpace: 40,
    source: "agent",
  });
});

test("frozen source report yields an independent snapshot with extra metadata", async () => {
  const frozen = Object.freeze({
    totalWindow: 128,
    freeSpace: 64,
    source: "frozen-agent",
  });
  const adapter = makeAdapter({
    supported: true,
    use: async () => frozen,
  });

  const snapshot = await readContext(adapter);
  assert.notEqual(snapshot, frozen);
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(Object.isFrozen(snapshot), false);
  assert.deepEqual(snapshot, {
    totalWindow: 128,
    freeSpace: 64,
    source: "frozen-agent",
  });

  snapshot.freeSpace = 12;
  snapshot.source = "edited";
  assert.deepEqual(frozen, {
    totalWindow: 128,
    freeSpace: 64,
    source: "frozen-agent",
  });
});

test("invalid later measurements reject without changing the last successful snapshot", async () => {
  const shared = { totalWindow: 100, freeSpace: 25, source: "ok" };
  const adapter = makeAdapter({
    supported: true,
    use: async () => shared,
  });

  const lastGood = await readContext(adapter);

  const invalidCases = [
    ["totalWindow", -1],
    ["totalWindow", Number.POSITIVE_INFINITY],
    ["totalWindow", Number.NEGATIVE_INFINITY],
    ["totalWindow", Number.NaN],
    ["totalWindow", "100"],
    ["totalWindow", undefined],
    ["freeSpace", -5],
    ["freeSpace", Number.POSITIVE_INFINITY],
    ["freeSpace", Number.NaN],
    ["freeSpace", "25"],
    ["freeSpace", undefined],
  ];

  for (const [field, value] of invalidCases) {
    shared.totalWindow = 100;
    shared.freeSpace = 25;
    shared.source = "invalid";
    shared[field] = value;

    await assert.rejects(readContext(adapter), RangeError);
    assert.deepEqual(lastGood, {
      totalWindow: 100,
      freeSpace: 25,
      source: "ok",
    });
  }

  shared.totalWindow = 50;
  shared.freeSpace = 0;
  shared.source = "recovered";
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 50,
    freeSpace: 0,
    source: "recovered",
  });
  assert.deepEqual(lastGood, {
    totalWindow: 100,
    freeSpace: 25,
    source: "ok",
  });
});

test("validated fields are read once from a report with getters", async () => {
  let totalReads = 0;
  let freeReads = 0;
  const report = {
    get totalWindow() {
      totalReads += 1;
      return totalReads === 1 ? 100 : -1;
    },
    get freeSpace() {
      freeReads += 1;
      return freeReads === 1 ? 40 : Number.NaN;
    },
    source: "getter",
  };
  const adapter = makeAdapter({
    supported: true,
    use: async () => report,
  });

  const snapshot = await readContext(adapter);
  assert.deepEqual(snapshot, {
    totalWindow: 100,
    freeSpace: 40,
    source: "getter",
  });
  assert.equal(totalReads, 1);
  assert.equal(freeReads, 1);
});

test("unsupported adapter returns a fresh null snapshot on each read", async () => {
  const adapter = makeAdapter(unsupported);

  const first = await readContext(adapter);
  first.totalWindow = 42;
  first.freeSpace = 10;

  const second = await readContext(adapter);
  assert.notEqual(first, second);
  assert.deepEqual(second, { totalWindow: null, freeSpace: null });
});
