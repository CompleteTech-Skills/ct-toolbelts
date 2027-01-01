import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { distributeQueryPageTerms } from "../packages/core/src/query-page-term-distribution.ts";

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? { value: "skill", origin: "stated" },
    sources: { value: ["local"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
  };
}

test("counts distinct supporting results on consecutive pages and deduplicates words", () => {
  const entries = [
    makeEntry({ id: "a", name: "alpha", description: "alpha" }),
    makeEntry({ id: "b", name: "alpha beta" }),
    makeEntry({ id: "c", name: "beta" }),
    makeEntry({ id: "d", name: "beta" }),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "alpha beta", limit: 2 },
  );
  const distribution = distributeQueryPageTerms(
    session,
    ["alpha", "beta", "alpha", "absent"],
    2,
  );

  assert.equal(distribution.complete, true);
  assert.equal(distribution.total, 4);
  assert.equal(distribution.hiddenTotal, 0);
  assert.deepEqual(distribution.pages, [
    { page: 1, offset: 0, count: 2 },
    { page: 2, offset: 2, count: 2 },
  ]);
  assert.deepEqual(distribution.words, [
    {
      word: "alpha",
      status: "first-page",
      firstRank: 1,
      firstPage: 1,
      supportByPage: [2, 0],
    },
    {
      word: "beta",
      status: "first-page",
      firstRank: 1,
      firstPage: 1,
      supportByPage: [1, 2],
    },
    {
      word: "absent",
      status: "no-match",
      firstRank: null,
      firstPage: null,
      supportByPage: [0, 0],
    },
  ]);
});

test("identifies a first match on a later page without changing ranking", () => {
  const entries = [
    makeEntry({ id: "a", name: "alpha" }),
    makeEntry({ id: "b", name: "alpha" }),
    makeEntry({ id: "c", name: "beta" }),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "alpha beta", limit: 2 },
  );
  const distribution = distributeQueryPageTerms(session, ["beta"], 2);

  assert.deepEqual(distribution.words[0], {
    word: "beta",
    status: "later-page",
    firstRank: 3,
    firstPage: 2,
    supportByPage: [0, 1],
  });
  assert.deepEqual(
    session.result.hits.map((hit) => hit.id),
    ["a", "b"],
  );
});

test("does not count kind-filter evidence as lexical query support", () => {
  const entries = [
    makeEntry({ id: "a", name: "alpha" }),
    makeEntry({ id: "b", name: "alpha beta" }),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "alpha skill", filters: { kind: "skill" }, limit: 10 },
  );

  assert.deepEqual(
    distributeQueryPageTerms(session, ["alpha", "skill"], 10).words,
    [
      {
        word: "alpha",
        status: "first-page",
        firstRank: 1,
        firstPage: 1,
        supportByPage: [2],
      },
      {
        word: "skill",
        status: "no-match",
        firstRank: null,
        firstPage: null,
        supportByPage: [0],
      },
    ],
  );
});

test("normalizes query words like search before matching FieldMatch evidence", () => {
  const entries = [makeEntry({ id: "a", name: "alpha tools" })];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "Alpha tools", limit: 2 },
  );
  const distribution = distributeQueryPageTerms(session, ["ＡLPHA"], 2);

  assert.deepEqual(distribution.words, [
    {
      word: "alpha",
      status: "first-page",
      firstRank: 1,
      firstPage: 1,
      supportByPage: [1],
    },
  ]);
});

test("filters stop words across all query word inputs before falling back", () => {
  const entries = [makeEntry({ id: "a", name: "the cat" })];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "the cat", limit: 2 },
  );

  assert.deepEqual(distributeQueryPageTerms(session, ["the", "cat"], 2).words, [
    {
      word: "cat",
      status: "first-page",
      firstRank: 1,
      firstPage: 1,
      supportByPage: [1],
    },
  ]);
  assert.deepEqual(distributeQueryPageTerms(session, ["the", "and"], 2).words, [
    {
      word: "the",
      status: "no-match",
      firstRank: null,
      firstPage: null,
      supportByPage: [0],
    },
    {
      word: "and",
      status: "no-match",
      firstRank: null,
      firstPage: null,
      supportByPage: [0],
    },
  ]);
});

test("deduplicates singular and plural query words using search keys", () => {
  const entries = [makeEntry({ id: "cat", name: "cat" })];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "cat cats", limit: 2 },
  );

  assert.deepEqual(
    distributeQueryPageTerms(session, ["cat", "cats"], 2).words,
    [
      {
        word: "cat",
        status: "first-page",
        firstRank: 1,
        firstPage: 1,
        supportByPage: [1],
      },
    ],
  );
  assert.deepEqual(
    distributeQueryPageTerms(session, ["cats", "cat"], 2).words,
    [
      {
        word: "cats",
        status: "first-page",
        firstRank: 1,
        firstPage: 1,
        supportByPage: [1],
      },
    ],
  );
});

test("matches plural-only query evidence using the search key", () => {
  const entries = [makeEntry({ id: "tools", name: "tools" })];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "tools", limit: 2 },
  );

  assert.deepEqual(distributeQueryPageTerms(session, ["tools"], 2).words, [
    {
      word: "tools",
      status: "first-page",
      firstRank: 1,
      firstPage: 1,
      supportByPage: [1],
    },
  ]);
});

test("marks words unseen after a page budget as incomplete and keeps hidden totals separate", () => {
  const entries = [
    makeEntry({
      id: "hidden",
      name: "alpha",
      category: { value: "security", origin: "stated" },
    }),
    makeEntry({
      id: "visible-a",
      name: "alpha",
      category: { value: "testing-and-quality", origin: "stated" },
    }),
    makeEntry({
      id: "visible-b",
      name: "alpha",
      category: { value: "testing-and-quality", origin: "stated" },
    }),
    makeEntry({
      id: "visible-c",
      name: "beta",
      category: { value: "testing-and-quality", origin: "stated" },
    }),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    {
      text: "alpha beta",
      filters: { category: "testing-and-quality" },
      limit: 2,
    },
  );
  const distribution = distributeQueryPageTerms(
    session,
    ["beta", "missing"],
    2,
    1,
  );

  assert.equal(distribution.complete, false);
  assert.equal(distribution.hiddenTotal, 1);
  assert.deepEqual(distribution.words, [
    {
      word: "beta",
      status: "incomplete",
      firstRank: null,
      firstPage: null,
      supportByPage: [0],
    },
    {
      word: "missing",
      status: "incomplete",
      firstRank: null,
      firstPage: null,
      supportByPage: [0],
    },
  ]);
});

test("handles a partially filled terminal page and no hits", () => {
  const entries = [
    makeEntry({ id: "alpha-a", name: "alpha" }),
    makeEntry({ id: "alpha-b", name: "alpha" }),
    makeEntry({ id: "beta-c", name: "beta" }),
  ];
  const distribution = distributeQueryPageTerms(
    startLocalQuery({ all: () => entries }, { text: "alpha beta", limit: 2 }),
    ["beta"],
    2,
  );
  assert.equal(distribution.complete, true);
  assert.deepEqual(
    distribution.pages.map((page) => page.count),
    [2, 1],
  );
  assert.deepEqual(distribution.words[0], {
    word: "beta",
    status: "later-page",
    firstRank: 3,
    firstPage: 2,
    supportByPage: [0, 1],
  });

  const empty = distributeQueryPageTerms(
    startLocalQuery({ all: () => entries }, { text: "unmatched", limit: 2 }),
    ["missing", "missing"],
    2,
  );
  assert.equal(empty.complete, true);
  assert.equal(empty.hiddenTotal, 0);
  assert.deepEqual(empty.pages, []);
  assert.deepEqual(empty.words, [
    {
      word: "missing",
      status: "no-match",
      firstRank: null,
      firstPage: null,
      supportByPage: [],
    },
  ]);
});

test("rejects invalid inputs", () => {
  const session = startLocalQuery({ all: () => [] }, { text: "alpha" });
  assert.throws(() => distributeQueryPageTerms(null, ["alpha"], 2), TypeError);
  assert.throws(() => distributeQueryPageTerms(session, null, 2), TypeError);
  assert.throws(() => distributeQueryPageTerms(session, [1], 2), TypeError);
  assert.throws(
    () => distributeQueryPageTerms(session, ["alpha"], 0),
    RangeError,
  );
  assert.throws(
    () => distributeQueryPageTerms(session, ["alpha"], 2, 0),
    RangeError,
  );
});
