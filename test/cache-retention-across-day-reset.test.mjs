import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const sourceA = "source-a";
const sourceB = "source-b";
const sourceAPolicy = {
  saveToDisk: true,
  keepMs: 49 * 60 * 60 * 1000,
  dailyLimit: 1,
};
const sourceBPolicy = {
  saveToDisk: true,
  keepMs: 12 * 60 * 60 * 1000,
  dailyLimit: 1,
};
const retainedInput = { text: "retained across two resets" };
const shortInput = { text: "short lived result" };

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-retention-across-day-reset-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("retention lifetime stays independent from daily request windows after reopen", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  let now = Date.UTC(2026, 11, 30, 10, 0, 0);
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const asks = { [sourceA]: 0, [sourceB]: 0 };
  const ask = (source, result) => async () => {
    asks[source]++;
    return { ok: true, results: [result] };
  };

  const originalFetchedAt = now;
  const dayOne = openCache();
  const original = await dayOne.search(
    sourceA,
    retainedInput,
    sourceAPolicy,
    ask(sourceA, "original-result"),
  );
  assert.equal(original.ok, true);
  assert.equal(original.fetchedAt, originalFetchedAt);
  assert.equal(original.fromCache, undefined);

  const shortFetchedAt = now;
  const shortResult = await dayOne.search(
    sourceB,
    shortInput,
    sourceBPolicy,
    ask(sourceB, "short-result"),
  );
  assert.equal(shortResult.ok, true);
  assert.equal(shortResult.fetchedAt, shortFetchedAt);
  assert.deepEqual(asks, { [sourceA]: 1, [sourceB]: 1 });

  // The shorter result expires on day one while source-b's daily slot is used.
  now = Date.UTC(2026, 11, 30, 22, 0, 0);
  const afterShortExpiry = openCache();
  const shortExpired = await afterShortExpiry.search(
    sourceB,
    shortInput,
    sourceBPolicy,
    ask(sourceB, "unexpected-refetch"),
  );
  assert.equal(shortExpired.ok, false);
  assert.equal(shortExpired.kind, "limit-reached");
  assert.equal(shortExpired.retryAt, Date.UTC(2026, 11, 31, 0, 0, 0));
  assert.deepEqual(asks, { [sourceA]: 1, [sourceB]: 1 });

  // Day two has a fresh source-a allowance, spent on another query.
  now = Date.UTC(2026, 11, 31, 10, 0, 0);
  const dayTwo = openCache();
  const otherDayTwo = await dayTwo.search(
    sourceA,
    { text: "other day two search" },
    sourceAPolicy,
    ask(sourceA, "day-two-result"),
  );
  assert.equal(otherDayTwo.ok, true);
  assert.equal(otherDayTwo.fetchedAt, now);

  const retainedDayTwo = await dayTwo.search(
    sourceA,
    retainedInput,
    sourceAPolicy,
    ask(sourceA, "unexpected-refetch"),
  );
  assert.equal(retainedDayTwo.ok, true);
  assert.equal(retainedDayTwo.fromCache, true);
  assert.equal(retainedDayTwo.fetchedAt, originalFetchedAt);
  assert.deepEqual(retainedDayTwo.results, ["original-result"]);
  assert.deepEqual(asks, { [sourceA]: 2, [sourceB]: 1 });

  // Day three repeats the same check after spending its new allowance elsewhere.
  now = Date.UTC(2027, 0, 1, 10, 0, 0);
  const dayThree = openCache();
  const otherDayThree = await dayThree.search(
    sourceA,
    { text: "other day three search" },
    sourceAPolicy,
    ask(sourceA, "day-three-result"),
  );
  assert.equal(otherDayThree.ok, true);
  assert.equal(otherDayThree.fetchedAt, now);

  const retainedDayThree = await dayThree.search(
    sourceA,
    retainedInput,
    sourceAPolicy,
    ask(sourceA, "unexpected-refetch"),
  );
  assert.equal(retainedDayThree.ok, true);
  assert.equal(retainedDayThree.fromCache, true);
  assert.equal(retainedDayThree.fetchedAt, originalFetchedAt);
  assert.deepEqual(retainedDayThree.results, ["original-result"]);
  assert.deepEqual(asks, { [sourceA]: 3, [sourceB]: 1 });

  // At the original 49 hour expiry, day three's allowance is gone.
  now = originalFetchedAt + sourceAPolicy.keepMs;
  const atExpiry = openCache();
  const expired = await atExpiry.search(
    sourceA,
    retainedInput,
    sourceAPolicy,
    ask(sourceA, "unexpected-refetch"),
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.kind, "limit-reached");
  assert.equal(expired.retryAt, Date.UTC(2027, 0, 2, 0, 0, 0));
  assert.deepEqual(asks, { [sourceA]: 3, [sourceB]: 1 });
});
