import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12);
const KEEP_MS = 60_000;
const RETRY_AT = START + 3_600_000;

function controlledClock(start) {
  let time = start;
  return {
    now: () => time,
    set(value) {
      time = value;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sharedCacheFile() {
  let durable;
  let failNextReplace = false;
  let lock = Promise.resolve();
  return {
    failNextReplace() {
      failNextReplace = true;
    },
    durableState() {
      return durable === undefined ? undefined : JSON.parse(durable);
    },
    createHandle() {
      return {
        withLock(operation) {
          const result = lock.then(operation);
          lock = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        },
        async read() {
          return durable;
        },
        async replace(text) {
          if (failNextReplace) {
            failNextReplace = false;
            throw new Error("injected clear replacement failure");
          }
          durable = text;
        },
      };
    },
  };
}

function result(source, key) {
  return { ok: true, results: [{ source, key }] };
}

const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };

test("failed shared clear keeps durable answers readable and retry clears without losing budgets or accepting stale work", async () => {
  const clock = controlledClock(START);
  const file = sharedCacheFile();
  const first = createSearchCache({
    file: file.createHandle(),
    now: clock.now,
  });
  const calls = [];
  const ask =
    (source, key, answer = result(source, key)) =>
    async () => {
      calls.push(`${source}:${key}`);
      return answer;
    };

  for (const [source, key] of [
    ["quota", "page-1"],
    ["quota", "page-2"],
    ["deadline", "page-1"],
  ]) {
    assert.deepEqual(
      await first.search(
        source,
        { text: "shared", page: key },
        policy,
        ask(source, key),
      ),
      { ...result(source, key), fetchedAt: START },
    );
  }
  assert.deepEqual(
    await first.search(
      "deadline",
      { text: "future retry", page: 2 },
      policy,
      ask("deadline", "future-retry", {
        ok: false,
        kind: "offline",
        message: "try later",
        retryAt: RETRY_AT,
      }),
    ),
    {
      ok: false,
      kind: "offline",
      message: "try later",
      retryAt: RETRY_AT,
    },
  );
  assert.deepEqual(calls, [
    "quota:page-1",
    "quota:page-2",
    "deadline:page-1",
    "deadline:future-retry",
  ]);

  const pendingStarted = deferred();
  const pendingReply = deferred();
  const oldRequest = first.search(
    "late",
    { text: "held page", page: 3 },
    { ...policy, dailyLimit: 4 },
    () => {
      calls.push("late:held-page");
      pendingStarted.resolve();
      return pendingReply.promise;
    },
  );
  await pendingStarted.promise;

  const durableBeforeClear = file.durableState();
  assert.equal(Object.keys(durableBeforeClear.results).length, 3);
  assert.equal(durableBeforeClear.counts['["quota","2026-12-30"]'], 2);
  assert.equal(durableBeforeClear.blocks.deadline, RETRY_AT);
  assert.equal(durableBeforeClear.counts['["late","2026-12-30"]'], 1);

  file.failNextReplace();
  await assert.rejects(first.clear(), /injected clear replacement failure/);
  assert.deepEqual(file.durableState(), durableBeforeClear);

  const observer = createSearchCache({
    file: file.createHandle(),
    now: clock.now,
  });
  for (const [source, key] of [
    ["quota", "page-1"],
    ["quota", "page-2"],
    ["deadline", "page-1"],
  ]) {
    assert.deepEqual(
      await observer.search(
        source,
        { text: "shared", page: key },
        policy,
        ask(source, `unexpected-${key}`),
      ),
      { ...result(source, key), fetchedAt: START, fromCache: true },
    );
  }
  assert.deepEqual(calls, [
    "quota:page-1",
    "quota:page-2",
    "deadline:page-1",
    "deadline:future-retry",
    "late:held-page",
  ]);

  await first.clear();
  assert.deepEqual(file.durableState().results, {});
  assert.deepEqual(file.durableState().counts, durableBeforeClear.counts);
  assert.deepEqual(file.durableState().blocks, durableBeforeClear.blocks);

  const reopened = createSearchCache({
    file: file.createHandle(),
    now: clock.now,
  });
  const quotaRefusal = await reopened.search(
    "quota",
    { text: "shared", page: "page-1" },
    policy,
    ask("quota", "must-not-run"),
  );
  assert.deepEqual(quotaRefusal, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for quota",
    retryAt: Date.UTC(2026, 11, 31),
  });
  const deadlineRefusal = await reopened.search(
    "deadline",
    { text: "new after clear", page: 9 },
    policy,
    ask("deadline", "must-not-run"),
  );
  assert.deepEqual(deadlineRefusal, {
    ok: false,
    kind: "limit-reached",
    message: "Search source deadline asked to wait",
    retryAt: RETRY_AT,
  });

  clock.set(START + 1_000);
  pendingReply.resolve(result("late", "stale-answer"));
  assert.deepEqual(await oldRequest, {
    ...result("late", "stale-answer"),
    fetchedAt: START + 1_000,
  });
  assert.deepEqual(file.durableState().results, {});

  const afterClearCalls = [];
  const refreshed = await reopened.search(
    "late",
    { text: "held page", page: 3 },
    { ...policy, dailyLimit: 4 },
    async () => {
      afterClearCalls.push("late:held-page");
      return result("late", "fresh-answer");
    },
  );
  assert.deepEqual(refreshed, {
    ...result("late", "fresh-answer"),
    fetchedAt: START + 1_000,
  });
  assert.deepEqual(afterClearCalls, ["late:held-page"]);
  assert.deepEqual(file.durableState().results, {
    [Object.keys(file.durableState().results)[0]]: {
      fetchedAt: START + 1_000,
      keepMs: KEEP_MS,
      answer: result("late", "fresh-answer"),
    },
  });
  assert.deepEqual(calls, [
    "quota:page-1",
    "quota:page-2",
    "deadline:page-1",
    "deadline:future-retry",
    "late:held-page",
  ]);
});
