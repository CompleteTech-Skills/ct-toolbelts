import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const listing = (extra) => ({
  source: "site",
  name: "shared-skill",
  listingUrl: "https://site.example/shared-skill",
  repo: "github.com/example/skills",
  path: "skills/shared",
  extra,
});

test("reuses one validated ordering key for large tied groups", () => {
  const visits = Array.from({ length: 96 }, () => 0);
  const input = visits.map((_, index) => {
    const metadata = new Proxy(
      {
        nested: {
          rows: [{ label: "same", detail: { rank: index } }],
        },
      },
      {
        ownKeys(target) {
          visits[index] += 1;
          return Reflect.ownKeys(target);
        },
      },
    );
    return listing(metadata);
  });

  const expected = mergeListings(input);
  assert.deepEqual(visits, Array(96).fill(1));
  assert.equal(expected.length, 1);
  assert.equal(expected[0].listings.length, 96);

  for (const order of [
    [...input].reverse(),
    [...input.slice(31), ...input.slice(0, 31)],
  ]) {
    visits.fill(0);
    assert.deepEqual(mergeListings(order), expected);
    assert.deepEqual(visits, Array(96).fill(1));
  }
});

test("canonicalizes reordered object fields and keeps repeated rows", () => {
  const first = listing({ nested: { alpha: 1, beta: { leaf: "same" } } });
  const reordered = listing({ nested: { beta: { leaf: "same" }, alpha: 1 } });
  const repeated = listing({ nested: { alpha: 1, beta: { leaf: "same" } } });
  const result = mergeListings([first, reordered, repeated]);

  assert.equal(result.length, 1);
  assert.equal(result[0].listings.length, 3);
  assert.deepEqual(mergeListings([repeated, first, reordered]), result);
});

test("builds fresh ordering keys on each call after nested metadata changes", () => {
  const early = listing({ nested: { value: "a" } });
  const late = listing({ nested: { value: "z" } });
  const input = [late, early];

  assert.deepEqual(
    mergeListings(input)[0].listings.map((item) => item.extra.nested.value),
    ["a", "z"],
  );
  late.extra.nested.value = "0";
  assert.deepEqual(
    mergeListings(input)[0].listings.map((item) => item.extra.nested.value),
    ["0", "a"],
  );
});

test("rejects unsupported preserved data in a singleton listing", () => {
  assert.throws(
    () => mergeListings([listing({ nested: () => "unsupported" })]),
    TypeError,
  );
});
