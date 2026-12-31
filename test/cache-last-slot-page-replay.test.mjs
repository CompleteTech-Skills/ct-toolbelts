import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12);
const RETRY_AT = Date.UTC(2026, 11, 31);
const policy = { saveToDisk: true, keepMs: 30_000, dailyLimit: 3 };

test("replays saved pages after the last daily slot and expires only one page", async (t) => {
  const temporary = await mkdtemp(
    join(tmpdir(), "cache-last-slot-page-replay-"),
  );
  const directory = await realpath(temporary);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = join(directory, "search-cache.json");
  let now = START;
  let calls = 0;
  const cache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const askPage = (page) => async () => {
    calls++;
    return {
      ok: true,
      results: [`page-${page}`],
      more: page !== 3,
      total: 3,
      page,
    };
  };
  const search = (handle, source, page) =>
    handle.search(
      source,
      { text: "saved query", limit: 10, page },
      policy,
      askPage(page),
    );

  const firstHandle = cache();
  const first = await search(firstHandle, "source-a", 1);
  assert.equal(first.fetchedAt, START);
  assert.equal(first.more, true);
  assert.equal(first.total, 3);
  assert.equal(first.page, 1);

  now = START + 10_000;
  const last = await search(firstHandle, "source-a", 3);
  assert.equal(last.fetchedAt, now);
  assert.equal(last.more, false);
  assert.equal(last.total, 3);
  assert.equal(last.page, 3);

  now = START + 20_000;
  const middle = await search(firstHandle, "source-a", 2);
  assert.equal(middle.fetchedAt, now);
  assert.equal(middle.more, true);
  assert.equal(middle.total, 3);
  assert.equal(middle.page, 2);
  assert.equal(
    calls,
    3,
    "the missing middle page used the final daily request",
  );

  const reopened = cache();
  for (const [page, fetchedAt, more] of [
    [1, START, true],
    [2, START + 20_000, true],
    [3, START + 10_000, false],
  ]) {
    const replayed = await search(reopened, "source-a", page);
    assert.equal(replayed.ok, true);
    assert.equal(replayed.fromCache, true);
    assert.equal(replayed.fetchedAt, fetchedAt);
    assert.equal(replayed.more, more);
    assert.equal(replayed.total, 3);
    assert.equal(replayed.page, page);
  }
  assert.equal(
    calls,
    3,
    "replaying all pages after reopen made no extra requests",
  );

  now = START + 30_000;
  const expired = await search(reopened, "source-a", 1);
  assert.deepEqual(expired, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: RETRY_AT,
  });
  for (const [page, fetchedAt, more] of [
    [2, START + 20_000, true],
    [3, START + 10_000, false],
  ]) {
    const stillFresh = await search(reopened, "source-a", page);
    assert.equal(stillFresh.fromCache, true);
    assert.equal(stillFresh.fetchedAt, fetchedAt);
    assert.equal(stillFresh.more, more);
    assert.equal(stillFresh.total, 3);
    assert.equal(stillFresh.page, page);
  }

  const otherSource = await search(reopened, "source-b", 2);
  assert.equal(otherSource.ok, true);
  assert.equal(otherSource.fetchedAt, now);
  assert.equal(otherSource.page, 2);
  assert.equal(calls, 4, "only the independent source made a new request");
});
