import test from "node:test";
import assert from "node:assert/strict";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

function syntheticScenario() {
  const entries = [
    {
      source: "alpha",
      page: 1,
      answer: {
        ok: true,
        results: [{ id: "shared" }, { id: "dup" }, { id: "dup" }],
        fetchedAt: 1_000,
        fromCache: false,
      },
    },
    {
      source: "alpha",
      page: 2,
      answer: {
        ok: true,
        results: [{ id: "shared" }, { id: "older-only" }],
        fetchedAt: 500,
        fromCache: true,
      },
    },
    {
      source: "alpha",
      page: 3,
      answer: {
        ok: true,
        results: [],
        fetchedAt: 800,
        fromCache: false,
      },
    },
    {
      source: "alpha",
      page: 4,
      answer: {
        ok: false,
        kind: "limit-reached",
        message: "daily limit reached",
        retryAt: 2_000,
      },
    },
    {
      source: "beta",
      page: 1,
      answer: {
        ok: true,
        results: [{ id: "shared" }, { id: "beta-only" }],
        fetchedAt: 900,
        fromCache: false,
      },
    },
  ];
  const identities = [
    { source: "alpha", page: 1, identities: ["shared", "dup", "dup"] },
    { source: "alpha", page: 2, identities: ["shared", "older-only"] },
    { source: "alpha", page: 3, identities: [] },
    { source: "alpha", page: 4, identities: [] },
    { source: "beta", page: 1, identities: ["shared", "beta-only"] },
  ];
  return { entries, identities, now: 1_100 };
}

test("summarizes fresh, cached older, empty, skipped, and separate-source pages consistently", () => {
  const { entries, identities, now } = syntheticScenario();
  const ages = summarizeCacheResultAges(entries, now);
  const report = summarizeMixedAgePageOverlaps(ages, identities);

  assert.deepEqual(report.pages, [
    {
      source: "alpha",
      page: 1,
      outcome: "success",
      fetchedAt: 1_000,
      fromCache: false,
      identityCount: 3,
    },
    {
      source: "alpha",
      page: 2,
      outcome: "success",
      fetchedAt: 500,
      fromCache: true,
      identityCount: 2,
    },
    {
      source: "alpha",
      page: 3,
      outcome: "success",
      fetchedAt: 800,
      fromCache: false,
      identityCount: 0,
    },
    {
      source: "alpha",
      page: 4,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: 2_000,
    },
    {
      source: "beta",
      page: 1,
      outcome: "success",
      fetchedAt: 900,
      fromCache: false,
      identityCount: 2,
    },
  ]);

  assert.deepEqual(report.overlaps, [
    {
      source: "alpha",
      identity: "dup",
      kind: "within-response",
      withinResponse: true,
      sameAge: true,
      occurrences: [
        {
          source: "alpha",
          page: 1,
          fetchedAt: 1_000,
          fromCache: false,
          count: 2,
        },
      ],
    },
    {
      source: "alpha",
      identity: "shared",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: "alpha",
          page: 1,
          fetchedAt: 1_000,
          fromCache: false,
          count: 1,
        },
        {
          source: "alpha",
          page: 2,
          fetchedAt: 500,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);
});

test("reordered age entries and identity inputs produce identical reports", () => {
  const { entries, identities, now } = syntheticScenario();
  const baseline = summarizeMixedAgePageOverlaps(
    summarizeCacheResultAges(entries, now),
    identities,
  );
  const reordered = summarizeMixedAgePageOverlaps(
    summarizeCacheResultAges([...entries].reverse(), now),
    [identities[4], identities[2], identities[0], identities[3], identities[1]],
  );
  assert.deepEqual(reordered, baseline);
});

test("rejects sparse identity arrays including holes at every position", () => {
  const ages = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: {
          ok: true,
          results: [{ id: "a" }, { id: "b" }],
          fetchedAt: 100,
        },
      },
      {
        source: "alpha",
        page: 2,
        answer: {
          ok: true,
          results: [{ id: "a" }, { id: "b" }],
          fetchedAt: 50,
          fromCache: true,
        },
      },
    ],
    200,
  );

  const allHoles = new Array(2);
  const middleHole = [];
  middleHole[0] = "a";
  middleHole[2] = "b";
  const leadingHole = [];
  leadingHole[1] = "a";
  const trailingHole = ["a"];
  trailingHole.length = 2;

  for (const sparse of [allHoles, middleHole, leadingHole, trailingHole]) {
    assert.throws(
      () =>
        summarizeMixedAgePageOverlaps(ages, [
          { source: "alpha", page: 1, identities: sparse },
          { source: "alpha", page: 2, identities: sparse },
        ]),
      RangeError,
    );
  }
});

test("rejects non-string and empty identity values", () => {
  const ages = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: { ok: true, results: [{ id: "a" }], fetchedAt: 100 },
      },
    ],
    200,
  );
  for (const bad of [[""], [undefined], [null], [42], [{}]]) {
    assert.throws(
      () =>
        summarizeMixedAgePageOverlaps(ages, [
          { source: "alpha", page: 1, identities: bad },
        ]),
      RangeError,
    );
  }
});

test("rejects identities reported on a successfully empty page or skipped page", () => {
  const ages = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: { ok: true, results: [], fetchedAt: 100 },
      },
      {
        source: "alpha",
        page: 2,
        answer: {
          ok: false,
          kind: "limit-reached",
          message: "quota exhausted",
          retryAt: 500,
        },
      },
    ],
    200,
  );

  assert.throws(
    () =>
      summarizeMixedAgePageOverlaps(ages, [
        { source: "alpha", page: 1, identities: ["ghost"] },
        { source: "alpha", page: 2, identities: [] },
      ]),
    RangeError,
  );

  assert.throws(
    () =>
      summarizeMixedAgePageOverlaps(ages, [
        { source: "alpha", page: 1, identities: [] },
        { source: "alpha", page: 2, identities: ["ghost"] },
      ]),
    RangeError,
  );
});

test("rejects duplicate page keys in either age summary or identity inputs", () => {
  const ages = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: { ok: true, results: [{ id: "a" }], fetchedAt: 100 },
      },
      {
        source: "alpha",
        page: 1,
        answer: { ok: true, results: [{ id: "b" }], fetchedAt: 100 },
      },
    ],
    200,
  );
  assert.throws(
    () =>
      summarizeMixedAgePageOverlaps(ages, [
        { source: "alpha", page: 1, identities: ["a"] },
      ]),
    RangeError,
  );

  const uniqueAges = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: { ok: true, results: [{ id: "a" }], fetchedAt: 100 },
      },
    ],
    200,
  );
  assert.throws(
    () =>
      summarizeMixedAgePageOverlaps(uniqueAges, [
        { source: "alpha", page: 1, identities: ["a"] },
        { source: "alpha", page: 1, identities: ["a"] },
      ]),
    RangeError,
  );
});

test("copies each identity array element once so later mutations cannot skew counts", () => {
  const ages = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: { ok: true, results: [{ id: "a" }], fetchedAt: 100 },
      },
    ],
    200,
  );
  const reads = [0];
  const identities = [];
  Object.defineProperty(identities, 0, {
    enumerable: true,
    get() {
      reads[0] += 1;
      return reads[0] === 1 ? "a" : "mutated";
    },
  });

  const report = summarizeMixedAgePageOverlaps(ages, [
    { source: "alpha", page: 1, identities },
  ]);
  assert.equal(reads[0], 1);
  assert.equal(report.pages[0].identityCount, 1);
  assert.deepEqual(report.overlaps, []);
});

test("preserves unknown fetch times, within-response duplicates, and per-page retry dates", () => {
  const ages = summarizeCacheResultAges(
    [
      {
        source: "alpha",
        page: 1,
        answer: {
          ok: true,
          results: [{ id: "repeat" }, { id: "repeat" }, { id: "shared" }],
          fetchedAt: 100,
        },
      },
      {
        source: "alpha",
        page: 2,
        answer: {
          ok: true,
          results: [{ id: "shared" }],
          fromCache: true,
        },
      },
      {
        source: "alpha",
        page: 3,
        answer: {
          ok: false,
          kind: "limit-reached",
          message: "limited",
          retryAt: 999,
        },
      },
    ],
    200,
  );

  const report = summarizeMixedAgePageOverlaps(ages, [
    { source: "alpha", page: 1, identities: ["repeat", "repeat", "shared"] },
    { source: "alpha", page: 2, identities: ["shared"] },
    { source: "alpha", page: 3, identities: [] },
  ]);

  assert.equal(report.pages[2].retryAt, 999);
  assert.equal(report.pages[2].identityCount, 0);
  assert.deepEqual(
    report.overlaps.map(({ identity, kind, withinResponse, sameAge }) => ({
      identity,
      kind,
      withinResponse,
      sameAge,
    })),
    [
      {
        identity: "repeat",
        kind: "within-response",
        withinResponse: true,
        sameAge: true,
      },
      {
        identity: "shared",
        kind: "unknown-age-pages",
        withinResponse: false,
        sameAge: null,
      },
    ],
  );
});
