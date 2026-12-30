import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const request = (replay, url) =>
  replay(url, { method: "GET", headers: {}, redirect: "error" });

const queries = [
  { name: "literal plus", value: "plus+sign", recorded: "plus%2bsign" },
  { name: "space", value: "space here", recorded: "space%20here" },
  { name: "percent", value: "100%", recorded: "100%25" },
  { name: "ampersand", value: "one&two", recorded: "one%26two" },
  { name: "non-ASCII", value: "café tool", recorded: "caf%c3%a9%20tool" },
];

function makeUrl(query) {
  const url = new URL("https://connector.example/search");
  url.searchParams.set("owner", "alice");
  url.searchParams.set("page", "2");
  url.searchParams.set("q", query);
  return url.href;
}

function makeExchange(url, marker) {
  return {
    request: { method: "GET", url, auth: "none" },
    response: { status: 200, body: { marker } },
  };
}

async function readMarker(response) {
  assert.equal(response.status, 200);
  return JSON.parse(await response.text()).marker;
}

test("replay treats equivalent query encodings as the same connector search", async () => {
  const exchanges = queries.map(({ recorded }, index) =>
    makeExchange(
      `https://connector.example/search?owner=alice&page=2&q=${recorded}`,
      `query-${index}`,
    ),
  );
  const replay = createReplayFetch({ exchanges });

  const markers = [];
  for (const { value, recorded } of queries) {
    // URLSearchParams writes spaces as '+', unlike the recorded '%20' form.
    markers.push(await readMarker(await request(replay, makeUrl(value))));
    markers.push(
      await readMarker(
        await request(
          replay,
          `https://connector.example/search?owner=alice&page=2&q=${recorded}`,
        ),
      ),
    );
  }

  assert.deepEqual(markers, [
    "query-0",
    "query-0",
    "query-1",
    "query-1",
    "query-2",
    "query-2",
    "query-3",
    "query-3",
    "query-4",
    "query-4",
  ]);
  assert.equal(new Set(queries.map(({ value }) => value)).size, queries.length);
});

test("unexpected queries and different owners or pages do not consume a valid replay", async () => {
  const expected = makeUrl("literal+plus & café");
  const replay = createReplayFetch(
    {
      exchanges: [makeExchange(expected, "still-available")],
    },
    { mode: "sequential" },
  );

  for (const url of [
    makeUrl("different query"),
    expected.replace("owner=alice", "owner=bob"),
    expected.replace("page=2", "page=3"),
  ]) {
    await assert.rejects(request(replay, url), UnexpectedRequestError);
  }

  assert.equal(
    await readMarker(await request(replay, expected)),
    "still-available",
  );
  await assert.rejects(request(replay, expected), UnexpectedRequestError);
});
