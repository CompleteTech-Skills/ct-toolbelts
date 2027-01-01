import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const unknown = {
  source: "alpha",
  name: "format",
  listingUrl: "https://alpha.example/format",
};
const known = {
  ...unknown,
  repo: "github.com/Example/Skills",
  path: "skills/format",
};

// Reference the original encoding only on small, supported fixtures.
function legacyKey(value) {
  if (value === null) return "null";
  if (typeof value !== "object")
    return JSON.stringify([
      typeof value,
      Object.is(value, -0) ? "-0" : String(value),
    ]);
  if (value instanceof Date)
    return JSON.stringify(["date", String(value.getTime())]);
  if (Array.isArray(value))
    return JSON.stringify(["array", value.map(legacyKey)]);
  return JSON.stringify([
    Object.getPrototypeOf(value) === null ? "null-prototype object" : "object",
    Object.keys(value)
      .sort()
      .map((name) => [name, legacyKey(value[name])]),
  ]);
}

test("matches the old order within groups and between equal signatures", () => {
  const shared = { label: 'a"\\' };
  const extras = [
    null,
    undefined,
    true,
    false,
    1n,
    -1n,
    -0,
    0,
    10,
    2,
    NaN,
    Infinity,
    -Infinity,
    "",
    "a",
    "aA",
    "aa",
    'a"',
    "a\\",
    "a\n",
    "\ud800",
    "1",
    "NaN",
    new Date(1),
    new Date(10),
    new Date(NaN),
    [],
    [null],
    [null, 1],
    [undefined],
    [1],
    [1, 0],
    [shared, shared],
    [{ label: 'a"\\' }, { label: 'a"\\' }],
    {},
    Object.create(null),
    Object.assign(Object.create(null), { a: 1 }),
    { a: 1 },
    { aA: 1 },
    { a: 1, b: 2 },
    { b: 2, a: 1 },
    { '"': 1, A: 2 },
    { A: 1, '"': 2 },
    { nested: [{ a: "a" }] },
    { nested: [{ a: "aA" }] },
  ].map((metadata) => ({ metadata }));
  // The outer property names get one more level of escaping between groups.
  extras.push({ a: 1 }, { aA: 1 }, { aa: 1 }, { '"': 1 }, { "\\": 1 });

  for (const base of [known, unknown]) {
    const rows = extras.map((extra) => ({ ...base, ...extra }));
    for (const input of [rows, rows.toReversed()]) {
      const expected = input
        .map((row) => {
          const key = legacyKey(row);
          return { row, key: base === known ? key : JSON.stringify([key]) };
        })
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const result = mergeListings(input);
      assert.equal(result.length, base === known ? 1 : rows.length);
      const actual = result.flatMap((group) => group.listings);
      assert.equal(actual.length, rows.length);
      expected.forEach(({ row }, index) => assert.equal(actual[index], row));
    }
  }
});

test("deep escaped metadata preserves listing order and duplicate ID suffixes", (t) => {
  // Stop a regression before repeated escaping can exhaust the test worker.
  const stringify = JSON.stringify;
  t.mock.method(JSON, "stringify", (...args) => {
    const text = stringify(...args);
    assert.ok(text.length < 1024 * 1024, "oversized ordering key");
    return text;
  });

  for (const base of [known, unknown]) {
    const rows = ["aA", "a", "aa"].map((suffix) => {
      let metadata = '"\\' + suffix;
      for (let i = 0; i < 128; i++) {
        metadata = i % 2 ? [metadata] : { '"\\': metadata };
      }
      return { ...base, metadata };
    });
    const [first, second, third] = rows;
    for (const input of [
      [third, first, second],
      [second, third, first],
    ]) {
      const result = mergeListings(input);
      assert.deepEqual(
        result.map((group) => group.id),
        base === known
          ? ["listing-45ead17158a881cd"]
          : [
              "listing-7dbd212f59a23613",
              "listing-7dbd212f59a23613-2",
              "listing-7dbd212f59a23613-3",
            ],
      );
      const actual = result.flatMap((group) => group.listings);
      assert.equal(actual.length, rows.length);
      rows.forEach((row, index) => assert.equal(actual[index], row));
      for (const group of result) {
        assert.deepEqual(group.foundOn, ["alpha"]);
        assert.deepEqual(
          group.origin,
          base === known
            ? { repo: "github.com/example/skills", path: known.path }
            : null,
        );
      }
    }
  }
});

test("rejects unsupported nested data even without a tie and never reads getters", () => {
  const cycle = {};
  cycle.self = [cycle];
  let reads = 0;
  const accessor = {
    get value() {
      reads++;
      return 1;
    },
  };
  for (const value of [
    cycle,
    accessor,
    Symbol(),
    () => {},
    new Map(),
    new Set(),
    /x/,
    { [Symbol()]: 1 },
    Object.defineProperty({}, "hidden", { value: 1 }),
    Array(1),
    Object.assign([], { extra: 1 }),
    Object.assign(new Date(0), { extra: 1 }),
  ]) {
    assert.throws(
      () => mergeListings([{ ...known, metadata: [{ value }] }]),
      TypeError,
    );
  }
  assert.equal(reads, 0);
});
