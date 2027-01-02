import test from "node:test";
import assert from "node:assert/strict";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeTimers() {
  let nextId = 1;
  let now = 0;
  const active = new Map();

  const startTimer = (callback, ms) => {
    const id = nextId++;
    active.set(id, { callback, dueAt: now + ms });
    return () => {
      active.delete(id);
    };
  };

  const advanceBy = (ms) => {
    now += ms;
    const due = [...active.entries()]
      .filter(([, entry]) => entry.dueAt <= now)
      .sort((a, b) => a[1].dueAt - b[1].dueAt);
    for (const [id, entry] of due) {
      if (!active.delete(id)) continue;
      entry.callback();
    }
  };

  return {
    startTimer,
    advanceBy,
    activeCount: () => active.size,
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("protects completed nested listing data when a progress consumer mutates rows while other sources are outstanding", async () => {
  const timers = createFakeTimers();
  const first = deferred();
  const second = deferred();
  const third = deferred();
  let thirdSignal;
  const notifications = [];

  const resultPromise = searchAllSources(
    [
      { source: "first", search: () => first.promise },
      { source: "second", search: () => second.promise },
      {
        source: "third",
        search(_input, signal) {
          thirdSignal = signal;
          return third.promise;
        },
      },
    ],
    { text: "synthetic-query" },
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
      onSource(outcome) {
        notifications.push(outcome.source);
        if (outcome.status === "found" && outcome.source === "first") {
          const row = outcome.results[0];
          row.scores[0].value = 9999;
          row.scores[1].value = "tampered";
          row.scores.push({ label: "injected", value: 1 });
          row.tags.reverse();
          row.tags.push("injected-tag");
          row.categories.push("injected-category");
          row.official.basis = "tampered-basis";
          outcome.results.push({
            source: "first",
            name: "injected-row",
            listingUrl: "https://example.invalid/injected",
            scores: [],
          });
        }
      },
    },
  );

  // Resolve second after first is mutated inside onSource, wait for both, then time out third.
  first.resolve({
    ok: true,
    more: true,
    results: [
      {
        source: "first",
        name: "alpha-skill",
        listingUrl: "https://example.invalid/alpha",
        scores: [
          { label: "stars", value: 42, max: 100 },
          { label: "rank", value: "top" },
        ],
        tags: ["search", "offline", "local"],
        categories: ["developer-tools", "testing-and-quality"],
        official: { basis: "publisher-verified" },
      },
    ],
  });
  await flush();
  assert.deepEqual(notifications, ["first"]);
  assert.equal(timers.activeCount(), 1);

  second.resolve({
    ok: true,
    more: false,
    results: [
      {
        source: "second",
        name: "beta-skill",
        listingUrl: "https://example.invalid/beta",
        scores: [{ label: "installs", value: 7 }],
        tags: ["notes", "docs"],
        categories: ["documentation"],
      },
    ],
  });
  await flush();
  assert.deepEqual(notifications, ["first", "second"]);
  assert.equal(timers.activeCount(), 1);

  timers.advanceBy(100);
  const result = await resultPromise;

  assert.equal(thirdSignal.aborted, true);
  assert.equal(timers.activeCount(), 0);
  assert.equal(notifications.length, 3);
  assert.deepEqual(notifications, ["first", "second", "third"]);

  assert.deepEqual(result, {
    found: [
      {
        source: "first",
        more: true,
        results: [
          {
            source: "first",
            name: "alpha-skill",
            listingUrl: "https://example.invalid/alpha",
            scores: [
              { label: "stars", value: 42, max: 100 },
              { label: "rank", value: "top" },
            ],
            tags: ["search", "offline", "local"],
            categories: ["developer-tools", "testing-and-quality"],
            official: { basis: "publisher-verified" },
          },
        ],
      },
      {
        source: "second",
        more: false,
        results: [
          {
            source: "second",
            name: "beta-skill",
            listingUrl: "https://example.invalid/beta",
            scores: [{ label: "installs", value: 7 }],
            tags: ["notes", "docs"],
            categories: ["documentation"],
          },
        ],
      },
    ],
    skipped: [
      {
        source: "third",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
});

test("preserves input order when a later source completes before an earlier mutated source", async () => {
  const timers = createFakeTimers();
  const first = deferred();
  const second = deferred();
  const third = deferred();
  const notifications = [];

  const resultPromise = searchAllSources(
    [
      { source: "first", search: () => first.promise },
      { source: "second", search: () => second.promise },
      { source: "third", search: () => third.promise },
    ],
    "q",
    {
      timeLimitMs: 50,
      startTimer: timers.startTimer,
      onSource(outcome) {
        notifications.push(outcome.source);
        if (outcome.status === "found") {
          outcome.results[0].scores[0].value = -1;
          outcome.results[0].tags.reverse();
        }
      },
    },
  );

  second.resolve({
    ok: true,
    results: [
      {
        name: "second-row",
        scores: [{ label: "rank", value: 2 }],
        tags: ["b1", "b2"],
        categories: ["cat-b"],
      },
    ],
  });
  await flush();

  first.resolve({
    ok: true,
    results: [
      {
        name: "first-row",
        scores: [{ label: "rank", value: 1 }],
        tags: ["a1", "a2"],
        categories: ["cat-a"],
      },
    ],
  });
  await flush();

  timers.advanceBy(50);
  const result = await resultPromise;

  assert.deepEqual(notifications, ["second", "first", "third"]);
  assert.deepEqual(
    result.found.map((entry) => entry.source),
    ["first", "second"],
  );
  assert.deepEqual(result.found[0].results[0].scores, [
    { label: "rank", value: 1 },
  ]);
  assert.deepEqual(result.found[0].results[0].tags, ["a1", "a2"]);
  assert.deepEqual(result.found[1].results[0].scores, [
    { label: "rank", value: 2 },
  ]);
  assert.deepEqual(result.found[1].results[0].tags, ["b1", "b2"]);
  assert.deepEqual(result.skipped, [
    {
      source: "third",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
});

test("snapshots nested listing data for non-JSON-convertible generic result types without failing", async () => {
  const timers = createFakeTimers();
  const helper = () => "helper-value";
  const marker = Symbol("marker");
  const createdAt = new Date("2026-12-01T00:00:00.000Z");
  const metaMap = new Map([["key", { score: 10 }]]);
  const tagSet = new Set(["one", "two"]);
  const row = {
    name: "non-json-row",
    count: 123n,
    helper,
    marker,
    missing: undefined,
    createdAt,
    metaMap,
    tagSet,
    scores: [{ label: "stars", value: 5 }],
    tags: ["first", "second"],
    categories: ["tools"],
  };
  row.self = row;

  const observed = [];
  const resultPromise = searchAllSources(
    [
      {
        source: "rich",
        search: async () => ({ ok: true, results: [row] }),
      },
    ],
    "q",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
      onSource(outcome) {
        if (outcome.status === "found") {
          const seenRow = outcome.results[0];
          observed.push(seenRow);
          assert.equal(seenRow.self, seenRow);
          seenRow.scores[0].value = 999;
          seenRow.tags.reverse();
          seenRow.categories.push("mutated");
          seenRow.createdAt.setUTCFullYear(2000);
          seenRow.metaMap.get("key").score = 999;
          seenRow.tagSet.add("mutated");
        }
      },
    },
  );

  const result = await resultPromise;
  assert.equal(timers.activeCount(), 0);
  assert.equal(observed.length, 1);

  const finalRow = result.found[0].results[0];
  assert.notEqual(finalRow, observed[0]);
  assert.equal(finalRow.self, finalRow);
  assert.equal(finalRow.count, 123n);
  assert.equal(finalRow.helper, helper);
  assert.equal(finalRow.marker, marker);
  assert.equal(finalRow.missing, undefined);
  assert.equal(Object.hasOwn(finalRow, "missing"), true);
  assert.equal(finalRow.createdAt.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(finalRow.metaMap.get("key").score, 10);
  assert.deepEqual([...finalRow.tagSet], ["one", "two"]);
  assert.deepEqual(finalRow.scores, [{ label: "stars", value: 5 }]);
  assert.deepEqual(finalRow.tags, ["first", "second"]);
  assert.deepEqual(finalRow.categories, ["tools"]);
});

test("preserves null-prototype nested objects independently for observers", async () => {
  const nullProto = Object.create(null);
  nullProto.label = "custom";
  nullProto.value = 3;

  const result = await searchAllSources(
    [
      {
        source: "null-proto",
        search: async () => ({
          ok: true,
          results: [{ scores: [nullProto], tags: ["a", "b"] }],
        }),
      },
    ],
    "q",
    {
      timeLimitMs: 100,
      onSource(outcome) {
        if (outcome.status === "found") {
          assert.equal(
            Object.getPrototypeOf(outcome.results[0].scores[0]),
            null,
          );
          outcome.results[0].scores[0].value = 99;
          outcome.results[0].tags.reverse();
        }
      },
    },
  );

  assert.equal(
    Object.getPrototypeOf(result.found[0].results[0].scores[0]),
    null,
  );
  assert.equal(result.found[0].results[0].scores[0].value, 3);
  assert.deepEqual(result.found[0].results[0].tags, ["a", "b"]);
});

test("preserves row object identity and existing behavior when onSource is omitted", async () => {
  const timers = createFakeTimers();
  const row = {
    source: "first",
    name: "alpha",
    listingUrl: "https://example.invalid/alpha",
    scores: [{ label: "stars", value: 42 }],
    tags: ["a", "b"],
    categories: ["cat"],
  };
  const first = deferred();
  const second = deferred();

  const resultPromise = searchAllSources(
    [
      { source: "first", search: () => first.promise },
      { source: "second", search: () => second.promise },
    ],
    "q",
    {
      timeLimitMs: 50,
      startTimer: timers.startTimer,
    },
  );

  first.resolve({ ok: true, results: [row], more: false });
  await flush();
  timers.advanceBy(50);

  const result = await resultPromise;
  assert.equal(timers.activeCount(), 0);
  assert.equal(result.found[0].results[0], row);
  assert.deepEqual(result.skipped, [
    {
      source: "second",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
});
