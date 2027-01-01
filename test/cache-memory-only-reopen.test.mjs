import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const input = { text: "memory-only query", owner: "alice", limit: 5, page: 1 };
const memoryPolicy = { saveToDisk: false, keepMs: 60_000, dailyLimit: 2 };
const diskPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
const start = Date.UTC(2026, 5, 1, 12);
const nextDay = Date.UTC(2026, 5, 2, 12);

function inspectableFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
    contents: () => text,
  };
}

function dayKey(source, time) {
  return JSON.stringify([source, new Date(time).toISOString().slice(0, 10)]);
}

test("memory-only answers keep quota counts across reopen without saving results", async () => {
  const file = inspectableFile();
  let now = start;
  let memoryAsks = 0;
  let diskAsks = 0;
  let emptyAsks = 0;
  let failedAsks = 0;
  const open = () => createSearchCache({ file, now: () => now });
  const first = open();

  const memoryAnswer = await first.search(
    "memory-source",
    input,
    memoryPolicy,
    async () => {
      memoryAsks++;
      return { ok: true, results: ["private result marker"] };
    },
  );
  const memoryRepeat = await first.search(
    "memory-source",
    input,
    memoryPolicy,
    async () => {
      memoryAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(memoryAnswer.results, ["private result marker"]);
  assert.equal(memoryRepeat.fromCache, true);
  assert.equal(memoryAsks, 1);

  await first.search("disk-source", input, diskPolicy, async () => {
    diskAsks++;
    return { ok: true, results: ["disk result"] };
  });
  const diskRepeat = await first.search(
    "disk-source",
    input,
    diskPolicy,
    async () => {
      diskAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(diskRepeat.fromCache, true);
  assert.equal(diskAsks, 1);

  await first.search("empty-memory-source", input, memoryPolicy, async () => {
    emptyAsks++;
    return { ok: true, results: [] };
  });
  const emptyRepeat = await first.search(
    "empty-memory-source",
    input,
    memoryPolicy,
    async () => {
      emptyAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(emptyRepeat.results, []);
  assert.equal(emptyRepeat.fromCache, true);
  assert.equal(emptyAsks, 1);

  await assert.rejects(
    first.search("failed-source", input, memoryPolicy, async () => {
      failedAsks++;
      throw new Error("synthetic request failure");
    }),
    /synthetic request failure/,
  );

  const stored = JSON.parse(file.contents());
  assert.equal(stored.counts[dayKey("memory-source", now)], 1);
  assert.equal(stored.counts[dayKey("disk-source", now)], 1);
  assert.equal(stored.counts[dayKey("empty-memory-source", now)], 1);
  assert.equal(stored.counts[dayKey("failed-source", now)], 1);
  assert.equal(Object.keys(stored.results).length, 1);
  assert.equal(file.contents().includes("private result marker"), false);
  assert.equal(file.contents().includes("memory-only query"), false);
  assert.equal(file.contents().includes("empty-memory-source"), true);

  const reopened = open();
  const memoryAfterReopen = await reopened.search(
    "memory-source",
    input,
    memoryPolicy,
    async () => {
      memoryAsks++;
      return { ok: true, results: ["private result after reopen"] };
    },
  );
  assert.equal(memoryAfterReopen.fromCache, undefined);
  assert.deepEqual(memoryAfterReopen.results, ["private result after reopen"]);
  assert.equal(memoryAsks, 2);

  const diskAfterReopen = await reopened.search(
    "disk-source",
    input,
    diskPolicy,
    async () => {
      diskAsks++;
      return { ok: true, results: ["unexpected after reopen"] };
    },
  );
  assert.equal(diskAfterReopen.fromCache, true);
  assert.deepEqual(diskAfterReopen.results, ["disk result"]);
  assert.equal(diskAsks, 1);

  const limited = await reopened.search(
    "memory-source",
    { ...input, text: "different query" },
    memoryPolicy,
    async () => {
      memoryAsks++;
      return { ok: true, results: ["over limit"] };
    },
  );
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for memory-source",
    retryAt: Date.UTC(2026, 5, 2),
  });
  assert.equal(memoryAsks, 2);

  const failedAfterReopen = await reopened.search(
    "failed-source",
    { ...input, text: "retry failed query" },
    { ...memoryPolicy, dailyLimit: 1 },
    async () => {
      failedAsks++;
      return { ok: true, results: ["unexpected retry"] };
    },
  );
  assert.equal(failedAfterReopen.kind, "limit-reached");
  assert.equal(
    failedAfterReopen.message,
    "Daily search limit reached for failed-source",
  );
  assert.equal(failedAsks, 1);

  now = nextDay;
  const afterReset = await open().search(
    "memory-source",
    { ...input, text: "different query" },
    memoryPolicy,
    async () => {
      memoryAsks++;
      return { ok: true, results: ["next day"] };
    },
  );
  assert.deepEqual(afterReset.results, ["next day"]);
  assert.equal(memoryAsks, 3);
  const afterResetState = JSON.parse(file.contents());
  assert.equal(afterResetState.counts[dayKey("memory-source", start)], 2);
  assert.equal(afterResetState.counts[dayKey("memory-source", nextDay)], 1);
  assert.equal(file.contents().includes("private result after reopen"), false);
});
