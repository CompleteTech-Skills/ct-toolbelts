import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12);
const SOURCE = "paged-source";
const CONTROL = "control-source";
const query = { text: "fixture query", owner: "fixture", limit: 5 };
const pageInput = (page) => ({ ...query, page });
const policy = { saveToDisk: true, keepMs: 100, dailyLimit: 5 };
const controlPolicy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 2 };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createStore() {
  let contents;
  let tail = Promise.resolve();
  const file = {
    withLock(operation) {
      const next = tail.then(operation, operation);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  };
  return {
    open(now) {
      return createSearchCache({ file, now });
    },
    state() {
      return JSON.parse(contents);
    },
  };
}

const ok = (...results) => ({ ok: true, results });

test("late page answers cannot replace post-clear empty or nonempty pages", async () => {
  const store = createStore();
  let now = START;
  const clock = () => now;
  const cache = store.open(clock);
  const oldPageOne = deferred();
  const oldPageTwo = deferred();
  const oldPageOneStarted = deferred();
  const oldPageTwoStarted = deferred();
  let sourceAsks = 0;
  let controlAsks = 0;

  // Both distinct continuation pages are in flight when the shared cache clears.
  const oldOne = cache.search(SOURCE, pageInput(1), policy, () => {
    sourceAsks++;
    oldPageOneStarted.resolve();
    return oldPageOne.promise;
  });
  const oldTwo = cache.search(SOURCE, pageInput(2), policy, () => {
    sourceAsks++;
    oldPageTwoStarted.resolve();
    return oldPageTwo.promise;
  });
  await Promise.all([oldPageOneStarted.promise, oldPageTwoStarted.promise]);
  assert.equal(sourceAsks, 2);

  // A separate source provides a control for the clear and daily accounting.
  const controlBeforeClearAt = now;
  const controlBeforeClear = await cache.search(
    CONTROL,
    pageInput(1),
    controlPolicy,
    async () => {
      controlAsks++;
      return ok("control-before-clear");
    },
  );
  assert.equal(controlBeforeClear.fetchedAt, controlBeforeClearAt);
  await cache.clear();

  // Re-fetch the pages with their empty and nonempty answers reversed.
  const pageOneAt = START + 10;
  now = pageOneAt;
  const currentOne = await cache.search(
    SOURCE,
    pageInput(1),
    policy,
    async () => {
      sourceAsks++;
      return ok();
    },
  );
  assert.deepEqual(currentOne.results, []);
  assert.equal(currentOne.fetchedAt, pageOneAt);

  const pageTwoAt = START + 20;
  now = pageTwoAt;
  const currentTwo = await cache.search(
    SOURCE,
    pageInput(2),
    policy,
    async () => {
      sourceAsks++;
      return ok("current-page-two");
    },
  );
  assert.deepEqual(currentTwo.results, ["current-page-two"]);
  assert.equal(currentTwo.fetchedAt, pageTwoAt);
  assert.equal(sourceAsks, 4);

  // Finish pre-clear work last, with the opposite page contents.
  now = START + 30;
  oldPageOne.resolve(ok("stale-page-one"));
  assert.deepEqual((await oldOne).results, ["stale-page-one"]);
  now = START + 40;
  oldPageTwo.resolve(ok());
  assert.deepEqual((await oldTwo).results, []);

  const reopened = store.open(clock);
  now = START + 50;
  const hitOne = await reopened.search(
    SOURCE,
    pageInput(1),
    policy,
    async () => {
      sourceAsks++;
      return ok("unexpected-page-one");
    },
  );
  const hitTwo = await reopened.search(
    SOURCE,
    pageInput(2),
    policy,
    async () => {
      sourceAsks++;
      return ok("unexpected-page-two");
    },
  );
  assert.equal(hitOne.fromCache, true);
  assert.deepEqual(hitOne.results, []);
  assert.equal(hitOne.fetchedAt, pageOneAt);
  assert.equal(hitTwo.fromCache, true);
  assert.deepEqual(hitTwo.results, ["current-page-two"]);
  assert.equal(hitTwo.fetchedAt, pageTwoAt);
  assert.equal(sourceAsks, 4, "late answers did not replace or refetch pages");

  // Clear retained the two old and two refreshed source reservations.
  assert.equal(store.state().counts[JSON.stringify([SOURCE, "2026-12-30"])], 4);

  // Only page one has expired; refreshing it uses the fifth and final slot.
  now = pageOneAt + policy.keepMs;
  const expiredOne = await reopened.search(
    SOURCE,
    pageInput(1),
    policy,
    async () => {
      sourceAsks++;
      return ok("refreshed-page-one");
    },
  );
  assert.equal(expiredOne.fromCache, undefined);
  assert.deepEqual(expiredOne.results, ["refreshed-page-one"]);
  assert.equal(expiredOne.fetchedAt, now);
  const stillFreshTwo = await reopened.search(
    SOURCE,
    pageInput(2),
    policy,
    async () => {
      sourceAsks++;
      return ok("unexpected-page-two-after-expiry");
    },
  );
  assert.equal(stillFreshTwo.fromCache, true);
  assert.equal(stillFreshTwo.fetchedAt, pageTwoAt);
  assert.equal(sourceAsks, 5);

  const sourceAtLimit = await reopened.search(
    SOURCE,
    pageInput(3),
    policy,
    async () => {
      sourceAsks++;
      return ok("unexpected-page-three");
    },
  );
  assert.equal(sourceAtLimit.kind, "limit-reached");
  assert.equal(sourceAsks, 5);

  // The control source has its own count and can still use its remaining slot.
  const controlAfterClear = await reopened.search(
    CONTROL,
    pageInput(2),
    controlPolicy,
    async () => {
      controlAsks++;
      return ok("control-after-clear");
    },
  );
  assert.deepEqual(controlAfterClear.results, ["control-after-clear"]);
  assert.equal(controlAsks, 2);
  assert.equal(
    store.state().counts[JSON.stringify([CONTROL, "2026-12-30"])],
    2,
  );
});
