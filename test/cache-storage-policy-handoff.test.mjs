import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fictional-source";
const DAY = "2026-12-30";
const MIDNIGHT = Date.UTC(2026, 11, 31);
const POLICY = { keepMs: 60_000, dailyLimit: 3 };

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "cache-storage-policy-handoff-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function query(owner, page) {
  return { text: "fictional query", owner, page, limit: 10 };
}

function result(label) {
  return { ok: true, results: [label] };
}

function storedAnswers(state) {
  return Object.values(state.results).map((entry) => entry.answer.results[0]);
}

test("one source hands answer retention between disk and memory during a quota day", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  let now = Date.UTC(2026, 11, 30, 12);
  let asks = 0;
  const open = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });
  const cache = open();
  const ask = (label) => async () => {
    asks++;
    return result(label);
  };
  const disk = { ...POLICY, saveToDisk: true };
  const memory = { ...POLICY, saveToDisk: false };

  const diskPageOne = await cache.search(
    SOURCE,
    query("alice", 1),
    disk,
    ask("disk alice page one"),
  );
  assert.deepEqual(diskPageOne.results, ["disk alice page one"]);
  assert.equal(diskPageOne.fetchedAt, now);
  assert.equal(asks, 1);
  let state = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(storedAnswers(state), ["disk alice page one"]);

  // Changing policy for this key keeps its answer in this handle's memory.
  now += 1_000;
  const retainedInMemory = await cache.search(
    SOURCE,
    query("alice", 1),
    memory,
    ask("must not replace retained answer"),
  );
  assert.equal(retainedInMemory.fromCache, true);
  assert.deepEqual(retainedInMemory.results, ["disk alice page one"]);
  state = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(state.results, {});
  assert.equal(asks, 1);

  // A different owner's memory-only answer remains local when a disk query writes.
  const memoryPageOne = await cache.search(
    SOURCE,
    query("bob", 1),
    memory,
    ask("memory bob page one"),
  );
  assert.deepEqual(memoryPageOne.results, ["memory bob page one"]);
  assert.equal(asks, 2);
  const diskPageTwo = await cache.search(
    SOURCE,
    query("alice", 2),
    disk,
    ask("disk alice page two"),
  );
  assert.deepEqual(diskPageTwo.results, ["disk alice page two"]);
  assert.equal(asks, 3);
  state = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(storedAnswers(state).sort(), ["disk alice page two"]);
  assert.equal(
    JSON.stringify(state.results).includes("memory bob page one"),
    false,
  );
  assert.equal(state.counts[JSON.stringify([SOURCE, DAY])], 3);

  // The same handle can reuse both its private answer and disk answer.
  const memoryHit = await cache.search(
    SOURCE,
    query("bob", 1),
    memory,
    ask("must not run"),
  );
  const diskHit = await cache.search(
    SOURCE,
    query("alice", 2),
    disk,
    ask("must not run"),
  );
  assert.equal(memoryHit.fromCache, true);
  assert.deepEqual(memoryHit.results, ["memory bob page one"]);
  assert.equal(diskHit.fromCache, true);
  assert.deepEqual(diskHit.results, ["disk alice page two"]);
  assert.equal(asks, 3);

  // A new handle can reuse only the answer still retained on disk.
  const reopened = open();
  const reopenedDiskHit = await reopened.search(
    SOURCE,
    query("alice", 2),
    disk,
    ask("unexpected reopened disk miss"),
  );
  assert.equal(reopenedDiskHit.fromCache, true);
  assert.deepEqual(reopenedDiskHit.results, ["disk alice page two"]);
  const reopenedMemoryMiss = await reopened.search(
    SOURCE,
    query("bob", 1),
    memory,
    ask("unexpected reopened memory hit"),
  );
  assert.equal(reopenedMemoryMiss.ok, false);
  assert.equal(reopenedMemoryMiss.kind, "limit-reached");
  assert.equal(reopenedMemoryMiss.retryAt, MIDNIGHT);
  assert.equal(asks, 3);

  // The cap tracks actual asks, independently of answer retention and owner/page.
  const blocked = await reopened.search(
    SOURCE,
    query("carol", 1),
    disk,
    ask("must not exceed daily cap"),
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, MIDNIGHT);
  assert.equal(asks, 3);
});
