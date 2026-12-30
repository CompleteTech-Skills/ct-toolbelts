import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const source = "synthetic-catalog";
const searchUrl = "https://catalog.example.test/search?q=fidelity&page=1";
const optionalFields = ["provider", "official", "tags", "categories"];

function listing(name, fields = {}) {
  return {
    source,
    name,
    listingUrl: `https://items.example.test/${name.toLowerCase()}`,
    scores: [{ label: "rating", value: 0, max: 10 }],
    ...fields,
  };
}

function exchange(status, body) {
  return {
    request: { method: "GET", url: searchUrl, auth: "none" },
    response: {
      status,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body }),
    },
  };
}

function createConnector(fetch) {
  return {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = new URL(searchUrl);
      url.searchParams.set("q", input.text);
      url.searchParams.set("page", String(input.page));
      const response = await requestJson(fetch, url.href, {
        now: () => Date.UTC(2026, 11, 30),
      });
      if (!response.ok) return response;
      if (
        typeof response.body !== "object" ||
        response.body === null ||
        !Array.isArray(response.body.results)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      return {
        ok: true,
        results: response.body.results
          .map(checkListing)
          .filter((item) => item !== null),
        more: false,
        dropped: 0,
      };
    },
  };
}

function byName(results) {
  return new Map(results.map((item) => [item.name, item]));
}

test("sequential replay preserves optional listing fields without carrying them forward", async () => {
  const richA = listing("Alpha", {
    provider: "Provider A",
    official: { basis: "listed by the maintainer" },
    tags: ["design", "accessibility"],
    categories: ["creative-tools", "testing-and-quality"],
  });
  const richB = listing("Beta", {
    provider: "Provider B",
    tags: ["design", "accessibility"],
    categories: ["creative-tools", "testing-and-quality"],
  });
  const omittedA = listing("Alpha");
  const omittedB = listing("Beta");
  const replay = createReplayFetch(
    {
      exchanges: [
        exchange(200, { results: [richB, richA] }),
        exchange(503, { error: "temporarily unavailable" }),
        exchange(200, { results: [omittedA, omittedB] }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = createConnector(replay);

  const first = await connector.search({ text: "fidelity", page: 1 });
  assert.equal(first.ok, true);
  const firstByName = byName(first.results);
  assert.deepEqual([...firstByName.keys()].sort(), ["Alpha", "Beta"]);
  assert.deepEqual(firstByName.get("Alpha").official, {
    basis: "listed by the maintainer",
  });
  assert.equal(firstByName.get("Alpha").provider, "Provider A");
  assert.equal(firstByName.get("Alpha").scores[0].value, 0);
  assert.deepEqual(firstByName.get("Alpha").tags, ["design", "accessibility"]);
  assert.deepEqual(firstByName.get("Alpha").categories, [
    "creative-tools",
    "testing-and-quality",
  ]);
  assert.equal(Object.hasOwn(firstByName.get("Beta"), "official"), false);
  assert.equal(firstByName.get("Beta").provider, "Provider B");
  assert.equal(firstByName.get("Beta").scores[0].value, 0);
  assert.deepEqual(firstByName.get("Beta").tags, ["design", "accessibility"]);
  assert.deepEqual(firstByName.get("Beta").categories, [
    "creative-tools",
    "testing-and-quality",
  ]);

  assert.deepEqual(await connector.search({ text: "fidelity", page: 1 }), {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });

  const second = await connector.search({ text: "fidelity", page: 1 });
  assert.equal(second.ok, true);
  const secondByName = byName(second.results);
  assert.deepEqual([...secondByName.keys()].sort(), ["Alpha", "Beta"]);
  for (const name of ["Alpha", "Beta"]) {
    const item = secondByName.get(name);
    assert.equal(item.scores[0].value, 0, `${name} keeps its zero score`);
    for (const field of optionalFields) {
      assert.equal(
        Object.hasOwn(item, field),
        false,
        `${name} omits ${field} when the replayed response omits it`,
      );
    }
  }
  assert.equal(replay.remainingCount, 0);
  assert.doesNotThrow(() => replay.assertComplete());
});
