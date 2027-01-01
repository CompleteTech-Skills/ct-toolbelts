import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY = "2026-12-31";
const SOURCE = "outer-source";
const INNER_SOURCE = "inner-source";
const LAST_SOURCE = "last-source";
const POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };

function makeStore() {
  const context = new AsyncLocalStorage();
  let text;
  let tail = Promise.resolve();
  let locked = false;
  return {
    file() {
      return {
        async withLock(operation) {
          if (context.getStore()?.insideAsk && locked) {
            throw new Error(
              "lock cycle: cache callback waited for held storage lock",
            );
          }
          const ready = tail;
          let release;
          tail = new Promise((resolve) => (release = resolve));
          await ready;
          locked = true;
          try {
            return await operation();
          } finally {
            locked = false;
            release();
          }
        },
        async read() {
          return text;
        },
        async replace(next) {
          text = next;
        },
      };
    },
    inAsk(operation) {
      return context.run({ insideAsk: true }, operation);
    },
    get text() {
      return text;
    },
  };
}

function handle(store, clock) {
  return createSearchCache({ file: store.file(), now: () => clock.value });
}

function query(text, page = 1) {
  return { text, page, limit: 10 };
}

const answer = (label) => ({ ok: true, results: [label] });
const countKey = (source) => JSON.stringify([source, DAY]);

test("nested cache searches release shared storage lock and replay durable results", async () => {
  const store = makeStore();
  const clock = { value: Date.UTC(2026, 11, 31, 12) };
  const first = handle(store, clock);
  const second = handle(store, clock);
  let innerHitAsks = 0;
  let innerMissAsks = 0;
  let outerAsks = 0;
  let competingAsks = 0;

  const innerHit = await first.search(
    INNER_SOURCE,
    query("warm result"),
    POLICY,
    async () => {
      innerHitAsks++;
      return answer("inner hit");
    },
  );
  assert.deepEqual(innerHit.results, ["inner hit"]);
  assert.equal(innerHitAsks, 1);

  await assert.rejects(
    first.search(SOURCE, query("outer work", 1), POLICY, async () => {
      outerAsks++;
      await store.inAsk(async () => {
        const hit = await second.search(
          INNER_SOURCE,
          query("warm result"),
          POLICY,
          async () => {
            innerHitAsks++;
            return answer("unexpected inner miss");
          },
        );
        assert.equal(hit.fromCache, true);
        assert.deepEqual(hit.results, ["inner hit"]);

        const miss = await second.search(
          LAST_SOURCE,
          query("nested miss"),
          POLICY,
          async () => {
            innerMissAsks++;
            return answer("nested success");
          },
        );
        assert.deepEqual(miss.results, ["nested success"]);

        const competitor = await second.search(
          SOURCE,
          query("outer work", 2),
          POLICY,
          async () => {
            competingAsks++;
            return answer("over budget");
          },
        );
        assert.equal(competitor.ok, false);
        assert.equal(competitor.kind, "limit-reached");
        assert.equal(competingAsks, 0);
      });
      throw new Error("outer request failed after nested success");
    }),
    /outer request failed after nested success/,
  );

  assert.equal(outerAsks, 1);
  assert.equal(innerHitAsks, 1);
  assert.equal(innerMissAsks, 1);
  assert.equal(competingAsks, 0);
  const state = JSON.parse(store.text);
  assert.equal(state.counts[countKey(INNER_SOURCE)], 1);
  assert.equal(state.counts[countKey(LAST_SOURCE)], 1);
  assert.equal(state.counts[countKey(SOURCE)], 1);
  assert.equal(Object.values(state.results).length, 2);

  const reopened = handle(store, clock);
  const reopenedHit = await reopened.search(
    INNER_SOURCE,
    query("warm result"),
    POLICY,
    async () => {
      innerHitAsks++;
      return answer("unexpected reopened inner miss");
    },
  );
  assert.equal(reopenedHit.fromCache, true);
  assert.deepEqual(reopenedHit.results, ["inner hit"]);
  const replay = await reopened.search(
    LAST_SOURCE,
    query("nested miss"),
    POLICY,
    async () => {
      innerMissAsks++;
      return answer("unexpected reopened miss");
    },
  );
  assert.equal(replay.fromCache, true);
  assert.deepEqual(replay.results, ["nested success"]);
  assert.equal(innerHitAsks, 1);
  assert.equal(innerMissAsks, 1);
  assert.equal(replay.fetchedAt, clock.value);
  const reopenedState = JSON.parse(store.text);
  assert.equal(reopenedState.counts[countKey(LAST_SOURCE)], 1);
  assert.deepEqual(
    Object.values(reopenedState.results).map((result) => result.fetchedAt),
    [clock.value, clock.value],
  );
});
