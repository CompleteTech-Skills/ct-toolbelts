import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY = "2026-12-30";
const countKey = (source) => JSON.stringify([source, DAY]);

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-cache-hit-precedence-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("fresh cache hits take precedence over an exhausted daily source limit", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const firstFetchedAt = Date.UTC(2026, 11, 30, 12);
  let now = firstFetchedAt;
  const policy = { saveToDisk: true, keepMs: 1000, dailyLimit: 2 };
  const firstCache = createSearchCache({
    file: nodeCacheFile(path),
    now: () => now,
  });
  const calls = { sourceA: 0, sourceB: 0 };

  const queryOne = await firstCache.search(
    "source-a",
    { text: "query one" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["source-a-one"] };
    },
  );
  now += 10;
  const secondFetchedAt = now;
  const queryTwo = await firstCache.search(
    "source-a",
    { text: "query two" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["source-a-two"] };
    },
  );
  assert.equal(queryOne.fetchedAt, firstFetchedAt);
  assert.equal(queryTwo.fetchedAt, secondFetchedAt);
  assert.deepEqual(calls, { sourceA: 2, sourceB: 0 });

  const hitOne = await firstCache.search(
    "source-a",
    { text: "query one" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(hitOne.results, ["source-a-one"]);
  assert.equal(hitOne.fromCache, true);
  assert.equal(hitOne.fetchedAt, firstFetchedAt);

  const missBeforeReopen = await firstCache.search(
    "source-a",
    { text: "query three" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(missBeforeReopen.kind, "limit-reached");
  assert.equal(missBeforeReopen.retryAt, Date.UTC(2026, 11, 31));

  const hitTwo = await firstCache.search(
    "source-a",
    { text: "query two" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(hitTwo.results, ["source-a-two"]);
  assert.equal(hitTwo.fromCache, true);
  assert.equal(hitTwo.fetchedAt, secondFetchedAt);

  const reopened = createSearchCache({
    file: nodeCacheFile(path),
    now: () => now,
  });
  const reopenedMiss = await reopened.search(
    "source-a",
    { text: "query four" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedMiss.kind, "limit-reached");

  const reopenedHit = await reopened.search(
    "source-a",
    { text: "query one" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(reopenedHit.results, ["source-a-one"]);
  assert.equal(reopenedHit.fromCache, true);
  assert.equal(reopenedHit.fetchedAt, firstFetchedAt);

  const reopenedMissAgain = await reopened.search(
    "source-a",
    { text: "query five" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedMissAgain.kind, "limit-reached");

  const sameQueryOtherSource = await reopened.search(
    "source-b",
    { text: "query one" },
    policy,
    async () => {
      calls.sourceB++;
      return { ok: true, results: ["source-b-one"] };
    },
  );
  assert.deepEqual(sameQueryOtherSource.results, ["source-b-one"]);
  assert.equal(sameQueryOtherSource.fetchedAt, now);
  assert.equal(calls.sourceB, 1);

  const reopenedHitTwo = await reopened.search(
    "source-a",
    { text: "query two" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(reopenedHitTwo.results, ["source-a-two"]);
  assert.equal(reopenedHitTwo.fetchedAt, secondFetchedAt);
  assert.deepEqual(calls, { sourceA: 2, sourceB: 1 });

  now = firstFetchedAt + policy.keepMs;
  const expiredHit = await reopened.search(
    "source-a",
    { text: "query one" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(expiredHit.ok, false);
  assert.equal(expiredHit.kind, "limit-reached");
  assert.equal(expiredHit.retryAt, Date.UTC(2026, 11, 31));
  assert.deepEqual(calls, { sourceA: 2, sourceB: 1 });

  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(saved.counts, {
    [countKey("source-a")]: 2,
    [countKey("source-b")]: 1,
  });
});
