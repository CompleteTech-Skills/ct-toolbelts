import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const input = (text = "retention query") => ({ text });
const answer = (value) => ({ ok: true, results: [value] });

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
    contents: () => text,
  };
}

function readStoredResult(raw) {
  const entries = Object.values(JSON.parse(raw).results);
  assert.equal(entries.length, 1);
  return entries[0];
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "cache-retention-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const saveToDisk of [false, true]) {
  const mode = saveToDisk ? "saved" : "memory-only";

  test(`${mode}: shorter keepMs refreshes early and starts a new lifetime within the daily budget`, async () => {
    const file = memoryFile();
    let now = 1_000;
    let asks = 0;
    const cache = createSearchCache({ file, now: () => now });
    const ask = (label) => async () => {
      asks++;
      return answer(label);
    };

    const first = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 60_000, dailyLimit: 3 },
      ask("first"),
    );
    assert.equal(first.fetchedAt, 1_000);
    assert.equal(first.fromCache, undefined);
    assert.equal(asks, 1);

    // Shorter than stored keepMs (60_000), still longer than age (20_000).
    now = 21_000;
    const hit = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 30_000, dailyLimit: 3 },
      ask("should-not-run"),
    );
    assert.equal(hit.fromCache, true);
    assert.equal(hit.fetchedAt, 1_000);
    assert.deepEqual(hit.results, ["first"]);
    assert.equal(asks, 1);
    if (saveToDisk) {
      const stored = readStoredResult(file.contents());
      assert.equal(stored.fetchedAt, 1_000);
      assert.equal(stored.keepMs, 60_000);
    } else {
      assert.deepEqual(JSON.parse(file.contents()).results, {});
    }

    // Boundary: age (20_000) equals current keepMs (20_000).
    const refreshed = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 20_000, dailyLimit: 3 },
      ask("second"),
    );
    assert.equal(refreshed.fromCache, undefined);
    assert.equal(refreshed.fetchedAt, 21_000);
    assert.deepEqual(refreshed.results, ["second"]);
    assert.equal(asks, 2);

    // The fresh answer started its own 20_000ms lifetime at 21_000.
    now = 40_999;
    const secondHit = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 20_000, dailyLimit: 3 },
      ask("should-not-run"),
    );
    assert.equal(secondHit.fromCache, true);
    assert.equal(secondHit.fetchedAt, 21_000);
    assert.deepEqual(secondHit.results, ["second"]);
    assert.equal(asks, 2);

    // Third ask spends the remaining daily budget.
    now = 41_000;
    const third = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 20_000, dailyLimit: 3 },
      ask("third"),
    );
    assert.equal(third.fetchedAt, 41_000);
    assert.deepEqual(third.results, ["third"]);
    assert.equal(asks, 3);

    // A shorter keepMs cannot bypass the exhausted daily budget.
    const blocked = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 0, dailyLimit: 3 },
      ask("must-not-run"),
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(asks, 3);
  });

  test(`${mode}: longer keepMs does not extend or resurrect an entry past its stored expiry`, async () => {
    const file = memoryFile();
    let now = 1_000;
    let asks = 0;
    const cache = createSearchCache({ file, now: () => now });
    const ask = (label) => async () => {
      asks++;
      return answer(label);
    };

    await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 10_000, dailyLimit: 2 },
      ask("initial"),
    );
    assert.equal(asks, 1);

    // Before stored expiry (11_000), a longer keepMs hits without extending stored keepMs.
    now = 9_000;
    const hit = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 60_000, dailyLimit: 2 },
      ask("should-not-run"),
    );
    assert.equal(hit.fromCache, true);
    assert.equal(hit.fetchedAt, 1_000);
    assert.deepEqual(hit.results, ["initial"]);
    assert.equal(asks, 1);
    if (saveToDisk) {
      const stored = readStoredResult(file.contents());
      assert.equal(stored.fetchedAt, 1_000);
      assert.equal(stored.keepMs, 10_000);
    }

    // At the original expiry (11_000), even a longer keepMs misses and fetches fresh.
    now = 11_000;
    const refreshed = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 60_000, dailyLimit: 2 },
      ask("refreshed"),
    );
    assert.equal(refreshed.fromCache, undefined);
    assert.equal(refreshed.fetchedAt, 11_000);
    assert.deepEqual(refreshed.results, ["refreshed"]);
    assert.equal(asks, 2);

    // The fresh entry keeps its own 60_000ms lifetime from 11_000.
    now = 70_999;
    const refreshedHit = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 60_000, dailyLimit: 2 },
      ask("should-not-run"),
    );
    assert.equal(refreshedHit.fromCache, true);
    assert.equal(refreshedHit.fetchedAt, 11_000);
    assert.deepEqual(refreshedHit.results, ["refreshed"]);
    assert.equal(asks, 2);

    // After the new expiry (71_000), a longer keepMs hits the daily limit instead of resurrecting.
    now = 71_000;
    const blocked = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 120_000, dailyLimit: 2 },
      ask("must-not-run"),
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(asks, 2);
  });

  test(`${mode}: zero keepMs bypasses existing entry and expires its replacement immediately`, async () => {
    const file = memoryFile();
    let now = 1_000;
    let asks = 0;
    const cache = createSearchCache({ file, now: () => now });
    const ask = (label) => async () => {
      asks++;
      return answer(label);
    };

    await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 60_000, dailyLimit: 3 },
      ask("cached"),
    );
    assert.equal(asks, 1);

    // At the exact same timestamp, keepMs: 0 bypasses the fresh entry.
    const zeroResult = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 0, dailyLimit: 3 },
      ask("zero"),
    );
    assert.equal(zeroResult.fromCache, undefined);
    assert.equal(zeroResult.fetchedAt, 1_000);
    assert.deepEqual(zeroResult.results, ["zero"]);
    assert.equal(asks, 2);

    // A later lookup with a positive keepMs still misses because the stored entry had keepMs: 0.
    const afterZero = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 60_000, dailyLimit: 3 },
      ask("after-zero"),
    );
    assert.equal(afterZero.fromCache, undefined);
    assert.equal(afterZero.fetchedAt, 1_000);
    assert.deepEqual(afterZero.results, ["after-zero"]);
    assert.equal(asks, 3);

    // The budget is still shared across zero-retention requests.
    const blocked = await cache.search(
      "source",
      input(),
      { saveToDisk, keepMs: 0, dailyLimit: 3 },
      ask("must-not-run"),
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(asks, 3);
  });
}

test("reopening a saved entry preserves its original fetchedAt and stored keepMs across hits", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  let now = Date.UTC(2026, 11, 30, 10, 0, 0);
  const initialFetchedAt = now;
  let asks = 0;
  const open = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });
  const ask = (label) => async () => {
    asks++;
    return answer(label);
  };

  const first = open();
  const created = await first.search(
    "skills.sh",
    input(),
    { saveToDisk: true, keepMs: 30_000, dailyLimit: 2 },
    ask("saved-initial"),
  );
  assert.equal(created.fetchedAt, initialFetchedAt);
  assert.equal(asks, 1);

  now = initialFetchedAt + 10_000;
  const inMemoryHit = await first.search(
    "skills.sh",
    input(),
    { saveToDisk: true, keepMs: 25_000, dailyLimit: 2 },
    ask("should-not-run"),
  );
  assert.equal(inMemoryHit.fromCache, true);
  assert.equal(inMemoryHit.fetchedAt, initialFetchedAt);

  now = initialFetchedAt + 20_000;
  const reopened = open();
  const reopenedHit = await reopened.search(
    "skills.sh",
    input(),
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 },
    ask("should-not-run"),
  );
  assert.equal(reopenedHit.fromCache, true);
  assert.equal(reopenedHit.fetchedAt, initialFetchedAt);
  assert.equal(asks, 1);

  const storedBeforeExpiry = readStoredResult(await readFile(path, "utf8"));
  assert.equal(storedBeforeExpiry.fetchedAt, initialFetchedAt);
  assert.equal(storedBeforeExpiry.keepMs, 30_000);

  // Just past original expiry, reopening with a longer keepMs fetches a fresh entry.
  now = initialFetchedAt + 30_000;
  const reopenedAgain = open();
  const fresh = await reopenedAgain.search(
    "skills.sh",
    input(),
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 },
    ask("saved-fresh"),
  );
  assert.equal(fresh.fromCache, undefined);
  assert.equal(fresh.fetchedAt, initialFetchedAt + 30_000);
  assert.deepEqual(fresh.results, ["saved-fresh"]);
  assert.equal(asks, 2);

  const storedAfterRefresh = readStoredResult(await readFile(path, "utf8"));
  assert.equal(storedAfterRefresh.fetchedAt, initialFetchedAt + 30_000);
  assert.equal(storedAfterRefresh.keepMs, 60_000);
});

test("changing keepMs preserves active retry blocks", async () => {
  const file = memoryFile();
  let now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const retryAt = now + 30_000;
  let asks = 0;
  const cache = createSearchCache({ file, now: () => now });

  const initial = await cache.search(
    "retry-source",
    input(),
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
    async () => {
      asks++;
      return {
        ok: false,
        kind: "slow-down",
        message: "wait",
        retryAt,
      };
    },
  );
  assert.equal(initial.ok, false);
  assert.equal(initial.retryAt, retryAt);
  assert.equal(asks, 1);

  for (const keepMs of [0, 1_000, 120_000]) {
    const blocked = await cache.search(
      "retry-source",
      input(),
      { saveToDisk: true, keepMs, dailyLimit: 5 },
      async () => {
        asks++;
        return answer("must-not-run");
      },
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(blocked.retryAt, retryAt);
  }
  assert.equal(asks, 1);

  now = retryAt;
  const afterBlock = await cache.search(
    "retry-source",
    input(),
    { saveToDisk: true, keepMs: 5_000, dailyLimit: 5 },
    async () => {
      asks++;
      return answer("recovered");
    },
  );
  assert.equal(afterBlock.ok, true);
  assert.equal(afterBlock.fetchedAt, retryAt);
  assert.deepEqual(afterBlock.results, ["recovered"]);
  assert.equal(asks, 2);
});
