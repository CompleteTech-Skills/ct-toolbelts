import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const reset = Date.UTC(2026, 5, 2);
const page1At = reset - 1_300;
const page2At = reset - 1_200;
const page3At = reset - 800;
const emptyAt = reset - 700;
const refill = reset - 200;
const policies = {
  alpha: { saveToDisk: true, keepMs: 1_000, dailyLimit: 5 },
  beta: { saveToDisk: true, keepMs: 1_000, dailyLimit: 1 },
};

function savings(askInvocations, cacheHits, limitResponses = 0) {
  return {
    askInvocations,
    cacheHits,
    limitResponses,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  };
}

function occurrence(page, fetchedAt, fromCache, count = 1) {
  return { source: "alpha", page, fetchedAt, fromCache, count };
}

function lintOverlap(kind, ...occurrences) {
  return {
    source: "alpha",
    identity: "lint",
    kind,
    withinResponse: true,
    sameAge: false,
    occurrences,
  };
}

test("a partial refresh updates skill overlaps and only the skipped page needs a request at midnight", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-page-refill-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "cache.json");
  let now = page1At;
  const open = () =>
    createCacheRepeatSavings(
      createSearchCache({ file: nodeCacheFile(path), now: () => now }),
    );
  let observer = open();
  const calls = [];
  const fixtures = {
    alpha: {
      1: ["format", "review", "lint", "lint"],
      2: ["lint", "scan"],
      3: ["review", "lint"],
      4: [],
    },
    beta: { 1: ["lint", "other"] },
  };

  async function search(source, page) {
    const input = { text: "check a change", limit: 4, page };
    let invoked = false;
    const answer = await observer.search(
      source,
      input,
      policies[source],
      async () => {
        invoked = true;
        calls.push({ source, page, at: now });
        return {
          ok: true,
          results: fixtures[source][page].map((id) => ({ id })),
        };
      },
    );
    return { source, page, answer, invoked };
  }

  async function repeat() {
    return [
      await search("alpha", 1),
      await search("alpha", 2),
      await search("alpha", 3),
      await search("alpha", 4),
      await search("beta", 1),
    ];
  }

  async function checkReports(entries, overlaps, expectedSavings) {
    const stored = JSON.parse(await readFile(path, "utf8"));
    const ages = summarizeCacheResultAges(entries, now);
    const report = summarizeMixedAgePageOverlaps(
      ages,
      entries.map(({ source, page, answer }) => ({
        source,
        page,
        identities: answer.ok ? answer.results.map(({ id }) => id) : [],
      })),
    );
    assert.equal(report.pages.length, entries.length);
    assert.deepEqual(report.overlaps, overlaps);
    assert.deepEqual(observer.snapshot().bySource, expectedSavings);

    // Every fixture call consumes one request, even for a successful empty page.
    const counts = {};
    for (const { source, at } of calls) {
      const key = JSON.stringify([
        source,
        new Date(at).toISOString().slice(0, 10),
      ]);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    assert.deepEqual(stored.counts, counts);

    const saved = new Set();
    for (const [index, entry] of entries.entries()) {
      const { source, page, answer, invoked } = entry;
      const key = { source, page };
      if (source === "alpha" && page === 2 && now >= refill && now < reset) {
        assert.equal(invoked, false);
        assert.deepEqual(answer, {
          ok: false,
          kind: "limit-reached",
          message: "Daily search limit reached for alpha",
          retryAt: reset,
        });
        const skipped = {
          ...key,
          outcome: "skipped",
          fetchedAt: null,
          fromCache: false,
          retryAt: reset,
        };
        assert.deepEqual(ages.pages[index], {
          ...skipped,
          empty: false,
          ageMs: null,
        });
        assert.deepEqual(report.pages[index], { ...skipped, identityCount: 0 });
        continue;
      }

      const { at: fetchedAt } = calls.findLast(
        (call) => call.source === source && call.page === page,
      );
      const fromCache = !invoked;
      const ids = fixtures[source][page];
      const success = { ok: true, results: ids.map((id) => ({ id })) };
      assert.deepEqual(answer, {
        ...success,
        fetchedAt,
        ...(fromCache ? { fromCache } : {}),
      });
      saved.add({
        fetchedAt,
        keepMs: policies[source].keepMs,
        answer: success,
      });
      const pageInfo = { ...key, outcome: "success", fetchedAt, fromCache };
      assert.deepEqual(ages.pages[index], {
        ...pageInfo,
        empty: ids.length === 0,
        ageMs: now - fetchedAt,
      });
      assert.deepEqual(report.pages[index], {
        ...pageInfo,
        identityCount: ids.length,
      });
    }
    assert.deepEqual(new Set(Object.values(stored.results)), saved);
  }

  // Four requests leave just one slot for two pages due before midnight.
  const initialCalls = [
    { source: "alpha", page: 1, at: page1At },
    { source: "alpha", page: 2, at: page2At },
    { source: "alpha", page: 3, at: page3At },
    { source: "alpha", page: 4, at: emptyAt },
  ];
  const seed = [];
  for (const { source, page, at } of initialCalls) {
    now = at;
    seed.push(await search(source, page));
  }
  assert.deepEqual(calls, initialCalls);
  await checkReports(
    seed,
    [
      lintOverlap(
        "different-age-pages",
        occurrence(1, page1At, false, 2),
        occurrence(2, page2At, false),
        occurrence(3, page3At, false),
      ),
      {
        source: "alpha",
        identity: "review",
        kind: "different-age-pages",
        withinResponse: false,
        sameAge: false,
        occurrences: [
          occurrence(1, page1At, false),
          occurrence(3, page3At, false),
        ],
      },
    ],
    { alpha: savings(4, 0) },
  );

  // Page 1 loses "review" and changes order. Its two copies of "lint"
  // still cost one request. Beta can fetch even after alpha's page 2 is denied.
  now = refill;
  fixtures.alpha[1] = ["lint", "lint", "format"];
  fixtures.alpha[2] = ["lint", "audit"];
  const retained = occurrence(3, page3At, true);
  const partial = await repeat();
  const partialCalls = [
    ...initialCalls,
    { source: "alpha", page: 1, at: refill },
    { source: "beta", page: 1, at: refill },
  ];
  assert.deepEqual(calls, partialCalls);
  await checkReports(
    partial,
    [
      lintOverlap(
        "fresh-and-reused-pages",
        occurrence(1, refill, false, 2),
        retained,
      ),
    ],
    { alpha: savings(5, 2, 1), beta: savings(1, 0) },
  );

  // A new observer starts at zero. Both the answers and the spent allowance persist.
  const beforeReopen = await readFile(path, "utf8");
  now = reset - 1;
  observer = open();
  const reused = occurrence(1, refill, true, 2);
  await checkReports(
    await repeat(),
    [lintOverlap("different-age-pages", reused, retained)],
    { alpha: savings(0, 3, 1), beta: savings(0, 1) },
  );
  assert.deepEqual(calls, partialCalls);
  assert.equal(await readFile(path, "utf8"), beforeReopen);

  // The new day restores the allowance without invalidating the other pages.
  now = reset;
  const after = await repeat();
  const finalCalls = [...partialCalls, { source: "alpha", page: 2, at: reset }];
  assert.deepEqual(calls, finalCalls);
  await checkReports(
    after,
    [
      lintOverlap(
        "fresh-and-reused-pages",
        reused,
        occurrence(2, reset, false),
        retained,
      ),
    ],
    { alpha: savings(1, 6, 1), beta: savings(0, 2) },
  );

  now = reset + 1;
  await checkReports(
    await repeat(),
    [
      lintOverlap(
        "different-age-pages",
        reused,
        occurrence(2, reset, true),
        retained,
      ),
    ],
    { alpha: savings(1, 10, 1), beta: savings(0, 3) },
  );
  assert.deepEqual(calls, finalCalls);
});
