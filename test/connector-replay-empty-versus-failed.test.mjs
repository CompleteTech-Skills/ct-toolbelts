import assert from "node:assert/strict";
import test from "node:test";
import { checkEmptyResultContract } from "../packages/connectors/src/empty-result-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";

const URL = "https://synthetic.example/search?q=sample";
const failureKinds = [
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
];

function fixture(name, status, body, { unreadable = false } = {}) {
  const response = unreadable ? { status, unreadable: true } : { status, body };
  const fetch = createReplayFetch({
    exchanges: [
      {
        purpose: name,
        request: { method: "GET", url: URL, auth: "none" },
        response,
      },
    ],
  });
  return {
    name,
    expected: name,
    async run() {
      const result = await requestJson(fetch, URL, {
        now: () => 0,
      });
      if (!result.ok) return result;
      if (
        typeof result.body !== "object" ||
        result.body === null ||
        !Array.isArray(result.body.results)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Unusable response",
        };
      }
      return {
        ok: true,
        results: result.body.results,
        more: false,
        dropped: 0,
      };
    },
  };
}

const goodFixtures = [
  fixture("empty", 200, { results: [] }),
  fixture("populated", 200, { results: [{ name: "synthetic" }] }),
  fixture("offline", 503, {}),
  fixture("limit-reached", 429, {}),
  fixture("sign-in-needed", 401, {}),
  fixture("bad-response", 200, { unexpected: [] }),
  fixture("unreadable", 200, undefined, { unreadable: true }),
  fixture("not-installed", 200, {}, { skipRequest: true }),
].map((item) => ({
  ...item,
  expected:
    item.name === "empty" || item.name === "populated"
      ? item.name
      : { failure: item.name === "unreadable" ? "bad-response" : item.name },
  ...(item.name === "not-installed"
    ? {
        run: async () => ({
          ok: false,
          kind: "not-installed",
          message: "Synthetic adapter unavailable",
        }),
      }
    : {}),
}));

test("replay contract distinguishes empty, populated, and every failure kind", async () => {
  const report = await checkEmptyResultContract(goodFixtures);
  assert.deepEqual(report, { ok: true, failures: [] });
  assert.deepEqual(failureKinds, [
    "offline",
    "limit-reached",
    "sign-in-needed",
    "bad-response",
    "not-installed",
  ]);
});

test("incorrect empty implementations are rejected with their fixture names", async () => {
  const broken = goodFixtures.map((item) => ({ ...item }));
  broken.find((item) => item.name === "empty").run = async () => ({
    ok: false,
    kind: "offline",
    message: "provider words do not matter",
  });
  broken.find((item) => item.name === "unreadable").run = async () => ({
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  const report = await checkEmptyResultContract(broken);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.failures.map(({ fixture }) => fixture),
    ["empty", "unreadable"],
  );
});

test("a thrown or missing result is reported against its fixture", async () => {
  for (const run of [
    async () => {
      throw new Error("synthetic");
    },
    async () => undefined,
  ]) {
    const report = await checkEmptyResultContract([
      { name: "unreadable body", expected: { failure: "bad-response" }, run },
    ]);
    assert.equal(report.ok, false);
    assert.equal(report.failures[0].fixture, "unreadable body");
  }
});
