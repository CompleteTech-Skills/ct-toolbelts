import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    set(value) {
      assert.ok(value > current);
      current = value;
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

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
    counts: () => JSON.parse(contents).counts,
  };
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

async function runDelayedSettlement(t, outcome) {
  const file = memoryFile();
  const clock = controlledClock(Date.UTC(2026, 11, 30, 23, 59, 58));
  const original = createSearchCache({ file, now: clock.now });
  const started = deferred();
  const heldResponse = deferred();
  let sourceAsks = 0;

  const olderCall = original.search(
    "fixture-source",
    { text: "older query" },
    policy,
    async () => {
      sourceAsks++;
      started.resolve();
      return heldResponse.promise;
    },
  );
  await started.promise;
  assert.deepEqual(file.counts(), {
    [countKey("fixture-source", DAY_ONE)]: 1,
  });

  clock.set(Date.UTC(2026, 11, 31, 0, 0, 1));
  const reopened = createSearchCache({ file, now: clock.now });
  const newerCall = await reopened.search(
    "fixture-source",
    { text: "newer query" },
    policy,
    async () => {
      sourceAsks++;
      return { ok: true, results: ["new day result"] };
    },
  );
  assert.deepEqual(newerCall.results, ["new day result"]);
  assert.equal(sourceAsks, 2);
  assert.deepEqual(file.counts(), {
    [countKey("fixture-source", DAY_ONE)]: 1,
    [countKey("fixture-source", DAY_TWO)]: 1,
  });

  clock.set(Date.UTC(2026, 11, 31, 0, 0, 2));
  if (outcome === "success") {
    heldResponse.resolve({ ok: true, results: ["old day result"] });
    const result = await olderCall;
    assert.deepEqual(result.results, ["old day result"]);
  } else {
    heldResponse.resolve({
      ok: false,
      kind: "network-error",
      message: "synthetic failure",
    });
    const result = await olderCall;
    assert.equal(result.kind, "network-error");
  }

  assert.deepEqual(file.counts(), {
    [countKey("fixture-source", DAY_ONE)]: 1,
    [countKey("fixture-source", DAY_TWO)]: 1,
  });

  const postSettlement = createSearchCache({ file, now: clock.now });
  const blocked = await postSettlement.search(
    "fixture-source",
    { text: "another newer-day query" },
    policy,
    async () => {
      sourceAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, DAY_THREE_MIDNIGHT);
  assert.equal(sourceAsks, 2);

  const cachedNewer = await postSettlement.search(
    "fixture-source",
    { text: "newer query" },
    policy,
    async () => {
      sourceAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(cachedNewer.fromCache, true);
  assert.deepEqual(cachedNewer.results, ["new day result"]);
  assert.equal(sourceAsks, 2);

  clock.set(Date.UTC(2026, 11, 31, 0, 0, 3));
  let independentAsks = 0;
  const independent = await postSettlement.search(
    "independent-fixture-source",
    { text: "control query" },
    policy,
    async () => {
      independentAsks++;
      return { ok: true, results: ["control result"] };
    },
  );
  assert.deepEqual(independent.results, ["control result"]);
  assert.equal(independentAsks, 1);
  assert.deepEqual(file.counts(), {
    [countKey("fixture-source", DAY_ONE)]: 1,
    [countKey("fixture-source", DAY_TWO)]: 1,
    [countKey("independent-fixture-source", DAY_TWO)]: 1,
  });
}

test("an older successful response preserves next-day reservations after reopen", async (t) => {
  await runDelayedSettlement(t, "success");
});

test("an older failed response preserves next-day reservations after reopen", async (t) => {
  await runDelayedSettlement(t, "failure");
});
