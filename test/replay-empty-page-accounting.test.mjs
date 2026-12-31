import assert from "node:assert/strict";
import test from "node:test";
import { checkReplayEmptyPageAccounting } from "../packages/connectors/src/replay-empty-page-accounting.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import {
  checkListing,
  UnexpectedRequestError,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";

const listing = (name) => ({
  source: "synthetic.example",
  name,
  listingUrl: `https://items.example.test/${name}`,
  scores: [{ label: "fit", value: 1 }],
});

function exchange(query, page, status, body) {
  const url = new URL("https://synthetic.example/search");
  url.searchParams.set("q", query);
  url.searchParams.set("page", String(page));
  return {
    request: { method: "GET", url: url.href, auth: "none" },
    response: { status, body },
  };
}

function connectorFor(fixture) {
  const ledger = createConnectorReplayRequestLedger(fixture);
  const connector = {
    source: "synthetic.example",
    async search(input) {
      const url = new URL("https://synthetic.example/search");
      url.searchParams.set("q", input.text);
      url.searchParams.set("page", String(input.page ?? 1));
      const response = await requestJson(ledger.fetch, url.href, {
        now: () => 1_700_000_000_000,
      });
      if (!response.ok) return response;
      if (
        !Array.isArray(response.body.items) ||
        typeof response.body.more !== "boolean"
      ) {
        return { ok: false, kind: "bad-response", message: "Invalid fixture." };
      }
      const results = [];
      let dropped = 0;
      for (const item of response.body.items) {
        const checked = checkListing(item);
        if (checked) results.push(checked);
        else dropped += 1;
      }
      return { ok: true, results, dropped, more: response.body.more };
    },
  };
  return { connector, ledger };
}

test("accounts for dropped continuation, empty final page, and failure after success", async () => {
  const fixture = {
    exchanges: [
      exchange("drop-then-list", 1, 200, {
        items: [{ name: "filtered" }],
        more: true,
      }),
      exchange("drop-then-list", 2, 200, {
        items: [listing("kept")],
        more: false,
      }),
      exchange("empty-final", 1, 200, { items: [], more: false }),
      exchange("success-then-failure", 1, 200, {
        items: [listing("first")],
        more: true,
      }),
      exchange("success-then-failure", 2, 503, { detail: "synthetic" }),
    ],
  };
  const { connector, ledger } = connectorFor(fixture);
  const cases = [
    {
      id: "fully-dropped-page-with-continuation",
      input: { text: "drop-then-list", page: 1 },
      expected: { outcome: "all-dropped", names: [], dropped: 1, more: true },
      expectedEmptyResult: "empty",
      candidates: [{ name: "filtered" }],
    },
    {
      id: "populated-page-after-drops",
      input: { text: "drop-then-list", page: 2 },
      expected: {
        outcome: "listings",
        names: ["kept"],
        dropped: 0,
        more: false,
      },
      expectedEmptyResult: "populated",
      candidates: [listing("kept")],
    },
    {
      id: "empty-final-page",
      input: { text: "empty-final", page: 1 },
      expected: { outcome: "empty", names: [], dropped: 0, more: false },
      expectedEmptyResult: "empty",
      candidates: [],
    },
    {
      id: "successful-page-before-failure",
      input: { text: "success-then-failure", page: 1 },
      expected: {
        outcome: "listings",
        names: ["first"],
        dropped: 0,
        more: true,
      },
      expectedEmptyResult: "populated",
      candidates: [listing("first")],
    },
    {
      id: "failure-after-success",
      input: { text: "success-then-failure", page: 2 },
      expected: { ok: false, outcome: "failure", failureKind: "offline" },
      expectedEmptyResult: { failure: "offline" },
      candidates: [],
    },
  ];
  const report = await checkReplayEmptyPageAccounting(
    connector.source,
    connector.search,
    cases,
  );

  assert.equal(report.ok, true);
  assert.equal(report.pages.length, 5);
  assert.deepEqual(report.emptyResults, { ok: true, failures: [] });
  assert.deepEqual(
    report.drops.map((item) => item.pages[0].outcome),
    ["all-dropped", "listings", "empty", "listings", "failure"],
  );
  assert.deepEqual(ledger.compare(), { equal: true });
});

test("detects when an all-dropped page loses its recorded continuation", async () => {
  const { connector } = connectorFor({
    exchanges: [
      exchange("truncated", 1, 200, {
        items: [{ name: "filtered" }],
        more: false,
      }),
      exchange("truncated", 2, 200, {
        items: [listing("unconsumed")],
        more: false,
      }),
    ],
  });
  const report = await checkReplayEmptyPageAccounting(
    connector.source,
    connector.search,
    [
      {
        id: "all-dropped-but-more-required",
        input: { text: "truncated", page: 1 },
        expected: { outcome: "all-dropped", names: [], dropped: 1, more: true },
        expectedEmptyResult: "empty",
        candidates: [{ name: "filtered" }],
      },
    ],
  );
  assert.equal(report.ok, false);
  assert.equal(
    report.pages[0].differences.some((item) => item.field === "more"),
    true,
  );
});

test("reports thrown searches and continues checking later pages", async () => {
  const calls = [];
  const report = await checkReplayEmptyPageAccounting(
    "synthetic.example",
    async (input) => {
      calls.push(input.text);
      if (input.text === "throws") throw new Error("synthetic failure");
      return { ok: true, results: [listing("later")], dropped: 0, more: false };
    },
    [
      {
        id: "thrown-page",
        input: { text: "throws" },
        expected: { ok: false, outcome: "failure", failureKind: "offline" },
        expectedEmptyResult: { failure: "offline" },
        candidates: [],
      },
      {
        id: "later-page",
        input: { text: "later" },
        expected: {
          outcome: "listings",
          names: ["later"],
          dropped: 0,
          more: false,
        },
        expectedEmptyResult: "populated",
        candidates: [listing("later")],
      },
    ],
  );

  assert.deepEqual(calls, ["throws", "later"]);
  assert.equal(report.pages.length, 2);
  assert.deepEqual(
    report.drops.map((item) => item.pages[0].outcome),
    ["failure", "listings"],
  );
  assert.equal(
    report.emptyResults.failures.some((item) => item.fixture === "later-page"),
    false,
  );
});

test("uses the invalid-result fallback for malformed successful pages", async () => {
  const calls = [];
  const report = await checkReplayEmptyPageAccounting(
    "synthetic.example",
    async (input) => {
      calls.push(input.text);
      if (input.text === "malformed") return { ok: true };
      return { ok: true, results: [listing("later")], dropped: 0, more: false };
    },
    [
      {
        id: "malformed-page",
        input: { text: "malformed" },
        expected: { outcome: "empty", names: [], dropped: 0, more: false },
        expectedEmptyResult: "empty",
        candidates: [{ invalid: true }],
      },
      {
        id: "later-page",
        input: { text: "later" },
        expected: {
          outcome: "listings",
          names: ["later"],
          dropped: 0,
          more: false,
        },
        expectedEmptyResult: "populated",
        candidates: [listing("later")],
      },
    ],
  );

  assert.deepEqual(calls, ["malformed", "later"]);
  assert.equal(report.pages.length, 2);
  assert.equal(report.drops[0].comparable, false);
  assert.equal(report.drops[0].pages[0].outcome, "failure");
  assert.equal(
    report.emptyResults.failures.some((item) => item.fixture === "later-page"),
    false,
  );
});

test("caches undefined results and continues checking later pages", async () => {
  const calls = [];
  const report = await checkReplayEmptyPageAccounting(
    "synthetic.example",
    async (input) => {
      calls.push(input.text);
      if (input.text === "undefined") return undefined;
      return { ok: true, results: [listing("later")], dropped: 0, more: false };
    },
    [
      {
        id: "undefined-page",
        input: { text: "undefined" },
        expected: { outcome: "empty", names: [], dropped: 0, more: false },
        expectedEmptyResult: "empty",
        candidates: [],
      },
      {
        id: "later-page",
        input: { text: "later" },
        expected: {
          outcome: "listings",
          names: ["later"],
          dropped: 0,
          more: false,
        },
        expectedEmptyResult: "populated",
        candidates: [listing("later")],
      },
    ],
  );

  assert.deepEqual(calls, ["undefined", "later"]);
  assert.equal(report.pages.length, 2);
  assert.equal(report.pages[0].cases[0].outcome, "invalid-result");
  assert.equal(report.pages[1].ok, true);
  assert.equal(report.emptyResults.failures[0].fixture, "undefined-page");
});

test("still propagates unexpected replay requests", async () => {
  await assert.rejects(
    checkReplayEmptyPageAccounting(
      "synthetic.example",
      async () => {
        throw new UnexpectedRequestError("unexpected request");
      },
      [
        {
          id: "unexpected-request",
          input: { text: "unexpected" },
          expected: { ok: false, outcome: "failure", failureKind: "offline" },
          expectedEmptyResult: { failure: "offline" },
          candidates: [],
        },
      ],
    ),
    UnexpectedRequestError,
  );
});
