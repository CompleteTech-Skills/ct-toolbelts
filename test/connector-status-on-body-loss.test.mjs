import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";

const URL = "https://synthetic.example/search";
const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);

function response(status, { retryAfter, body = "", unreadable = false } = {}) {
  let reads = 0;
  return {
    value: {
      status,
      headers: {
        get(name) {
          return name.toLowerCase() === "retry-after"
            ? (retryAfter ?? null)
            : null;
        },
      },
      async text() {
        reads += 1;
        if (unreadable) throw new Error("body stream interrupted");
        return body;
      },
    },
    reads: () => reads,
  };
}

async function run(status, options, requestOptions = {}) {
  const fixture = response(status, options);
  let requests = 0;
  const result = await requestJson(
    async (url) => {
      requests += 1;
      assert.equal(url, URL);
      return fixture.value;
    },
    URL,
    { now: () => NOW, ...requestOptions },
  );
  assert.equal(requests, 1);
  assert.equal(fixture.reads(), 1);
  return result;
}

test("unreadable and empty 429 bodies preserve status and retry metadata", async () => {
  for (const [retryAfter, unreadable, retryAt] of [
    ["30", true, NOW + 30_000],
    ["Thu, 01 Jan 2026 00:01:00 GMT", true, NOW + 60_000],
    [undefined, true, undefined],
    ["30", false, NOW + 30_000],
  ]) {
    const result = await run(429, { retryAfter, unreadable });
    assert.deepEqual(result, {
      ok: false,
      kind: "limit-reached",
      message: "The source rate limit was reached.",
      ...(retryAt === undefined ? {} : { retryAt }),
    });
  }
});

test("unreadable server failure remains offline", async () => {
  assert.deepEqual(await run(503, { unreadable: true }), {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
});

test("interrupted successful JSON is a bad response", async () => {
  assert.deepEqual(await run(200, { unreadable: true }), {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
});

test("readable body limit codes retain their existing classification", async () => {
  assert.deepEqual(
    await run(
      400,
      { body: '{"error":{"code":"SLOW"}}' },
      {
        limitCodes: ["SLOW"],
      },
    ),
    {
      ok: false,
      kind: "limit-reached",
      message: "The source rate limit was reached.",
    },
  );
});
