import assert from "node:assert/strict";
import test from "node:test";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";

const endpoint = "https://catalog.example.test/search";

function requestUrl(query, page, extras, queryEncoding = "standard") {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("page", String(page));
  for (const [name, value] of extras) url.searchParams.append(name, value);
  if (queryEncoding === "lowercase-plus") {
    url.search = url.search.replaceAll("%2B", "%2b");
  } else if (queryEncoding === "encoded-space") {
    url.search = url.search.replaceAll("+", "%20");
  }
  return url.href;
}

const exchange = (url, id, more = false) => ({
  request: { method: "GET", url, auth: "none" },
  response: { status: 200, body: { id, more } },
});

test("replays literal plus queries by decoded value across pages and encodings", async () => {
  const exchanges = [
    exchange(
      requestUrl("C++", 1, [
        ["facet", "language"],
        ["facet", "compiler"],
        ["mode", "exact"],
      ]),
      "cpp-page-one",
      true,
    ),
    exchange(
      requestUrl(
        "C++",
        2,
        [
          ["mode", "exact"],
          ["facet", "compiler"],
          ["facet", "language"],
        ],
        "lowercase-plus",
      ),
      "cpp-page-two",
    ),
    exchange(
      requestUrl(
        "C  ",
        1,
        [
          ["facet", "language"],
          ["facet", "compiler"],
          ["mode", "exact"],
        ],
        "encoded-space",
      ),
      "c-spaces",
    ),
    exchange(
      requestUrl("C%2B", 1, [
        ["facet", "language"],
        ["facet", "compiler"],
        ["mode", "exact"],
      ]),
      "literal-percent-two-b",
    ),
    exchange(
      requestUrl(
        "C+",
        1,
        [
          ["facet", "language"],
          ["facet", "compiler"],
          ["mode", "exact"],
        ],
        "lowercase-plus",
      ),
      "c-plus",
    ),
  ];
  const replay = createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );

  const call = (url) =>
    replay(url, { method: "GET", headers: {}, redirect: "error" });
  const cases = [
    [
      requestUrl("C++", 1, [
        ["mode", "exact"],
        ["facet", "language"],
        ["facet", "compiler"],
      ]),
      "cpp-page-one",
      true,
    ],
    [
      requestUrl("C++", 2, [
        ["facet", "compiler"],
        ["mode", "exact"],
        ["facet", "language"],
      ]),
      "cpp-page-two",
      false,
    ],
    [
      requestUrl("C  ", 1, [
        ["mode", "exact"],
        ["facet", "language"],
        ["facet", "compiler"],
      ]),
      "c-spaces",
      false,
    ],
    [
      requestUrl("C%2B", 1, [
        ["mode", "exact"],
        ["facet", "language"],
        ["facet", "compiler"],
      ]),
      "literal-percent-two-b",
      false,
    ],
    [
      requestUrl("C+", 1, [
        ["mode", "exact"],
        ["facet", "language"],
        ["facet", "compiler"],
      ]),
      "c-plus",
      false,
    ],
  ];

  const first = await call(cases[0][0]);
  assert.deepEqual(JSON.parse(await first.text()), {
    id: cases[0][1],
    more: cases[0][2],
  });
  const second = await call(cases[1][0]);
  assert.deepEqual(JSON.parse(await second.text()), {
    id: cases[1][1],
    more: cases[1][2],
  });
  for (const [url, id, more] of cases.slice(2)) {
    const response = await call(url);
    assert.deepEqual(JSON.parse(await response.text()), { id, more });
  }
  assert.equal(replay.remainingCount, 0);
  replay.assertComplete?.();
});

test("unexpected decoded query does not consume or poison valid replay", async () => {
  const replay = createReplayFetch(
    {
      exchanges: [exchange(requestUrl("C++", 1, []), "cpp")],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const call = (query) =>
    replay(requestUrl(query, 1, []), {
      method: "GET",
      headers: {},
      redirect: "error",
    });

  await assert.rejects(call("C  "), UnexpectedRequestError);
  const response = await call("C++");
  assert.deepEqual(JSON.parse(await response.text()), {
    id: "cpp",
    more: false,
  });
  assert.equal(replay.remainingCount, 0);
});

test("literal percent and plus queries select distinct fixtures in either order", async () => {
  const queries = [
    ["C%2B", "literal-percent-two-b"],
    ["C+", "c-plus"],
  ];

  for (const order of [queries, [...queries].reverse()]) {
    const replay = createReplayFetch(
      {
        exchanges: queries.map(([query, id]) =>
          exchange(requestUrl(query, 1, []), id),
        ),
      },
      { mode: "sequential", trackCompletion: true },
    );

    for (const [query, id] of order) {
      const response = await replay(requestUrl(query, 1, []), {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      assert.deepEqual(JSON.parse(await response.text()), { id, more: false });
    }

    assert.equal(replay.remainingCount, 0);
    replay.assertComplete?.();
  }
});
