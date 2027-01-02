import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY_ONE = Date.UTC(2026, 11, 30, 10, 0, 0);
const DAY_TWO = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE = Date.UTC(2027, 0, 1, 0, 0, 0);
const KEEP_MS = 18 * 60 * 60 * 1000;

async function withFixturePath(t, name = "search-cache.json") {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-toolbelts-quota-rev-"));
  const dir = await realpath(rawDir);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return join(dir, name);
}

async function readState(fixturePath) {
  return JSON.parse(await readFile(fixturePath, "utf8"));
}

function queryId(source, input) {
  return `${source}|${input.text}|${input.owner ?? ""}|${input.page ?? ""}`;
}

test("daily request count survives lowering and raising a source limit within the same day", async (t) => {
  const fixturePath = await withFixturePath(t);
  let now = DAY_ONE;
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(fixturePath), now: () => now });

  const invoked = [];
  const blocked = [];

  const runSearch = async (cache, source, input, dailyLimit, tag) => {
    const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit };
    const result = await cache.search(source, input, policy, async () => {
      invoked.push(queryId(source, input));
      return { ok: true, results: [{ tag, source, ...input }] };
    });
    if (!result.ok && result.kind === "limit-reached") {
      blocked.push(queryId(source, input));
    }
    return result;
  };

  const alphaQ1 = { text: "widget", owner: "owner-one", page: 1 };
  const alphaQ2 = { text: "widget", owner: "owner-one", page: 2 };
  const alphaQ3 = { text: "widget", owner: "owner-two", page: 1 };
  const alphaQ4 = { text: "widget", owner: "owner-three", page: 1 };
  const alphaQ5 = { text: "widget", owner: "owner-one", page: 3 };
  const alphaQ6 = { text: "gadget", owner: "owner-two", page: 2 };
  const alphaQ7 = { text: "gadget", owner: "owner-four", page: 1 };
  const alphaQ8 = { text: "gadget", owner: "owner-four", page: 2 };
  const betaQ1 = { text: "widget", owner: "owner-one", page: 1 };
  const betaQ2 = { text: "widget", owner: "owner-two", page: 2 };

  // Phase 1: Spend 3 requests on source-alpha with an initial daily limit of 5.
  const initial = openCache();
  const r1 = await runSearch(initial, "source-alpha", alphaQ1, 5, "alpha-1");
  now += 60_000;
  const r2 = await runSearch(initial, "source-alpha", alphaQ2, 5, "alpha-2");
  now += 60_000;
  const r3 = await runSearch(initial, "source-alpha", alphaQ3, 5, "alpha-3");

  assert.equal(r1.ok, true);
  assert.equal(r1.fromCache, undefined);
  assert.equal(r1.fetchedAt, DAY_ONE);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);

  // Fresh cached entry returns without invoking ask or consuming quota.
  const hitPhase1 = await runSearch(
    initial,
    "source-alpha",
    alphaQ1,
    5,
    "unexpected",
  );
  assert.equal(hitPhase1.ok, true);
  assert.equal(hitPhase1.fromCache, true);
  assert.equal(hitPhase1.fetchedAt, DAY_ONE);
  assert.deepEqual(hitPhase1.results, [
    { tag: "alpha-1", source: "source-alpha", ...alphaQ1 },
  ]);

  let persisted = await readState(fixturePath);
  assert.equal(persisted.counts['["source-alpha","2026-12-30"]'], 3);

  // Phase 2: Reopen with a lower limit (2 < 3 already spent).
  now += 5 * 60_000;
  const lowered = openCache();

  // Previously cached fresh entry remains usable even when over the lower limit.
  const hitPhase2 = await runSearch(
    lowered,
    "source-alpha",
    alphaQ1,
    2,
    "unexpected",
  );
  assert.equal(hitPhase2.ok, true);
  assert.equal(hitPhase2.fromCache, true);
  assert.equal(hitPhase2.fetchedAt, DAY_ONE);

  // Multiple distinct owner/page misses are all refused with limit-reached.
  for (const input of [alphaQ4, alphaQ5, alphaQ6]) {
    const denied = await runSearch(
      lowered,
      "source-alpha",
      input,
      2,
      "unexpected",
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.kind, "limit-reached");
    assert.equal(denied.retryAt, DAY_TWO);
    assert.match(denied.message, /source-alpha/);
  }

  // A second source keeps its own independent count on the same fixture file.
  const betaFirst = await runSearch(
    lowered,
    "source-beta",
    betaQ1,
    2,
    "beta-1",
  );
  assert.equal(betaFirst.ok, true);
  assert.equal(betaFirst.fromCache, undefined);

  persisted = await readState(fixturePath);
  assert.equal(persisted.counts['["source-alpha","2026-12-30"]'], 3);
  assert.equal(persisted.counts['["source-beta","2026-12-30"]'], 1);

  // Phase 3: Reopen with a higher limit (5 > 3 already spent).
  // Only 2 remaining requests should invoke ask before hitting limit-reached.
  now += 10 * 60_000;
  const raised = openCache();

  const hitPhase3 = await runSearch(
    raised,
    "source-alpha",
    alphaQ2,
    5,
    "unexpected",
  );
  assert.equal(hitPhase3.ok, true);
  assert.equal(hitPhase3.fromCache, true);
  assert.equal(hitPhase3.fetchedAt, DAY_ONE + 60_000);

  const r4 = await runSearch(raised, "source-alpha", alphaQ4, 5, "alpha-4");
  const r5 = await runSearch(raised, "source-alpha", alphaQ5, 5, "alpha-5");
  assert.equal(r4.ok, true);
  assert.equal(r4.fromCache, undefined);
  assert.equal(r5.ok, true);
  assert.equal(r5.fromCache, undefined);

  // Now exhausted at 5/5: distinct owner and page misses are refused.
  for (const input of [alphaQ6, alphaQ7, alphaQ8]) {
    const denied = await runSearch(
      raised,
      "source-alpha",
      input,
      5,
      "unexpected",
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.kind, "limit-reached");
    assert.equal(denied.retryAt, DAY_TWO);
    assert.match(denied.message, /source-alpha/);
  }

  // Fresh entry from the raised phase remains usable while exhausted.
  const hitAfterExhaust = await runSearch(
    raised,
    "source-alpha",
    alphaQ4,
    5,
    "unexpected",
  );
  assert.equal(hitAfterExhaust.ok, true);
  assert.equal(hitAfterExhaust.fromCache, true);

  persisted = await readState(fixturePath);
  assert.equal(persisted.counts['["source-alpha","2026-12-30"]'], 5);
  assert.equal(persisted.counts['["source-beta","2026-12-30"]'], 1);

  // Phase 4: Next UTC day starts a fresh allowance while keeping prior counts.
  now = DAY_TWO;
  const nextDay = openCache();

  // Still-fresh day-one entry is served from cache without spending day-two quota.
  const freshCrossDay = await runSearch(
    nextDay,
    "source-alpha",
    alphaQ1,
    2,
    "unexpected",
  );
  assert.equal(freshCrossDay.ok, true);
  assert.equal(freshCrossDay.fromCache, true);
  assert.equal(freshCrossDay.fetchedAt, DAY_ONE);

  const dayTwoR1 = await runSearch(
    nextDay,
    "source-alpha",
    alphaQ6,
    2,
    "alpha-d2-1",
  );
  const dayTwoR2 = await runSearch(
    nextDay,
    "source-alpha",
    alphaQ7,
    2,
    "alpha-d2-2",
  );
  assert.equal(dayTwoR1.ok, true);
  assert.equal(dayTwoR1.fromCache, undefined);
  assert.equal(dayTwoR2.ok, true);
  assert.equal(dayTwoR2.fromCache, undefined);

  const dayTwoDenied = await runSearch(
    nextDay,
    "source-alpha",
    alphaQ8,
    2,
    "unexpected",
  );
  assert.equal(dayTwoDenied.ok, false);
  assert.equal(dayTwoDenied.kind, "limit-reached");
  assert.equal(dayTwoDenied.retryAt, DAY_THREE);

  const betaDayTwo = await runSearch(
    nextDay,
    "source-beta",
    betaQ2,
    2,
    "beta-d2-1",
  );
  assert.equal(betaDayTwo.ok, true);
  assert.equal(betaDayTwo.fromCache, undefined);

  assert.deepEqual(invoked, [
    queryId("source-alpha", alphaQ1),
    queryId("source-alpha", alphaQ2),
    queryId("source-alpha", alphaQ3),
    queryId("source-beta", betaQ1),
    queryId("source-alpha", alphaQ4),
    queryId("source-alpha", alphaQ5),
    queryId("source-alpha", alphaQ6),
    queryId("source-alpha", alphaQ7),
    queryId("source-beta", betaQ2),
  ]);
  assert.deepEqual(blocked, [
    queryId("source-alpha", alphaQ4),
    queryId("source-alpha", alphaQ5),
    queryId("source-alpha", alphaQ6),
    queryId("source-alpha", alphaQ6),
    queryId("source-alpha", alphaQ7),
    queryId("source-alpha", alphaQ8),
    queryId("source-alpha", alphaQ8),
  ]);

  persisted = await readState(fixturePath);
  assert.deepEqual(persisted.counts, {
    '["source-alpha","2026-12-30"]': 5,
    '["source-beta","2026-12-30"]': 1,
    '["source-alpha","2026-12-31"]': 2,
    '["source-beta","2026-12-31"]': 1,
  });
});

test("reopening with a lower limit equal to spent count denies new owner and page misses", async (t) => {
  const fixturePath = await withFixturePath(t, "exact-boundary.json");
  const now = DAY_ONE;
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(fixturePath), now: () => now });
  const invoked = [];

  const first = openCache();
  const basePolicy = {
    saveToDisk: true,
    keepMs: 60 * 60 * 1000,
    dailyLimit: 4,
  };
  const spentQueries = [
    { text: "item", owner: "org-a", page: 1 },
    { text: "item", owner: "org-a", page: 2 },
  ];

  for (const input of spentQueries) {
    const res = await first.search(
      "source-gamma",
      input,
      basePolicy,
      async () => {
        invoked.push(queryId("source-gamma", input));
        return { ok: true, results: [input] };
      },
    );
    assert.equal(res.ok, true);
  }

  // Reopen with limit equal to the 2 requests already spent.
  const reopened = openCache();
  const exactPolicy = {
    saveToDisk: true,
    keepMs: 60 * 60 * 1000,
    dailyLimit: 2,
  };

  const cached = await reopened.search(
    "source-gamma",
    spentQueries[0],
    exactPolicy,
    async () => {
      invoked.push("unexpected-hit");
      return { ok: true, results: [] };
    },
  );
  assert.equal(cached.ok, true);
  assert.equal(cached.fromCache, true);

  const deniedQueries = [
    { text: "item", owner: "org-b", page: 1 },
    { text: "item", owner: "org-a", page: 3 },
    { text: "item", owner: "org-b", page: 2 },
  ];
  for (const input of deniedQueries) {
    const res = await reopened.search(
      "source-gamma",
      input,
      exactPolicy,
      async () => {
        invoked.push(queryId("source-gamma", input));
        return { ok: true, results: [input] };
      },
    );
    assert.equal(res.ok, false);
    assert.equal(res.kind, "limit-reached");
    assert.equal(res.retryAt, DAY_TWO);
  }

  assert.deepEqual(invoked, [
    queryId("source-gamma", spentQueries[0]),
    queryId("source-gamma", spentQueries[1]),
  ]);

  const persisted = await readState(fixturePath);
  assert.equal(persisted.counts['["source-gamma","2026-12-30"]'], 2);
});
