import test from "node:test";
import assert from "node:assert/strict";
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
  const policy = { saveToDisk: true, keepMs: 100, dailyLimit: 10 };
  const search = (page, ask) =>
    cache.search("catalog", { text: "local sample", page }, policy, ask);
  const oldFirst = await search(1, async () => {
    requests++;
    return { ok: true, results: [{ id: "shared" }, { id: "only-old" }] };
  });
  now = 1_050;
  const olderSecond = await search(2, async () => {
    requests++;
    return { ok: true, results: [{ id: "shared" }, { id: "page-two" }] };
  });
  now = 1_101;
  const refreshedFirst = await search(1, async () => {
    requests++;
    return { ok: true, results: [{ id: "shared" }, { id: "only-new" }] };
  });
  const reusedSecond = await search(2, async () => {
    requests++;
    return { ok: true, results: [] };
  });
  assert.equal(reusedSecond.fromCache, true);
  const before = {
    requests,
    writes: file.writes(),
    stored: file.snapshot(),
    answers: structuredClone([refreshedFirst, reusedSecond]),
  };
  const summary = summarizeCacheResultAges(
    [
      { source: "catalog", page: 1, answer: refreshedFirst },
      { source: "catalog", page: 2, answer: reusedSecond },
    ],
    now,
  );
  const overlaps = summarizeMixedAgePageOverlaps(summary, [
    { source: "catalog", page: 1, identities: ["shared", "only-new"] },
    { source: "catalog", page: 2, identities: ["shared", "page-two"] },
  ]);
  assert.deepEqual(overlaps.overlaps, [
    {
      source: "catalog",
      identity: "shared",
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
      answers: [refreshedFirst, reusedSecond],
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
