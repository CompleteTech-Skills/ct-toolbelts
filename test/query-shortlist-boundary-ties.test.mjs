import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryShortlistBoundaryTies } from "../packages/core/src/query-shortlist-boundary-ties.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(
  id,
  name,
  {
    kind = "skill",
    category = "documents-and-files",
    description = "",
    tasks = [],
    useCases = [],
    sourceTags = [],
  } = {},
) {
  return {
    id,
    name,
    description,
    kind: marked(kind),
    category: marked(category),
    tasks: tasks.length > 0 ? marked(tasks) : undefined,
    useCases: useCases.length > 0 ? marked(useCases) : undefined,
    sourceTags: sourceTags.length > 0 ? sourceTags : undefined,
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function deterministicShuffle(items, seed) {
  const copy = [...items];
  let state = seed >>> 0;
  for (let i = copy.length - 1; i > 0; i -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

test("reports a tie spanning three pages and keeps searchIndex output intact", () => {
  const entries = [
    entry("belt:a", "Alpha", { description: "archive" }),
    entry("belt:b", "Bravo", { description: "archive" }),
    entry("belt:c", "Charlie", { description: "archive" }),
    entry("belt:d", "Delta", { description: "archive" }),
    entry("belt:e", "Echo", { description: "archive" }),
    entry("belt:f", "Foxtrot", { description: "archive" }),
    entry("belt:g", "Golf", { description: "archive" }),
  ];

  // Page 1 (2 items on page, 5 following)
  const q1 = { text: "archive", limit: 2, offset: 0 };
  const expected1 = searchIndex(entries, q1);
  const res1 = queryShortlistBoundaryTies(entries, q1);
  assert.deepEqual(res1.result, expected1);
  assert.deepEqual(res1.boundaryTie, {
    mode: "text",
    decidedBy: "id",
    onPageCount: 2,
    followingCount: 5,
    nextOffset: 2,
    distinctWords: 1,
    weightSum: 1,
    lastPageId: "belt:b",
    nextPageFirstId: "belt:c",
  });

  // Page 2 (2 items on page, 3 following)
  const q2 = { text: "archive", limit: 2, offset: res1.boundaryTie.nextOffset };
  const expected2 = searchIndex(entries, q2);
  const res2 = queryShortlistBoundaryTies(entries, q2);
  assert.deepEqual(res2.result, expected2);
  assert.deepEqual(res2.boundaryTie, {
    mode: "text",
    decidedBy: "id",
    onPageCount: 2,
    followingCount: 3,
    nextOffset: 4,
    distinctWords: 1,
    weightSum: 1,
    lastPageId: "belt:d",
    nextPageFirstId: "belt:e",
  });

  // Page 3 (2 items on page, 1 following)
  const q3 = { text: "archive", limit: 2, offset: res2.boundaryTie.nextOffset };
  const expected3 = searchIndex(entries, q3);
  const res3 = queryShortlistBoundaryTies(entries, q3);
  assert.deepEqual(res3.result, expected3);
  assert.deepEqual(res3.boundaryTie, {
    mode: "text",
    decidedBy: "id",
    onPageCount: 2,
    followingCount: 1,
    nextOffset: 6,
    distinctWords: 1,
    weightSum: 1,
    lastPageId: "belt:f",
    nextPageFirstId: "belt:g",
  });

  // Page 4 (exact end of results, no boundary tie)
  const q4 = { text: "archive", limit: 2, offset: res3.boundaryTie.nextOffset };
  const expected4 = searchIndex(entries, q4);
  const res4 = queryShortlistBoundaryTies(entries, q4);
  assert.deepEqual(res4.result, expected4);
  assert.equal(res4.boundaryTie, null);
});

test("counts only tied entries on the current page when higher-ranked items precede them", () => {
  const entries = [
    entry("belt:top", "Archive Top", { description: "archive" }),
    entry("belt:tie-1", "One", { description: "archive" }),
    entry("belt:tie-2", "Two", { description: "archive" }),
    entry("belt:tie-3", "Three", { description: "archive" }),
    entry("belt:tie-4", "Four", { description: "archive" }),
  ];

  const query = { text: "archive", limit: 3, offset: 0 };
  const expected = searchIndex(entries, query);
  const res = queryShortlistBoundaryTies(entries, query);

  assert.deepEqual(res.result, expected);
  assert.equal(res.boundaryTie?.onPageCount, 2);
  assert.equal(res.boundaryTie?.followingCount, 2);
  assert.equal(res.boundaryTie?.nextOffset, 3);
  assert.equal(res.boundaryTie?.lastPageId, "belt:tie-2");
  assert.equal(res.boundaryTie?.nextPageFirstId, "belt:tie-3");
});

test("does not report a tie for identical word coverage with different field weights", () => {
  const entries = [
    entry("belt:a", "Archive Helper", { description: "notes" }),
    entry("belt:b", "Notes Helper", { description: "archive" }),
    entry("belt:c", "Other Helper", { description: "archive" }),
  ];

  const query = { text: "archive", limit: 1 };
  const expected = searchIndex(entries, query);
  const res = queryShortlistBoundaryTies(entries, query);

  assert.deepEqual(res.result, expected);
  assert.equal(res.result.nextOffset, 1);
  assert.equal(res.boundaryTie, null);
});

test("excludes filtered-out peers from tie counts and preserves hidden filter info", () => {
  const entries = [
    entry("belt:a", "Alpha", {
      category: "documents-and-files",
      description: "archive",
    }),
    entry("belt:b", "Bravo", {
      category: "testing-and-quality",
      description: "archive",
    }),
    entry("belt:c", "Charlie", {
      category: "documents-and-files",
      description: "archive",
    }),
    entry("belt:d", "Delta", {
      category: "testing-and-quality",
      description: "archive",
    }),
    entry("belt:e", "Echo", {
      category: "documents-and-files",
      description: "archive",
    }),
  ];

  const query = {
    text: "archive",
    filters: { category: "documents-and-files" },
    limit: 1,
  };
  const expected = searchIndex(entries, query);
  const res = queryShortlistBoundaryTies(entries, query);

  assert.deepEqual(res.result, expected);
  assert.equal(res.result.hidden.total, 2);
  assert.deepEqual(
    res.result.hidden.best.map((h) => h.id),
    ["belt:b", "belt:d"],
  );
  assert.deepEqual(res.boundaryTie, {
    mode: "text",
    decidedBy: "id",
    onPageCount: 1,
    followingCount: 2,
    nextOffset: 1,
    distinctWords: 1,
    weightSum: 1,
    lastPageId: "belt:a",
    nextPageFirstId: "belt:c",
  });
});

test("returns null at an exact end boundary between relevance groups or at end of list", () => {
  const entries = [
    entry("belt:a", "Archive Alpha", { description: "notes" }),
    entry("belt:b", "Archive Bravo", { description: "notes" }),
    entry("belt:c", "Charlie", { description: "archive" }),
    entry("belt:d", "Delta", { description: "archive" }),
  ];

  // Cutoff sits exactly between name-matched pair and description-matched pair.
  const qBoundary = { text: "archive", limit: 2 };
  const resBoundary = queryShortlistBoundaryTies(entries, qBoundary);
  assert.deepEqual(resBoundary.result, searchIndex(entries, qBoundary));
  assert.equal(resBoundary.result.nextOffset, 2);
  assert.equal(resBoundary.boundaryTie, null);

  // Cutoff sits exactly at the end of all results.
  const qEnd = { text: "archive", limit: 4 };
  const resEnd = queryShortlistBoundaryTies(entries, qEnd);
  assert.deepEqual(resEnd.result, searchIndex(entries, qEnd));
  assert.equal(resEnd.result.nextOffset, undefined);
  assert.equal(resEnd.boundaryTie, null);
});

test("reports ID-ordered boundary ties when browsing without query words", () => {
  const entries = [
    entry("belt:a", "Alpha", { description: "first" }),
    entry("belt:b", "Bravo", { description: "second" }),
    entry("belt:c", "Charlie", { description: "third" }),
    entry("belt:d", "Delta", { description: "fourth" }),
    entry("belt:e", "Echo", { description: "fifth" }),
    entry("belt:f", "Foxtrot", {
      category: "testing-and-quality",
      description: "other category",
    }),
  ];

  const query = { filters: { category: "documents-and-files" }, limit: 2 };
  const expected = searchIndex(entries, query);
  const res = queryShortlistBoundaryTies(entries, query);

  assert.deepEqual(res.result, expected);
  assert.equal(res.result.hidden.total, 0);
  assert.deepEqual(res.boundaryTie, {
    mode: "filter-only",
    decidedBy: "id",
    onPageCount: 2,
    followingCount: 3,
    nextOffset: 2,
    distinctWords: 0,
    weightSum: 0,
    lastPageId: "belt:b",
    nextPageFirstId: "belt:c",
  });
});

test("produces the exact same answer for shuffled input orders", () => {
  const entries = [
    entry("belt:top", "Archive Top", { description: "archive" }),
    entry("belt:a", "Alpha", { description: "archive" }),
    entry("belt:b", "Bravo", { description: "archive" }),
    entry("belt:c", "Charlie", { description: "archive" }),
    entry("belt:d", "Delta", { description: "archive" }),
    entry("belt:e", "Echo", {
      category: "testing-and-quality",
      description: "archive",
    }),
  ];
  const query = {
    text: "archive",
    filters: { category: "documents-and-files" },
    limit: 2,
  };

  const baseline = queryShortlistBoundaryTies(entries, query);
  for (const seed of [1, 7, 42, 99, 2027]) {
    const shuffled = deterministicShuffle(entries, seed);
    const actual = queryShortlistBoundaryTies(shuffled, query);
    assert.deepEqual(actual, baseline);
  }
});

test("handles empty pages, offset past end, and validates query shape", () => {
  const entries = [entry("belt:a", "Alpha", { description: "archive" })];

  const empty = queryShortlistBoundaryTies(entries, { text: "missing" });
  assert.equal(empty.result.total, 0);
  assert.equal(empty.boundaryTie, null);

  const pastEnd = queryShortlistBoundaryTies(entries, {
    text: "archive",
    limit: 5,
    offset: 10,
  });
  assert.deepEqual(pastEnd.result.hits, []);
  assert.equal(pastEnd.boundaryTie, null);

  assert.throws(() => queryShortlistBoundaryTies(entries, null), TypeError);
  assert.throws(
    () => queryShortlistBoundaryTies(entries, { text: "archive", limit: 0 }),
    RangeError,
  );
  assert.throws(
    () => queryShortlistBoundaryTies(entries, { text: "archive", offset: -1 }),
    RangeError,
  );
});
