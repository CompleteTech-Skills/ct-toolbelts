import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const KEEP_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const OFFSETS = {
  pageOne: -20_000,
  pageTwo: -10_000,
  spendLast: -8_000,
  beforeReset: -1,
  afterReset: 0,
  afterPageTwoExpiry: 5_000,
};

const MONTH_CASES = [
  {
    label: "ordinary February",
    fromDay: "2027-02-28",
    toDay: "2027-03-01",
    resetAt: Date.UTC(2027, 2, 1, 0, 0, 0),
  },
  {
    label: "leap February",
    fromDay: "2028-02-29",
    toDay: "2028-03-01",
    resetAt: Date.UTC(2028, 2, 1, 0, 0, 0),
  },
  {
    label: "thirty-day month",
    fromDay: "2027-04-30",
    toDay: "2027-05-01",
    resetAt: Date.UTC(2027, 4, 1, 0, 0, 0),
  },
];

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.ok(
        nextMs > current,
        `expected clock to advance strictly past ${current}, got ${nextMs}`,
      );
      current = nextMs;
      return current;
    },
  };
}

function createMemoryStore() {
  let contents;
  let queue = Promise.resolve();
  return {
    async withLock(operation) {
      const previous = queue;
      let release;
      queue = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
    snapshot() {
      return contents === undefined ? undefined : JSON.parse(contents);
    },
  };
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function assertLimit(answer, source, retryAt) {
  assert.deepEqual(answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt,
  });
}

function assertFresh(answer, expectedResults, expectedFetchedAt) {
  assert.deepEqual(answer, {
    ok: true,
    results: expectedResults,
    fetchedAt: expectedFetchedAt,
  });
  assert.equal("fromCache" in answer, false);
}

function assertCached(answer, expectedResults, expectedFetchedAt) {
  assert.deepEqual(answer, {
    ok: true,
    results: expectedResults,
    fetchedAt: expectedFetchedAt,
    fromCache: true,
  });
}

for (const monthCase of MONTH_CASES) {
  test(`cached sibling page outlives daily reset over ${monthCase.label}`, async () => {
    const { resetAt, fromDay, toDay } = monthCase;
    const pageOneAt = resetAt + OFFSETS.pageOne;
    const pageTwoAt = resetAt + OFFSETS.pageTwo;
    const spendLastAt = resetAt + OFFSETS.spendLast;
    const beforeResetAt = resetAt + OFFSETS.beforeReset;
    const afterResetAt = resetAt + OFFSETS.afterReset;
    const afterPageTwoExpiryAt = resetAt + OFFSETS.afterPageTwoExpiry;

    assert.equal(utcDay(pageOneAt), fromDay);
    assert.equal(utcDay(pageTwoAt), fromDay);
    assert.equal(utcDay(spendLastAt), fromDay);
    assert.equal(utcDay(beforeResetAt), fromDay);
    assert.equal(utcDay(afterResetAt), toDay);
    assert.equal(utcDay(afterPageTwoExpiryAt), toDay);

    // Same elapsed interval invariants across every month shape.
    assert.equal(pageTwoAt - pageOneAt, 10_000);
    assert.equal(beforeResetAt - pageOneAt, 19_999);
    assert.equal(beforeResetAt - pageTwoAt, 9_999);
    assert.equal(afterResetAt - pageOneAt, 20_000);
    assert.equal(afterResetAt - pageTwoAt, 10_000);
    assert.equal(afterPageTwoExpiryAt - pageTwoAt, KEEP_MS);

    const store = createMemoryStore();
    const clock = createClock(pageOneAt);
    const handleA = createSearchCache({ file: store, now: () => clock.now() });
    const handleB = createSearchCache({ file: store, now: () => clock.now() });

    const limitedPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 3 };
    const controlPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 5 };

    const counts = {
      limitedPage1: 0,
      limitedPage2: 0,
      limitedOther: 0,
      controlPage1: 0,
      controlPage2: 0,
      controlOther: 0,
    };

    const page1Input = { text: "shared-query", limit: 5, page: 1 };
    const page2Input = { text: "shared-query", limit: 5, page: 2 };
    const otherInput = { text: "other-query", limit: 5, page: 1 };

    // Fetch page 1 on handleA for both sources.
    const limitedFirst = await handleA.search(
      "source-a",
      page1Input,
      limitedPolicy,
      async () => {
        counts.limitedPage1++;
        return { ok: true, results: [`source-a:p1:${counts.limitedPage1}`] };
      },
    );
    const controlFirst = await handleA.search(
      "source-b",
      page1Input,
      controlPolicy,
      async () => {
        counts.controlPage1++;
        return { ok: true, results: [`source-b:p1:${counts.controlPage1}`] };
      },
    );
    assertFresh(limitedFirst, ["source-a:p1:1"], pageOneAt);
    assertFresh(controlFirst, ["source-b:p1:1"], pageOneAt);

    // Fetch sibling page 2 on handleB for both sources.
    clock.advanceTo(pageTwoAt);
    const limitedSecond = await handleB.search(
      "source-a",
      page2Input,
      limitedPolicy,
      async () => {
        counts.limitedPage2++;
        return { ok: true, results: [`source-a:p2:${counts.limitedPage2}`] };
      },
    );
    const controlSecond = await handleB.search(
      "source-b",
      page2Input,
      controlPolicy,
      async () => {
        counts.controlPage2++;
        return { ok: true, results: [`source-b:p2:${counts.controlPage2}`] };
      },
    );
    assertFresh(limitedSecond, ["source-a:p2:1"], pageTwoAt);
    assertFresh(controlSecond, ["source-b:p2:1"], pageTwoAt);

    // Spend source-a's last daily request on a different query via handleA.
    // Control source-b stays well below its daily limit (3 of 5 after this).
    clock.advanceTo(spendLastAt);
    const limitedOther = await handleA.search(
      "source-a",
      otherInput,
      limitedPolicy,
      async () => {
        counts.limitedOther++;
        return { ok: true, results: [`source-a:other:${counts.limitedOther}`] };
      },
    );
    const controlOther = await handleA.search(
      "source-b",
      otherInput,
      controlPolicy,
      async () => {
        counts.controlOther++;
        return { ok: true, results: [`source-b:other:${counts.controlOther}`] };
      },
    );
    assertFresh(limitedOther, ["source-a:other:1"], spendLastAt);
    assertFresh(controlOther, ["source-b:other:1"], spendLastAt);

    assert.deepEqual(store.snapshot().counts, {
      [countKey("source-a", fromDay)]: 3,
      [countKey("source-b", fromDay)]: 3,
    });

    // Immediately before the UTC midnight boundary (via handleB):
    // - page 1 has expired: source-a is blocked until resetAt; control source-b refetches.
    // - page 2 is still fresh: both sources serve the cached entry from pageTwoAt.
    clock.advanceTo(beforeResetAt);
    const limitedPage1Before = await handleB.search(
      "source-a",
      page1Input,
      limitedPolicy,
      async () => {
        counts.limitedPage1++;
        return { ok: true, results: ["unexpected"] };
      },
    );
    const limitedPage2Before = await handleB.search(
      "source-a",
      page2Input,
      limitedPolicy,
      async () => {
        counts.limitedPage2++;
        return { ok: true, results: ["unexpected"] };
      },
    );
    const controlPage1Before = await handleB.search(
      "source-b",
      page1Input,
      controlPolicy,
      async () => {
        counts.controlPage1++;
        return { ok: true, results: [`source-b:p1:${counts.controlPage1}`] };
      },
    );
    const controlPage2Before = await handleB.search(
      "source-b",
      page2Input,
      controlPolicy,
      async () => {
        counts.controlPage2++;
        return { ok: true, results: ["unexpected"] };
      },
    );

    assertLimit(limitedPage1Before, "source-a", resetAt);
    assertCached(limitedPage2Before, ["source-a:p2:1"], pageTwoAt);
    assertFresh(controlPage1Before, ["source-b:p1:2"], beforeResetAt);
    assertCached(controlPage2Before, ["source-b:p2:1"], pageTwoAt);

    assert.deepEqual(counts, {
      limitedPage1: 1,
      limitedPage2: 1,
      limitedOther: 1,
      controlPage1: 2,
      controlPage2: 1,
      controlOther: 1,
    });

    // Immediately at/after the UTC midnight boundary (via handleA):
    // - source-a's daily limit has reset, so expired page 1 refetches live.
    // - source-a's sibling page 2 outlives the reset and stays cached from pageTwoAt.
    // - control source-b serves page 1 from beforeResetAt and page 2 from pageTwoAt.
    clock.advanceTo(afterResetAt);
    const limitedPage1After = await handleA.search(
      "source-a",
      page1Input,
      limitedPolicy,
      async () => {
        counts.limitedPage1++;
        return { ok: true, results: [`source-a:p1:${counts.limitedPage1}`] };
      },
    );
    const limitedPage2After = await handleA.search(
      "source-a",
      page2Input,
      limitedPolicy,
      async () => {
        counts.limitedPage2++;
        return { ok: true, results: ["unexpected"] };
      },
    );
    const controlPage1After = await handleA.search(
      "source-b",
      page1Input,
      controlPolicy,
      async () => {
        counts.controlPage1++;
        return { ok: true, results: ["unexpected"] };
      },
    );
    const controlPage2After = await handleA.search(
      "source-b",
      page2Input,
      controlPolicy,
      async () => {
        counts.controlPage2++;
        return { ok: true, results: ["unexpected"] };
      },
    );

    assertFresh(limitedPage1After, ["source-a:p1:2"], afterResetAt);
    assertCached(limitedPage2After, ["source-a:p2:1"], pageTwoAt);
    assertCached(controlPage1After, ["source-b:p1:2"], beforeResetAt);
    assertCached(controlPage2After, ["source-b:p2:1"], pageTwoAt);

    assert.deepEqual(counts, {
      limitedPage1: 2,
      limitedPage2: 1,
      limitedOther: 1,
      controlPage1: 2,
      controlPage2: 1,
      controlOther: 1,
    });
    assert.deepEqual(store.snapshot().counts, {
      [countKey("source-a", fromDay)]: 3,
      [countKey("source-b", fromDay)]: 4,
      [countKey("source-a", toDay)]: 1,
    });

    // Once sibling page 2 reaches its own expiry after reset, it refetches live
    // while source-a's refreshed page 1 remains cached from afterResetAt.
    clock.advanceTo(afterPageTwoExpiryAt);
    const limitedPage2Expired = await handleB.search(
      "source-a",
      page2Input,
      limitedPolicy,
      async () => {
        counts.limitedPage2++;
        return { ok: true, results: [`source-a:p2:${counts.limitedPage2}`] };
      },
    );
    const limitedPage1StillCached = await handleB.search(
      "source-a",
      page1Input,
      limitedPolicy,
      async () => {
        counts.limitedPage1++;
        return { ok: true, results: ["unexpected"] };
      },
    );
    const controlPage2Expired = await handleB.search(
      "source-b",
      page2Input,
      controlPolicy,
      async () => {
        counts.controlPage2++;
        return { ok: true, results: [`source-b:p2:${counts.controlPage2}`] };
      },
    );

    assertFresh(limitedPage2Expired, ["source-a:p2:2"], afterPageTwoExpiryAt);
    assertCached(limitedPage1StillCached, ["source-a:p1:2"], afterResetAt);
    assertFresh(controlPage2Expired, ["source-b:p2:2"], afterPageTwoExpiryAt);

    assert.deepEqual(counts, {
      limitedPage1: 2,
      limitedPage2: 2,
      limitedOther: 1,
      controlPage1: 2,
      controlPage2: 2,
      controlOther: 1,
    });
    assert.deepEqual(store.snapshot().counts, {
      [countKey("source-a", fromDay)]: 3,
      [countKey("source-b", fromDay)]: 4,
      [countKey("source-a", toDay)]: 2,
      [countKey("source-b", toDay)]: 1,
    });

    // Confirm a blocked request on the new day reports the next UTC midnight.
    const nextResetAt = resetAt + DAY_MS;
    const spareAfterReset = await handleA.search(
      "source-a",
      { text: "new-day-slot-3", limit: 5, page: 1 },
      limitedPolicy,
      async () => {
        counts.limitedOther++;
        return { ok: true, results: [`source-a:other:${counts.limitedOther}`] };
      },
    );
    assertFresh(spareAfterReset, ["source-a:other:2"], afterPageTwoExpiryAt);

    const blockedNewDay = await handleB.search(
      "source-a",
      { text: "new-day-overflow", limit: 5, page: 1 },
      limitedPolicy,
      async () => {
        counts.limitedOther++;
        return { ok: true, results: ["unexpected"] };
      },
    );
    assertLimit(blockedNewDay, "source-a", nextResetAt);
    assert.deepEqual(counts, {
      limitedPage1: 2,
      limitedPage2: 2,
      limitedOther: 2,
      controlPage1: 2,
      controlPage2: 2,
      controlOther: 1,
    });
  });
}
