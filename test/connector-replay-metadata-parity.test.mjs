import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayMetadata } from "../packages/connectors/src/connector-replay-metadata-parity.ts";

const endpoint = "https://catalog.example.test/search";
const request = {
  method: "GET",
  url: endpoint,
  auth: "none",
};
const listing = (name, optional = {}) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [{ label: "fit", value: { raw: 0.75, parts: [1, { weight: 2 }] } }],
  ...optional,
});
const saved = (body) => ({
  exchanges: [{ request, response: { status: 200, body } }],
});

function factory(fetch, mapListing = (item) => item) {
  return {
    async search() {
      const response = await fetch(endpoint, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      const body = JSON.parse(await response.text());
      return {
        ok: true,
        results: body.results.map(mapListing),
        more: body.more,
        ...(body.total === undefined ? {} : { total: body.total }),
        dropped: 0,
      };
    },
  };
}

test("parity ignores object key order and preserves listing and field order", async () => {
  const first = listing("Alpha", {
    sourceVersion: "v3",
    official: { basis: "publisher", evidence: { checked: true, by: "team" } },
    tags: ["one", "two"],
  });
  const reordered = {
    tags: ["one", "two"],
    official: { evidence: { by: "team", checked: true }, basis: "publisher" },
    sourceVersion: "v3",
    scores: [{ label: "fit", value: { parts: [1, { weight: 2 }], raw: 0.75 } }],
    listingUrl: first.listingUrl,
    name: "Alpha",
    source: "synthetic-catalog",
  };
  const result = await compareConnectorReplayMetadata(
    (fetch) => factory(fetch),
    saved({ results: [first], more: true, total: { exact: false, count: 8 } }),
    saved({
      results: [reordered],
      more: true,
      total: { count: 8, exact: false },
    }),
    { text: "sample" },
  );
  assert.deepEqual(result, { equal: true });

  const reorderedListings = await compareConnectorReplayMetadata(
    (fetch) => factory(fetch),
    saved({ results: [listing("Alpha"), listing("Beta")], more: false }),
    saved({ results: [listing("Beta"), listing("Alpha")], more: false }),
    { text: "sample" },
  );
  assert.deepEqual(reorderedListings, {
    equal: false,
    difference: { position: 1, field: "results[0].listingUrl" },
  });
});

test("reports the first optional metadata difference without exposing values", async () => {
  const complete = listing("Alpha", {
    sourceVersion: "v3",
    official: { basis: "publisher" },
    tags: ["one"],
  });
  const cases = [
    [
      complete,
      listing("Alpha", {
        sourceVersion: "v4",
        official: complete.official,
        tags: complete.tags,
      }),
      "results[0].sourceVersion",
    ],
    [
      complete,
      listing("Alpha", {
        sourceVersion: complete.sourceVersion,
        official: { basis: "community" },
        tags: complete.tags,
      }),
      "results[0].official.basis",
    ],
    [
      complete,
      listing("Alpha", {
        sourceVersion: complete.sourceVersion,
        official: complete.official,
        tags: ["two"],
      }),
      "results[0].tags[0]",
    ],
    [
      complete,
      {
        ...complete,
        scores: [
          { label: "fit", value: { raw: 0.75, parts: [1, { weight: 3 }] } },
        ],
      },
      "results[0].scores[0].value.parts[1].weight",
    ],
    [listing("Alpha"), listing("Alpha", { tags: [] }), "results[0].tags"],
  ];
  for (const [left, right, field] of cases) {
    const result = await compareConnectorReplayMetadata(
      (fetch) => factory(fetch),
      saved({ results: [left], more: false }),
      saved({ results: [right], more: false }),
      { text: "sample" },
    );
    assert.deepEqual(result, {
      equal: false,
      difference: { position: 1, field },
    });
    assert.equal(JSON.stringify(result).includes("publisher"), false);
    assert.equal(JSON.stringify(result).includes("community"), false);
  }
});

test("detects pagination and failure kind differences", async () => {
  const pagination = await compareConnectorReplayMetadata(
    (fetch) => factory(fetch),
    saved({ results: [listing("Alpha")], more: false }),
    saved({ results: [listing("Alpha")], more: true }),
    { text: "sample" },
  );
  assert.deepEqual(pagination, {
    equal: false,
    difference: { position: 1, field: "more" },
  });

  const failures = (kind) => ({
    exchanges: [{ request, response: { status: 200, body: { kind } } }],
  });
  const failure = await compareConnectorReplayMetadata(
    (fetch) => ({
      async search() {
        const response = await fetch(endpoint, {
          method: "GET",
          headers: {},
          redirect: "error",
        });
        const body = JSON.parse(await response.text());
        return { ok: false, kind: body.kind, message: "synthetic" };
      },
    }),
    failures("offline"),
    failures("bad-response"),
    { text: "sample" },
  );
  assert.deepEqual(failure, {
    equal: false,
    difference: { position: 1, field: "kind" },
  });
});

test("reports dropped optional fields and requires both fixtures to finish", async () => {
  const rich = listing("Alpha", {
    tags: ["one"],
    official: { basis: "publisher" },
  });
  const dropped = await compareConnectorReplayMetadata(
    (fetch, replay) =>
      factory(
        fetch,
        replay === 2
          ? (item) => {
              const { tags: _tags, ...rest } = item;
              return rest;
            }
          : (item) => item,
      ),
    saved({ results: [rich], more: false }),
    saved({ results: [rich], more: false }),
    { text: "sample" },
  );
  assert.deepEqual(dropped, {
    equal: false,
    difference: { position: 1, field: "results[0].tags" },
  });

  const incomplete = await assert.rejects(
    compareConnectorReplayMetadata(
      (fetch) => ({
        async search() {
          return factory(fetch).search();
        },
      }),
      {
        exchanges: [
          ...saved({ results: [listing("Alpha")], more: false }).exchanges,
          {
            request: { ...request, url: "https://catalog.example.test/unused" },
            response: { status: 200, body: {} },
          },
        ],
      },
      saved({ results: [listing("Alpha")], more: false }),
      { text: "sample" },
    ),
    /unused fixture positions: 2/,
  );
  assert.equal(incomplete, undefined);
});
