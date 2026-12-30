import test from "node:test";
import assert from "node:assert/strict";
import { assertConnectorConformance } from "./helpers/connector-conformance.mjs";

const source = "local-fixture";
const listing = (name, optional = {}) => ({
  source,
  name,
  listingUrl: `https://connector.test/items/${name}`,
  description: `Synthetic ${name}`,
  scores: [],
  ...optional,
});

const fixtures = [
  {
    name: "successful paginated search",
    input: { text: "first" },
    exchanges: {
      exchanges: [
        {
          request: {
            method: "GET",
            url: "https://connector.test/search?q=first",
            auth: "none",
          },
          response: {
            status: 200,
            body: {
              ok: true,
              results: [
                listing("first-result", {
                  tags: ["editor"],
                  categories: ["writing"],
                }),
              ],
              more: true,
              total: { count: 4, exact: false },
              dropped: 0,
            },
          },
        },
      ],
    },
    expected: {
      ok: true,
      rows: [
        listing("first-result", { tags: ["editor"], categories: ["writing"] }),
      ],
      more: true,
      total: { count: 4, exact: false },
      dropped: 0,
    },
  },
  {
    name: "empty search",
    input: { text: "empty" },
    exchanges: {
      exchanges: [
        {
          request: {
            method: "GET",
            url: "https://connector.test/search?q=empty",
            auth: "none",
          },
          response: {
            status: 200,
            body: { ok: true, results: [], more: false, dropped: 0 },
          },
        },
      ],
    },
    expected: { ok: true, rows: [], more: false, dropped: 0 },
  },
  ...["offline", "limit-reached", "sign-in-needed", "bad-response"].map(
    (kind) => ({
      name: `${kind} failure`,
      input: { text: kind },
      exchanges: {
        exchanges: [
          {
            request: {
              method: "GET",
              url: `https://connector.test/search?q=${kind}`,
              auth: "none",
            },
            response: {
              status: 200,
              body: { ok: false, kind, message: `Synthetic ${kind} failure.` },
            },
          },
        ],
      },
      expected: { ok: false, kind },
    }),
  ),
];

function createLocalConnector(fetch) {
  return {
    source,
    async search(input) {
      const url = new URL("https://connector.test/search");
      url.searchParams.set("q", input.text);
      const response = await fetch(url.href, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      return JSON.parse(await response.text());
    },
  };
}

test("connector result contract passes with synthetic replay fixtures", async () => {
  await assertConnectorConformance({
    createConnector: createLocalConnector,
    fixtures,
  });
});

test("inconsistent doubles fail with fixture and row context", async () => {
  const badRows = [
    {
      name: "bad source attribution",
      row: { ...listing("wrong-source"), source: "other-source" },
      message: /bad source attribution row 0: source attribution/,
    },
    {
      name: "bad listing shape",
      row: { ...listing("bad-row"), listingUrl: "http://unsafe.test/" },
      message: /bad listing shape row 0: invalid or altered listing/,
    },
  ];
  for (const sample of badRows) {
    const fixture = {
      name: sample.name,
      input: { text: sample.name },
      exchanges: {
        exchanges: [
          {
            request: {
              method: "GET",
              url: `https://connector.test/search?q=${encodeURIComponent(sample.name)}`,
              auth: "none",
            },
            response: {
              status: 200,
              body: {
                ok: true,
                results: [sample.row],
                more: false,
                dropped: 0,
              },
            },
          },
        ],
      },
      expected: { ok: true, rows: [sample.row], more: false, dropped: 0 },
    };
    await assert.rejects(
      assertConnectorConformance({
        createConnector: createLocalConnector,
        fixtures: [fixture],
      }),
      sample.message,
    );
  }
});
