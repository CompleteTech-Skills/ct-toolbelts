import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { checkOptionalFacetIndependence } from "../packages/core/src/connector-replay-optional-facet-independence.ts";

const endpoint = "https://fixture.example.test/optional-facets";
const request = { method: "GET", url: endpoint, auth: "none" };

const listing = (name, facets = {}) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  provider: `Provider ${name}`,
  sourceVersion: `v-${name.toLowerCase()}`,
  scores: [{ label: "quality", value: name.length, max: 10 }],
  ...facets,
});

function fixtureBuilder(name, rows, expected) {
  return { name, rows, expected };
}

const alpha = {
  none: listing("Alpha"),
  tags: listing("Alpha", { tags: ["shared", "alpha-tag"] }),
  categories: listing("Alpha", { categories: ["shared", "alpha-category"] }),
  both: listing("Alpha", {
    tags: ["shared", "alpha-tag"],
    categories: ["shared", "alpha-category"],
  }),
};

function fixturesIn(order = ["none", "tags", "categories", "both"]) {
  return order.map((name) =>
    fixtureBuilder(name, [alpha[name]], [checkListing(alpha[name])]),
  );
}

function saved(rows) {
  return {
    exchanges: [{ request, response: { status: 200, body: { rows } } }],
  };
}

function connectorFactory(fetch, map = checkListing) {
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
        results: body.rows.map(map).filter((row) => row !== null),
        more: false,
        dropped: 0,
      };
    },
  };
}

test("checks absent, tags-only, categories-only, and both-field replay fixtures", async () => {
  const report = await checkOptionalFacetIndependence(
    (fetch) => connectorFactory(fetch),
    fixturesIn(),
  );
  assert.deepEqual(report, { equal: true, checked: 4, differences: [] });
});

test("keeps repeated shared text in both fields and supports fixture row order", async () => {
  const first = listing("Alpha", {
    tags: ["shared", "shared", "alpha-tag"],
    categories: ["shared", "alpha-category"],
  });
  const second = listing("Beta", {
    tags: ["beta-tag"],
    categories: ["shared", "beta-category"],
  });
  const fixtures = [
    fixtureBuilder(
      "reversed-rows",
      [second, first],
      [checkListing(second), checkListing(first)],
    ),
    fixtureBuilder(
      "forward-rows",
      [first, second],
      [checkListing(first), checkListing(second)],
    ),
  ];
  const report = await checkOptionalFacetIndependence(
    (fetch) => connectorFactory(fetch),
    fixtures,
  );
  assert.deepEqual(report, { equal: true, checked: 4, differences: [] });
});

test("reports moved or dropped labels with fixture and one-based row", async () => {
  const report = await checkOptionalFacetIndependence(
    (fetch) =>
      connectorFactory(fetch, (item) => {
        const checked = checkListing(item);
        if (checked?.categories) {
          checked.tags = checked.categories;
          delete checked.categories;
        }
        return checked;
      }),
    fixturesIn(),
  );
  assert.equal(report.equal, false);
  assert.equal(report.differences.length, 5);
  assert.deepEqual(
    report.differences
      .map(({ fixture, row, kind, label }) => ({
        fixture,
        row,
        kind,
        label,
      }))
      .sort((a, b) =>
        `${a.fixture}:${a.kind}:${a.label}`.localeCompare(
          `${b.fixture}:${b.kind}:${b.label}`,
        ),
      ),
    [
      { fixture: "both", row: 1, kind: "dropped", label: "alpha-tag" },
      { fixture: "both", row: 1, kind: "dropped", label: "shared" },
      { fixture: "both", row: 1, kind: "moved", label: "alpha-category" },
      { fixture: "categories", row: 1, kind: "moved", label: "alpha-category" },
      { fixture: "categories", row: 1, kind: "moved", label: "shared" },
    ],
  );
});

test("reports a dropped category and verifies provider, version, and scores", async () => {
  const onlyCategories = [
    fixtureBuilder(
      "category-loss",
      [alpha.categories],
      [checkListing(alpha.categories)],
    ),
  ];
  const report = await checkOptionalFacetIndependence(
    (fetch) =>
      connectorFactory(fetch, (item) => {
        const checked = checkListing(item);
        if (checked) delete checked.categories;
        return checked;
      }),
    onlyCategories,
  );
  assert.deepEqual(report.differences, [
    {
      fixture: "category-loss",
      row: 1,
      field: "categories",
      kind: "dropped",
      label: "alpha-category",
      expected: ["shared", "alpha-category"],
      actual: undefined,
    },
    {
      fixture: "category-loss",
      row: 1,
      field: "categories",
      kind: "dropped",
      label: "shared",
      expected: ["shared", "alpha-category"],
      actual: undefined,
    },
  ]);
  assert.equal(report.differences[0].expected[0], "shared");
});

test("rejects malformed fixtures and connector result counts", async () => {
  await assert.rejects(
    checkOptionalFacetIndependence(
      () => ({
        search: async () => ({
          ok: true,
          results: [],
          dropped: 0,
          more: false,
        }),
      }),
      [fixtureBuilder("bad", [alpha.none], [])],
    ),
    /expected row count/,
  );
});
