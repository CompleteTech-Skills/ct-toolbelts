import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "synthetic-source";
const OTHER_SOURCE = "independent-source";
const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const MIDNIGHT = Date.UTC(2026, 11, 31);
const POLICY = { keepMs: 3 * 24 * 60 * 60 * 1_000, dailyLimit: 3 };

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "cache-shared-source-budget-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createHandle(path, now) {
  return createSearchCache({
    file: nodeCacheFile(path),
    now: () => now.value,
  });
}

function key(source, day) {
  return JSON.stringify([source, day]);
}

function query(owner, page) {
  return { text: "synthetic query", owner, page, limit: 10 };
}

function result(label) {
  return { ok: true, results: [label] };
}

test("two locked cache handles share a source budget across disk and memory policies", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const clock = { value: Date.UTC(2026, 11, 30, 12) };
  const diskPolicy = { ...POLICY, saveToDisk: true };
  const memoryPolicy = { ...POLICY, saveToDisk: false };
  let diskAsks = 0;
  let memoryAsks = 0;
  let otherAsks = 0;

  const diskHandle = createHandle(path, clock);
  const memoryHandle = createHandle(path, clock);

  const diskFirst = await diskHandle.search(
    SOURCE,
    query("alice", 1),
    diskPolicy,
    async () => {
      diskAsks++;
      return result("disk page one");
    },
  );
  const memoryFirst = await memoryHandle.search(
    SOURCE,
    query("bob", 1),
    memoryPolicy,
    async () => {
      memoryAsks++;
      return result("memory only page one");
    },
  );
  const diskSecond = await diskHandle.search(
    SOURCE,
    query("alice", 2),
    diskPolicy,
    async () => {
      diskAsks++;
      return result("disk page two");
    },
  );

  assert.deepEqual(diskFirst.results, ["disk page one"]);
  assert.deepEqual(memoryFirst.results, ["memory only page one"]);
  assert.deepEqual(diskSecond.results, ["disk page two"]);
  assert.equal(diskAsks, 2);
  assert.equal(memoryAsks, 1);

  const exhausted = await memoryHandle.search(
    SOURCE,
    query("bob", 2),
    memoryPolicy,
    async () => {
      memoryAsks++;
      return result("over budget");
    },
  );
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, MIDNIGHT);
  assert.match(exhausted.message, new RegExp(SOURCE));
  assert.equal(memoryAsks, 1);

  const otherSource = await memoryHandle.search(
    OTHER_SOURCE,
    query("carol", 1),
    memoryPolicy,
    async () => {
      otherAsks++;
      return result("independent day one");
    },
  );
  assert.deepEqual(otherSource.results, ["independent day one"]);
  assert.equal(otherAsks, 1);

  const persistedText = await readFile(path, "utf8");
  const persisted = JSON.parse(persistedText);
  assert.deepEqual(persisted.counts, {
    [key(SOURCE, DAY_ONE)]: 3,
    [key(OTHER_SOURCE, DAY_ONE)]: 1,
  });
  assert.equal(persistedText.includes("memory only page one"), false);
  assert.equal(persistedText.includes('"bob"'), false);
  assert.equal(Object.keys(persisted.results).length, 2);

  const reopenedDisk = createHandle(path, clock);
  const reopenedMemory = createHandle(path, clock);
  const diskHitOne = await reopenedDisk.search(
    SOURCE,
    query("alice", 1),
    diskPolicy,
    async () => {
      diskAsks++;
      return result("unexpected disk miss");
    },
  );
  const diskHitTwo = await reopenedMemory.search(
    SOURCE,
    query("alice", 2),
    diskPolicy,
    async () => {
      diskAsks++;
      return result("unexpected disk miss");
    },
  );
  assert.equal(diskHitOne.fromCache, true);
  assert.deepEqual(diskHitOne.results, ["disk page one"]);
  assert.equal(diskHitTwo.fromCache, true);
  assert.deepEqual(diskHitTwo.results, ["disk page two"]);
  assert.equal(diskAsks, 2);

  const reopenedMemoryMiss = await reopenedMemory.search(
    SOURCE,
    query("bob", 1),
    memoryPolicy,
    async () => {
      memoryAsks++;
      return result("unexpected persisted memory result");
    },
  );
  assert.equal(reopenedMemoryMiss.ok, false);
  assert.equal(reopenedMemoryMiss.kind, "limit-reached");
  assert.equal(memoryAsks, 1);

  clock.value = MIDNIGHT;
  const dayTwoSource = await reopenedDisk.search(
    SOURCE,
    query("alice", 3),
    diskPolicy,
    async () => {
      diskAsks++;
      return result("source day two");
    },
  );
  const dayTwoOther = await reopenedMemory.search(
    OTHER_SOURCE,
    query("carol", 2),
    memoryPolicy,
    async () => {
      otherAsks++;
      return result("independent day two");
    },
  );
  assert.deepEqual(dayTwoSource.results, ["source day two"]);
  assert.deepEqual(dayTwoOther.results, ["independent day two"]);
  assert.equal(diskAsks, 3);
  assert.equal(otherAsks, 2);

  const finalState = JSON.parse(await readFile(path, "utf8"));
  assert.equal(finalState.counts[key(SOURCE, DAY_ONE)], 3);
  assert.equal(finalState.counts[key(OTHER_SOURCE, DAY_ONE)], 1);
  assert.equal(finalState.counts[key(SOURCE, DAY_TWO)], 1);
  assert.equal(finalState.counts[key(OTHER_SOURCE, DAY_TWO)], 1);
  assert.equal(Object.keys(finalState.results).length, 3);
  assert.equal(
    JSON.stringify(finalState.results).includes("memory only page one"),
    false,
  );
});
