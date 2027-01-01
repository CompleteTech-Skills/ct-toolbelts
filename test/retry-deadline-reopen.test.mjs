import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const UTC_DAY = "2026-12-30";
const START_TIME = Date.UTC(2026, 11, 30, 12, 0, 0);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const KEEP_MS = 10 * 60_000;
const RETRY_DELAY_MS = 5 * 60_000;
const RETRY_AT = START_TIME + RETRY_DELAY_MS;
const POLICY = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 3 };

function createMemoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
    readState() {
      return contents === undefined ? undefined : JSON.parse(contents);
    },
  };
}

function createClock(initialMs) {
  let current = initialMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.equal(
        nextMs >= current,
        true,
        `clock must not roll back from ${current} to ${nextMs}`,
      );
      assert.equal(
        new Date(nextMs).toISOString().slice(0, 10),
        UTC_DAY,
        "clock must stay inside one UTC day",
      );
      current = nextMs;
      return current;
    },
  };
}

function countKey(source) {
  return JSON.stringify([source, UTC_DAY]);
}

test("retry deadline keeps fresh hits usable, blocks misses without consuming quota, and isolates other sources across reopen", async () => {
  const file = createMemoryFile();
  const clock = createClock(START_TIME);
  const open = () => createSearchCache({ file, now: () => clock.now() });

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // 1. Seed a disk-eligible successful answer on source-a (slot 1 of 3).
  const initial = open();
  const savedInput = { text: "saved query", page: 1 };
  const seeded = await initial.search(
    "source-a",
    savedInput,
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "seeded-item" }] };
    },
  );
  assert.deepEqual(seeded, {
    ok: true,
    results: [{ id: "seeded-item" }],
    fetchedAt: START_TIME,
  });
  assert.equal(sourceAAsks, 1);

  // 2. Return a retryAt failure for a different query on source-a (slot 2 of 3).
  const triggerTime = clock.advanceTo(START_TIME + 30_000);
  const retryReply = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic retry later",
    retryAt: RETRY_AT,
  };
  const failed = await initial.search(
    "source-a",
    { text: "rate limited query" },
    POLICY,
    async () => {
      sourceAAsks += 1;
      return retryReply;
    },
  );
  assert.deepEqual(failed, retryReply);
  assert.equal(failed.fetchedAt, undefined);
  assert.equal(triggerTime < RETRY_AT, true);
  assert.equal(sourceAAsks, 2);

  const afterFailure = file.readState();
  assert.deepEqual(afterFailure.blocks, { "source-a": RETRY_AT });
  assert.deepEqual(afterFailure.counts, { [countKey("source-a")]: 2 });

  // 3. Reopen with the same in-memory file before the deadline.
  clock.advanceTo(START_TIME + 60_000);
  const reopened = open();

  // Fresh saved hit remains usable and does not contact source-a or consume quota.
  const hit = await reopened.search(
    "source-a",
    savedInput,
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "unexpected" }] };
    },
  );
  assert.deepEqual(hit, {
    ok: true,
    results: [{ id: "seeded-item" }],
    fetchedAt: START_TIME,
    fromCache: true,
  });
  assert.equal(sourceAAsks, 2);

  // Cache miss reports the stored retryAt deadline without calling ask.
  const firstMiss = await reopened.search(
    "source-a",
    { text: "missed query one" },
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "unexpected" }] };
    },
  );
  assert.deepEqual(firstMiss, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt: RETRY_AT,
  });
  assert.equal(sourceAAsks, 2);

  // A second miss 1ms before the deadline also reports the stored deadline.
  clock.advanceTo(RETRY_AT - 1);
  const secondMiss = await reopened.search(
    "source-a",
    { text: "missed query two" },
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "unexpected" }] };
    },
  );
  assert.deepEqual(secondMiss, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt: RETRY_AT,
  });
  assert.equal(sourceAAsks, 2);

  // A different source still works while source-a is blocked.
  const otherTime = clock.now();
  const other = await reopened.search(
    "source-b",
    { text: "other source query" },
    POLICY,
    async () => {
      sourceBAsks += 1;
      return { ok: true, results: [{ id: "source-b-item" }] };
    },
  );
  assert.deepEqual(other, {
    ok: true,
    results: [{ id: "source-b-item" }],
    fetchedAt: otherTime,
  });
  assert.equal(sourceBAsks, 1);

  const whileBlocked = file.readState();
  assert.deepEqual(whileBlocked.blocks, { "source-a": RETRY_AT });
  assert.deepEqual(whileBlocked.counts, {
    [countKey("source-a")]: 2,
    [countKey("source-b")]: 1,
  });

  // 4. Reopen once the deadline passes (still inside the same UTC day and keepMs).
  const resumedTime = clock.advanceTo(RETRY_AT);
  const afterDeadline = open();

  // Blocked misses consumed no reservations, so slot 3 of 3 is still available.
  const allowedAfterDeadline = await afterDeadline.search(
    "source-a",
    { text: "after deadline query" },
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "post-deadline-item" }] };
    },
  );
  assert.deepEqual(allowedAfterDeadline, {
    ok: true,
    results: [{ id: "post-deadline-item" }],
    fetchedAt: resumedTime,
  });
  assert.equal(sourceAAsks, 3);

  const afterResume = file.readState();
  assert.deepEqual(afterResume.blocks, {});
  assert.deepEqual(afterResume.counts, {
    [countKey("source-a")]: 3,
    [countKey("source-b")]: 1,
  });

  // The seeded answer is still fresh and served from cache even after the daily limit is full.
  const stillCached = await afterDeadline.search(
    "source-a",
    savedInput,
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "unexpected" }] };
    },
  );
  assert.deepEqual(stillCached, {
    ok: true,
    results: [{ id: "seeded-item" }],
    fetchedAt: START_TIME,
    fromCache: true,
  });
  assert.equal(sourceAAsks, 3);

  // The ordinary daily limit still applies to the next uncached lookup on source-a.
  clock.advanceTo(RETRY_AT + 1);
  const overDailyLimit = await afterDeadline.search(
    "source-a",
    { text: "over daily limit query" },
    POLICY,
    async () => {
      sourceAAsks += 1;
      return { ok: true, results: [{ id: "unexpected" }] };
    },
  );
  assert.deepEqual(overDailyLimit, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: NEXT_UTC_MIDNIGHT,
  });
  assert.equal(sourceAAsks, 3);

  // source-b keeps its own independent daily counter.
  const otherAfterDeadlineTime = clock.now();
  const otherAfterDeadline = await afterDeadline.search(
    "source-b",
    { text: "second other source query" },
    POLICY,
    async () => {
      sourceBAsks += 1;
      return { ok: true, results: [{ id: "source-b-item-2" }] };
    },
  );
  assert.deepEqual(otherAfterDeadline, {
    ok: true,
    results: [{ id: "source-b-item-2" }],
    fetchedAt: otherAfterDeadlineTime,
  });
  assert.equal(sourceBAsks, 2);
});
