import assert from "node:assert/strict";
import test from "node:test";
import { compareReplayPageSizeEquivalence } from "../packages/core/src/replay-page-size-equivalence.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = (limit, page) => {
  const url = new URL(endpoint);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
};
const listing = (name, metadata = {}) => ({
  source: "fictional-catalog",
  name,
  listingUrl: `https://items.example.test/${metadata.id ?? name.toLowerCase()}`,
  scores: [{ label: "match", value: 1 }],
  ...metadata.fields,
});
const exchange = (limit, page, body, status = 200) => ({
  request: { method: "GET", url: requestUrl(limit, page), auth: "none" },
  response: { status, body },
});
const recording = (fixtureSet, exchanges) => ({ fixtureSet, exchanges });
const page = (items, more) => ({ items, more });

function factory(fetch) {
  return {
    async search({ limit, page: pageNumber }) {
      const response = await fetch(requestUrl(limit, pageNumber), {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      if (response.status !== 200) {
        return { ok: false, kind: "bad-response", message: "bad page" };
      }
      const body = JSON.parse(await response.text());
      return { ok: true, results: body.items, more: body.more, dropped: 0 };
    },
  };
}

const compare = (first, second, firstLimit, secondLimit) =>
  compareReplayPageSizeEquivalence({
    factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: "same listings" },
    firstLimit,
    secondLimit,
  });

test("different page sizes compare identical sequences including exact multiples and duplicate names", async () => {
  const listings = [
    listing("Twin", { id: "one" }),
    listing("Twin", { id: "two" }),
    listing("Last"),
  ];
  const first = recording("catalog-fixture-v1", [
    exchange(2, 1, page(listings.slice(0, 2), true)),
    exchange(2, 2, page(listings.slice(2), false)),
  ]);
  const second = recording("catalog-fixture-v1", [
    exchange(1, 1, page(listings.slice(0, 1), true)),
    exchange(1, 2, page(listings.slice(1, 2), true)),
    exchange(1, 3, page(listings.slice(2), false)),
  ]);
  assert.deepEqual(await compare(first, second, 2, 1), {
    status: "completed",
    equal: true,
  });
});

test("an exact multiple follows the final more flag without requesting an empty page", async () => {
  const listings = [
    listing("One"),
    listing("Two"),
    listing("Three"),
    listing("Four"),
  ];
  const first = recording("exact-fixture", [
    exchange(2, 1, page(listings.slice(0, 2), true)),
    exchange(2, 2, page(listings.slice(2), false)),
  ]);
  const second = recording("exact-fixture", [
    exchange(3, 1, page(listings.slice(0, 3), true)),
    exchange(3, 2, page(listings.slice(3), false)),
  ]);
  assert.deepEqual(await compare(first, second, 2, 3), {
    status: "completed",
    equal: true,
  });
});

test("identical repeated listings retain occurrence counts and order", async () => {
  const duplicate = listing("Repeated");
  const first = recording("same-set", [
    exchange(2, 1, page([duplicate, duplicate], false)),
  ]);
  const second = recording("same-set", [
    exchange(1, 1, page([duplicate], true)),
    exchange(1, 2, page([duplicate], false)),
  ]);
  assert.deepEqual(await compare(first, second, 2, 1), {
    status: "completed",
    equal: true,
  });
});

test("metadata changes report the first differing page and row on both sides", async () => {
  const first = recording("same-set", [
    exchange(2, 1, page([listing("A"), listing("B")], true)),
    exchange(2, 2, page([listing("C")], false)),
  ]);
  const second = recording("same-set", [
    exchange(1, 1, page([listing("A")], true)),
    exchange(
      1,
      2,
      page([listing("B", { fields: { provider: "Changed" } })], true),
    ),
    exchange(1, 3, page([listing("C")], false)),
  ]);
  assert.deepEqual(await compare(first, second, 2, 1), {
    status: "completed",
    equal: false,
    difference: {
      index: 2,
      field: "provider",
      first: { page: 1, row: 2 },
      second: { page: 2, row: 1 },
    },
  });
});

test("a missing or repeated boundary listing identifies its row on each side", async () => {
  const first = recording("same-set", [
    exchange(2, 1, page([listing("A"), listing("B")], false)),
  ]);
  const second = recording("same-set", [
    exchange(1, 1, page([listing("A")], true)),
    exchange(1, 2, page([listing("B")], true)),
    exchange(1, 3, page([listing("B")], false)),
  ]);
  assert.deepEqual(await compare(first, second, 2, 1), {
    status: "completed",
    equal: false,
    difference: {
      index: 3,
      field: "results",
      first: null,
      second: { page: 3, row: 1 },
    },
  });
});

test("a recording that ends while more is true is interrupted", async () => {
  const first = recording("same-set", [
    exchange(2, 1, page([listing("A")], true)),
  ]);
  const second = recording("same-set", [
    exchange(1, 1, page([listing("A")], false)),
  ]);
  assert.deepEqual(await compare(first, second, 2, 1), {
    status: "interrupted",
    side: "first",
    message: "No saved exchange matches this request.",
  });
});

test("recordings must be explicitly paired from the same fixture set", async () => {
  await assert.rejects(
    compare(recording("one", []), recording("two", []), 1, 2),
    /same fixture set/,
  );
  await assert.rejects(
    compare({ exchanges: [] }, recording("one", []), 1, 2),
    /fixture set/,
  );
});
