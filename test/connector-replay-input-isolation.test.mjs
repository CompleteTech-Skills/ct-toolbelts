import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseConnectorReplayInputIsolation } from "../packages/connectors/src/connector-replay-input-isolation.ts";

const endpoint = "https://catalog.example.test/search";
const listing = (name) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [],
});
const fixture = (params, body, status = 200) => ({
  exchanges: [
    {
      request: {
        method: "GET",
        url: `${endpoint}${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ""}`,
        auth: "none",
      },
      response: { status, body },
    },
  ],
});

function goodConnector(fetch) {
  return {
    async search(input) {
      const params = new URLSearchParams({ q: input.text });
      if (input.owner !== undefined) params.set("owner", input.owner);
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      if (input.page !== undefined) params.set("page", String(input.page));
      try {
        const response = await fetch(`${endpoint}?${params}`, {
          method: "GET",
          headers: {},
          redirect: "error",
        });
        const body = JSON.parse(await response.text());
        if (response.status >= 500)
          return { ok: false, kind: "offline", message: "offline" };
        return {
          ok: true,
          results: body.results,
          more: body.more,
          dropped: 0,
        };
      } catch (error) {
        if (error.name === "UnexpectedRequestError") throw error;
        return { ok: false, kind: "offline", message: "offline" };
      }
    },
  };
}

function statefulConnector(fetch) {
  let prior = {};
  return {
    async search(input) {
      Object.assign(prior, input);
      const params = new URLSearchParams({ q: prior.text });
      for (const key of ["owner", "limit", "page"])
        if (prior[key] !== undefined) params.set(key, String(prior[key]));
      const response = await fetch(`${endpoint}?${params}`, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      const body = JSON.parse(await response.text());
      return response.status >= 500
        ? { ok: false, kind: "offline", message: "offline" }
        : { ok: true, results: body.results, more: body.more, dropped: 0 };
    },
  };
}

test("well-behaved connector reuses frozen input and clears omitted search options", async () => {
  const first = { text: "tools", page: 1 };
  Object.freeze(first);
  const report = await diagnoseConnectorReplayInputIsolation(
    (fetch) => goodConnector(fetch),
    {
      repeated: {
        input: first,
        fixtures: [
          fixture(
            { q: "tools", page: "1" },
            { results: [listing("A")], more: false },
          ),
          fixture(
            { q: "tools", page: "1" },
            { results: [listing("A")], more: false },
          ),
        ],
      },
      sequence: {
        inputs: [
          { text: "tools", owner: "Acme", limit: 7, page: 3 },
          { text: "tools" },
        ],
        fixtures: [
          fixture(
            { q: "tools", owner: "Acme", limit: "7", page: "3" },
            { results: [listing("Restricted")], more: true },
          ),
          fixture(
            { q: "tools" },
            { results: [listing("Public")], more: false },
          ),
        ],
      },
    },
  );
  assert.equal(report.equal, true);
  assert.deepEqual(
    report.steps.map((step) => step.inputMutated),
    [false, false, false, false],
  );
});

test("reports inherited options and input mutation by call while a failure can recover", async () => {
  const repeated = Object.freeze({ text: "tools", page: 1 });
  const report = await diagnoseConnectorReplayInputIsolation(
    (fetch) => statefulConnector(fetch),
    {
      repeated: {
        input: repeated,
        fixtures: [
          fixture(
            { q: "tools", page: "1" },
            { results: [listing("A")], more: false },
          ),
          fixture(
            { q: "tools", page: "1" },
            { results: [listing("A")], more: false },
          ),
        ],
      },
      sequence: {
        inputs: [
          { text: "tools", owner: "Acme", limit: 7, page: 3 },
          { text: "tools" },
        ],
        fixtures: [
          fixture(
            { q: "tools", owner: "Acme", limit: "7", page: "3" },
            {},
            503,
          ),
          fixture(
            { q: "tools" },
            { results: [listing("Public")], more: false },
          ),
        ],
      },
    },
  );
  assert.equal(report.equal, false);
  assert.deepEqual(
    report.steps.map((step) => step.position),
    [1, 2, 1, 2],
  );
  assert.deepEqual(report.steps[3].inheritedOptions, [
    "limit",
    "owner",
    "page",
  ]);
  assert.equal(report.steps[3].requestMatched, false);
  assert.equal(report.steps[3].inputMutated, false);
  assert.equal(report.steps[3].resultMatchesIsolated, false);
  assert.equal(report.steps[2].result.ok, false);
  assert.equal(report.steps[3].result.ok, false);
});

test("detects a connector that attempts to mutate caller input", async () => {
  const input = { text: "tools", page: 1 };
  const report = await diagnoseConnectorReplayInputIsolation(
    (fetch) => ({
      async search(value) {
        value.owner = "Acme";
        return goodConnector(fetch).search(value);
      },
    }),
    {
      repeated: {
        input,
        fixtures: [
          fixture({ q: "tools", page: "1" }, { results: [], more: false }),
          fixture({ q: "tools", page: "1" }, { results: [], more: false }),
        ],
      },
      sequence: {
        inputs: [{ text: "tools" }, { text: "tools" }],
        fixtures: [
          fixture({ q: "tools" }, { results: [], more: false }),
          fixture({ q: "tools" }, { results: [], more: false }),
        ],
      },
    },
  );
  assert.equal(report.steps[0].inputMutated, true);
  assert.equal(report.steps[1].inputMutated, false);
});
