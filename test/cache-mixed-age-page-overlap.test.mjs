import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

function memoryFile() {
  let text;
  let writes = 0;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      writes++;
      text = value;
    },
    snapshot() {
      return text;
    },
    writes() {
      return writes;
    },
  };
}

test("reports an overlap between a refreshed page and a reused older page without effects", async () => {
  let now = 1_000;
  let requests = 0;
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => now });
  const observed = createCacheRepeatSavings(cache);
  const policy = { saveToDisk: true, keepMs: 100, dailyLimit: 3 };
  const search = (page, ask) =>
    observed.search("catalog", { text: "local sample", page }, policy, ask);
  const oldFirst = await search(1, async () => {
    requests++;
    return { ok: true, results: [{ id: "moved" }, { id: "only-old" }] };
  });
  now = 1_050;
  const olderSecond = await search(2, async () => {
    requests++;
    return { ok: true, results: [{ id: "moved" }, { id: "page-two" }] };
  });
  now = 1_101;
  const refreshedFirst = await search(1, async () => {
    requests++;
    return { ok: true, results: [{ id: "new-first" }, { id: "moved" }] };
  });
  const reusedSecond = await search(2, async () => {
    requests++;
    return { ok: true, results: [] };
  });
  assert.equal(reusedSecond.fromCache, true);
  assert.deepEqual(reusedSecond.results, [{ id: "moved" }, { id: "page-two" }]);
  const skippedThird = await search(3, async () => {
    requests++;
    return { ok: true, results: [{ id: "never-fetched" }] };
  });
  assert.equal(skippedThird.kind, "limit-reached");
  assert.equal(skippedThird.retryAt, Date.UTC(1970, 0, 2));
  const repeatedSecond = await search(2, async () => {
    requests++;
    return { ok: true, results: [] };
  });
  assert.equal(repeatedSecond.fromCache, true);
  assert.deepEqual(repeatedSecond.results, reusedSecond.results);
  const independent = await observed.search(
    "other-catalog",
    { text: "local sample", page: 1 },
    policy,
    async () => {
      requests++;
      return { ok: true, results: [{ id: "other-source" }] };
    },
  );
  assert.equal(independent.ok, true);
  assert.equal(requests, 4);
  assert.deepEqual(observed.snapshot().bySource, {
    catalog: {
      askInvocations: 3,
      cacheHits: 2,
      limitResponses: 1,
      sharedAnswers: 0,
      ambiguousOutcomes: 0,
    },
    "other-catalog": {
      askInvocations: 1,
      cacheHits: 0,
      limitResponses: 0,
      sharedAnswers: 0,
      ambiguousOutcomes: 0,
    },
  });
  const before = {
    requests,
    writes: file.writes(),
    stored: file.snapshot(),
    answers: structuredClone([
      refreshedFirst,
      reusedSecond,
      skippedThird,
      repeatedSecond,
      independent,
    ]),
  };
  const summary = summarizeCacheResultAges(
    [
      { source: "catalog", page: 1, answer: refreshedFirst },
      { source: "catalog", page: 2, answer: reusedSecond },
      { source: "catalog", page: 3, answer: skippedThird },
    ],
    now,
  );
  const overlaps = summarizeMixedAgePageOverlaps(summary, [
    { source: "catalog", page: 1, identities: ["new-first", "moved"] },
    { source: "catalog", page: 2, identities: ["moved", "page-two"] },
    { source: "catalog", page: 3, identities: [] },
  ]);
  assert.deepEqual(overlaps.pages, [
    {
      source: "catalog",
      page: 1,
      outcome: "success",
      fetchedAt: 1_101,
      fromCache: false,
      identityCount: 2,
    },
    {
      source: "catalog",
      page: 2,
      outcome: "success",
      fetchedAt: 1_050,
      fromCache: true,
      identityCount: 2,
    },
    {
      source: "catalog",
      page: 3,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: Date.UTC(1970, 0, 2),
    },
  ]);
  assert.deepEqual(overlaps.overlaps, [
    {
      source: "catalog",
      identity: "moved",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: "catalog",
          page: 1,
          fetchedAt: 1_101,
          fromCache: false,
          count: 1,
        },
        {
          source: "catalog",
          page: 2,
          fetchedAt: 1_050,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);
  assert.deepEqual(
    {
      requests,
      writes: file.writes(),
      stored: file.snapshot(),
      answers: [
        refreshedFirst,
        reusedSecond,
        skippedThird,
        repeatedSecond,
        independent,
      ],
    },
    before,
  );
});

test("distinguishes repeats within a response and across same-age pages", () => {
  const summary = summarizeCacheResultAges(
    [
      {
        source: "s",
        page: 1,
        answer: {
          ok: true,
          results: [{ id: "twice" }, { id: "twice" }, { id: "shared" }],
          fetchedAt: 50,
        },
      },
      {
        source: "s",
        page: 2,
        answer: {
          ok: true,
          results: [{ id: "shared" }],
          fetchedAt: 50,
          fromCache: true,
        },
      },
    ],
    100,
  );
  const report = summarizeMixedAgePageOverlaps(summary, [
    { source: "s", page: 1, identities: ["twice", "twice", "shared"] },
    { source: "s", page: 2, identities: ["shared"] },
  ]);
  assert.deepEqual(
    report.overlaps.map(({ identity, kind, occurrences, sameAge }) => ({
      identity,
      kind,
      counts: occurrences.map((entry) => entry.count),
      sameAge,
    })),
    [
      {
        identity: "shared",
        kind: "fresh-and-reused-pages",
        counts: [1, 1],
        sameAge: true,
      },
      {
        identity: "twice",
        kind: "within-response",
        counts: [2],
        sameAge: true,
      },
    ],
  );
});

test("keeps quota skips and unknown fetch times explicit", () => {
  const summary = summarizeCacheResultAges(
    [
      {
        source: "s",
        page: 1,
        answer: { ok: true, results: [{ id: "same" }], fetchedAt: 20 },
      },
      {
        source: "s",
        page: 2,
        answer: {
          ok: false,
          kind: "limit-reached",
          message: "limited",
          retryAt: 200,
        },
      },
      {
        source: "s",
        page: 3,
        answer: { ok: true, results: [{ id: "same" }], fromCache: true },
      },
    ],
    100,
  );
  const report = summarizeMixedAgePageOverlaps(summary, [
    { source: "s", page: 1, identities: ["same"] },
    { source: "s", page: 2, identities: [] },
    { source: "s", page: 3, identities: ["same"] },
  ]);
  assert.deepEqual(report.pages, [
    {
      source: "s",
      page: 1,
      outcome: "success",
      fetchedAt: 20,
      fromCache: false,
      identityCount: 1,
    },
    {
      source: "s",
      page: 2,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: 200,
    },
    {
      source: "s",
      page: 3,
      outcome: "success",
      fetchedAt: null,
      fromCache: true,
      identityCount: 1,
    },
  ]);
  assert.equal(report.overlaps[0].kind, "unknown-age-pages");
  assert.deepEqual(
    report.overlaps[0].occurrences.map((entry) => entry.fetchedAt),
    [20, null],
  );
});

test("identical identities from different sources are independent", () => {
  const summary = summarizeCacheResultAges(
    [
      {
        source: "a",
        page: 1,
        answer: { ok: true, results: [{ id: "same" }], fetchedAt: 10 },
      },
      {
        source: "b",
        page: 1,
        answer: { ok: true, results: [{ id: "same" }], fetchedAt: 10 },
      },
    ],
    10,
  );
  const report = summarizeMixedAgePageOverlaps(summary, [
    { source: "a", page: 1, identities: ["same"] },
    { source: "b", page: 1, identities: ["same"] },
  ]);
  assert.deepEqual(report.overlaps, []);
});
