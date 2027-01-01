import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const SOURCE = "crossover-source";
const OTHER_SOURCE = "independent-source";
const BOUNDARY = Date.UTC(2027, 0, 1);
const NEXT_RESET = Date.UTC(2027, 0, 2);
const POLICY = { saveToDisk: true, keepMs: 1, dailyLimit: 1 };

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

test("cache expiry at a daily quota reset uses only the new window allowance", async () => {
  const file = memoryFile();
  const clock = { value: BOUNDARY - 2_000 };
  const open = () => createSearchCache({ file, now: () => clock.value });
  const first = open();
  const seeded = {};
  const pages = [
    { name: "before", keepMs: 1_999 },
    { name: "at", keepMs: 2_000 },
    { name: "after", keepMs: 2_001 },
  ];

  for (const page of pages) {
    seeded[page.name] = await first.search(
      SOURCE,
      { text: `query ${page.name}`, page: 1 },
      { ...POLICY, keepMs: page.keepMs, dailyLimit: 3 },
      async () => ({ ok: true, results: [`seed ${page.name}`] }),
    );
    assert.equal(seeded[page.name].fetchedAt, clock.value);
  }

  clock.value = BOUNDARY;
  const reopened = open();
  const asks = { source: 0, other: 0 };
  const before = await reopened.search(
    SOURCE,
    { text: "query before", page: 1 },
    { ...POLICY, keepMs: pages[0].keepMs },
    async () => {
      asks.source++;
      return { ok: true, results: ["refetched before"] };
    },
  );
  assert.deepEqual(before.results, ["refetched before"]);
  assert.equal(before.fromCache, undefined);
  assert.equal(before.fetchedAt, BOUNDARY);

  const at = await reopened.search(
    SOURCE,
    { text: "query at", page: 1 },
    { ...POLICY, keepMs: pages[1].keepMs },
    async () => {
      asks.source++;
      return { ok: true, results: ["unexpected at"] };
    },
  );
  assert.equal(at.ok, false);
  assert.equal(at.kind, "limit-reached");
  assert.equal(at.retryAt, NEXT_RESET);
  assert.equal(asks.source, 1);

  const after = await reopened.search(
    SOURCE,
    { text: "query after", page: 1 },
    { ...POLICY, keepMs: pages[2].keepMs },
    async () => {
      asks.source++;
      return { ok: true, results: ["unexpected after"] };
    },
  );
  assert.deepEqual(after.results, ["seed after"]);
  assert.equal(after.fromCache, true);
  assert.equal(after.fetchedAt, BOUNDARY - 2_000);
  assert.equal(asks.source, 1);

  const independent = await reopened.search(
    OTHER_SOURCE,
    { text: "query before", page: 1 },
    POLICY,
    async () => {
      asks.other++;
      return { ok: true, results: ["independent result"] };
    },
  );
  assert.deepEqual(independent.results, ["independent result"]);
  assert.equal(asks.other, 1);
  assert.deepEqual(file.counts(), {
    [countKey(SOURCE, "2026-12-31")]: 3,
    [countKey(SOURCE, "2027-01-01")]: 1,
    [countKey(OTHER_SOURCE, "2027-01-01")]: 1,
  });
});
