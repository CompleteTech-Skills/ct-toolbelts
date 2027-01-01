import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const MIDNIGHT = Date.UTC(2027, 0, 1);
const DAY_BEFORE = "2026-12-31";
const DAY_AFTER = "2027-01-01";
const EVENTS = [-4, 0, 4];
const ORDERINGS = [
  ["expiry", "retry", "reset"],
  ["expiry", "reset", "retry"],
  ["retry", "expiry", "reset"],
  ["retry", "reset", "expiry"],
  ["reset", "expiry", "retry"],
  ["reset", "retry", "expiry"],
  ["simultaneous", "simultaneous", "simultaneous"],
];

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-quota-retry-three-clocks-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function eventOffsets(order) {
  if (order[0] === "simultaneous") return { expiry: 0, retry: 0, reset: 0 };
  return Object.fromEntries(
    order.map((event, index) => [event, EVENTS[index]]),
  );
}

for (const order of ORDERINGS) {
  const label =
    order[0] === "simultaneous" ? "all three coincide" : order.join(" < ");
  test(`cache expiry, source retry, and daily reset: ${label}`, async (t) => {
    const cachePath = join(await sandbox(t), "cache.json");
    const offsets = eventOffsets(order);
    const expiryAt = MIDNIGHT + offsets.expiry - offsets.reset;
    const retryAt = MIDNIGHT + offsets.retry - offsets.reset;
    if (order[0] === "simultaneous") {
      assert.equal(expiryAt, retryAt);
      assert.equal(retryAt, MIDNIGHT);
    } else {
      const boundaries = { expiry: expiryAt, retry: retryAt, reset: MIDNIGHT };
      assert.ok(
        boundaries[order[0]] < boundaries[order[1]] &&
          boundaries[order[1]] < boundaries[order[2]],
        `expected strict boundary order: ${order.join(" < ")}`,
      );
    }
    const fetchedAt = MIDNIGHT - 20;
    const startAt = MIDNIGHT - 10;
    const keepMs = expiryAt - fetchedAt;
    const policy = { saveToDisk: true, keepMs, dailyLimit: 2 };
    let now = fetchedAt;
    let callbackCount = 0;
    const callbackTimeline = [];
    const open = () =>
      createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
    const cacheInput = { text: "cached useful result" };

    const initial = open();
    const seeded = await initial.search(
      "fixture-source",
      cacheInput,
      policy,
      async () => {
        callbackCount++;
        callbackTimeline.push(now);
        return { ok: true, results: ["still useful"] };
      },
    );
    assert.deepEqual(seeded, {
      ok: true,
      results: ["still useful"],
      fetchedAt,
    });

    now = startAt;
    const failedRetry = {
      ok: false,
      kind: "rate-limited",
      message: "synthetic retry boundary",
      retryAt,
    };
    const failed = await open().search(
      "fixture-source",
      { text: "distinct retry trigger" },
      policy,
      async () => {
        callbackCount++;
        callbackTimeline.push(now);
        return failedRetry;
      },
    );
    assert.deepEqual(failed, failedRetry);
    assert.equal(callbackCount, 2);

    // A failed distinct request must leave the still-fresh cached answer intact.
    const preserved = await open().search(
      "fixture-source",
      cacheInput,
      policy,
      async () => {
        callbackCount++;
        callbackTimeline.push(now);
        return { ok: true, results: ["unexpected replacement"] };
      },
    );
    assert.deepEqual(preserved, {
      ok: true,
      results: ["still useful"],
      fetchedAt,
      fromCache: true,
    });
    assert.equal(callbackCount, 2);

    const stateAfterFailure = JSON.parse(await readFile(cachePath, "utf8"));
    assert.deepEqual(stateAfterFailure.blocks, { "fixture-source": retryAt });
    assert.equal(Object.values(stateAfterFailure.results).length, 1);
    assert.equal(
      Object.values(stateAfterFailure.results)[0].fetchedAt,
      fetchedAt,
    );

    let modeledCallbacks = 2;
    let postResetReservations = 0;
    let modeledFetchedAt = fetchedAt;
    const modeledTimeline = [fetchedAt, startAt];
    const probes = [
      ...new Set(
        [expiryAt, retryAt, MIDNIGHT]
          .flatMap((boundary) => [boundary - 1, boundary, boundary + 1])
          .sort((a, b) => a - b),
      ),
    ];

    for (const probeAt of probes) {
      now = probeAt;
      const reopened = open();
      const cacheAnswer = await reopened.search(
        "fixture-source",
        cacheInput,
        policy,
        async () => {
          callbackCount++;
          callbackTimeline.push(now);
          return { ok: true, results: ["unexpected cache refresh"] };
        },
      );
      const cacheIsFresh = probeAt < modeledFetchedAt + keepMs;
      if (cacheIsFresh) {
        assert.deepEqual(cacheAnswer, {
          ok: true,
          results:
            modeledFetchedAt === fetchedAt
              ? ["still useful"]
              : ["unexpected cache refresh"],
          fetchedAt: modeledFetchedAt,
          fromCache: true,
        });
      } else if (probeAt < retryAt) {
        assert.deepEqual(cacheAnswer, {
          ok: false,
          kind: "limit-reached",
          message: "Search source fixture-source asked to wait",
          retryAt,
        });
      } else if (probeAt < MIDNIGHT || postResetReservations >= 2) {
        assert.deepEqual(cacheAnswer, {
          ok: false,
          kind: "limit-reached",
          message: "Daily search limit reached for fixture-source",
          retryAt: probeAt < MIDNIGHT ? MIDNIGHT : MIDNIGHT + 86_400_000,
        });
      } else {
        modeledCallbacks++;
        postResetReservations++;
        modeledFetchedAt = probeAt;
        modeledTimeline.push(probeAt);
        assert.deepEqual(cacheAnswer, {
          ok: true,
          results: ["unexpected cache refresh"],
          fetchedAt: probeAt,
        });
      }
      assert.equal(callbackCount, modeledCallbacks);

      const miss = await reopened.search(
        "fixture-source",
        { text: `independent miss at ${probeAt}` },
        policy,
        async () => {
          callbackCount++;
          callbackTimeline.push(now);
          return { ok: true, results: [`fresh at ${probeAt}`] };
        },
      );

      // Independent oracle: expiry affects only the cached key; source backoff
      // wins while active, then the per-day reservation count decides.
      if (probeAt < retryAt) {
        assert.deepEqual(miss, {
          ok: false,
          kind: "limit-reached",
          message: "Search source fixture-source asked to wait",
          retryAt,
        });
      } else if (probeAt < MIDNIGHT || postResetReservations >= 2) {
        assert.deepEqual(miss, {
          ok: false,
          kind: "limit-reached",
          message: "Daily search limit reached for fixture-source",
          retryAt: probeAt < MIDNIGHT ? MIDNIGHT : MIDNIGHT + 86_400_000,
        });
      } else {
        modeledCallbacks++;
        postResetReservations++;
        modeledTimeline.push(probeAt);
        assert.deepEqual(miss, {
          ok: true,
          results: [`fresh at ${probeAt}`],
          fetchedAt: probeAt,
        });
      }
      assert.equal(callbackCount, modeledCallbacks);
    }

    assert.deepEqual(callbackTimeline, modeledTimeline);
    const finalState = JSON.parse(await readFile(cachePath, "utf8"));
    assert.deepEqual(finalState.counts, {
      [countKey("fixture-source", DAY_BEFORE)]: 2,
      ...(postResetReservations > 0
        ? { [countKey("fixture-source", DAY_AFTER)]: postResetReservations }
        : {}),
    });
    assert.deepEqual(finalState.blocks, {});
  });
}
