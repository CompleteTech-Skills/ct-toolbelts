import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const url = "https://example.invalid/raw-response";
const options = { now: () => 0 };
const byteLimit = 2 * 1024 * 1024;

const exchange = (response) => ({
  request: { method: "GET", url, auth: "none" },
  response,
});

test("requestJson preserves raw replay text and recovers on the next exchange", async () => {
  const exactLimit = `"${"é".repeat((byteLimit - 2) / 2)}"`;
  const overLimit = `${exactLimit}é`;
  assert.equal(new TextEncoder().encode(exactLimit).byteLength, byteLimit);
  assert.equal(new TextEncoder().encode(overLimit).byteLength, byteLimit + 2);

  const fixture = {
    exchanges: [
      exchange({
        status: 200,
        headers: { "x-case": "truncated" },
        rawText: '{"value":',
      }),
      exchange({ status: 200, body: { recovered: "truncated" } }),
      exchange({ status: 200, rawText: "literal response text" }),
      exchange({ status: 200, body: { recovered: "literal" } }),
      exchange({ status: 200, rawText: " \n\t " }),
      exchange({ status: 200, body: { recovered: "whitespace" } }),
      exchange({
        status: 201,
        headers: { "x-case": "exact" },
        rawText: exactLimit,
      }),
      exchange({ status: 200, rawText: overLimit }),
      exchange({ status: 200, body: { recovered: "oversized" } }),
    ],
  };
  const replay = createReplayFetch(fixture, { mode: "sequential" });

  for (const expected of ["truncated", "literal", "whitespace"]) {
    const failed = await requestJson(replay, url, options);
    assert.deepEqual(failed, {
      ok: false,
      kind: "bad-response",
      message: "The source returned an invalid response.",
    });
    assert.deepEqual(await requestJson(replay, url, options), {
      ok: true,
      body: { recovered: expected },
    });
  }

  assert.deepEqual(await requestJson(replay, url, options), {
    ok: true,
    body: "é".repeat((byteLimit - 2) / 2),
  });
  assert.deepEqual(await requestJson(replay, url, options), {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
  assert.deepEqual(await requestJson(replay, url, options), {
    ok: true,
    body: { recovered: "oversized" },
  });
});

test("raw text retains status and headers while JSON and empty bodies keep their representation", async () => {
  const replay = createReplayFetch(
    {
      exchanges: [
        exchange({
          status: 202,
          headers: { "content-type": "text/plain" },
          rawText: "plain",
        }),
        exchange({ status: 200, body: "ordinary JSON string" }),
        exchange({ status: 204 }),
      ],
    },
    { mode: "sequential" },
  );

  const raw = await replay(url, {
    method: "GET",
    headers: {},
    redirect: "error",
  });
  assert.equal(raw.status, 202);
  assert.equal(raw.headers.get("content-type"), "text/plain");
  assert.equal(await raw.text(), "plain");
  assert.equal(
    await (
      await replay(url, { method: "GET", headers: {}, redirect: "error" })
    ).text(),
    '"ordinary JSON string"',
  );
  assert.equal(
    await (
      await replay(url, { method: "GET", headers: {}, redirect: "error" })
    ).text(),
    "",
  );
});

test("conflicting or invalid raw text is rejected without consuming the exchange", async () => {
  for (const badResponse of [
    { status: 200, body: { saved: true }, rawText: "{}" },
    { status: 200, rawText: null },
    { status: 200, rawText: 1 },
  ]) {
    const replay = createReplayFetch(
      {
        exchanges: [
          exchange(badResponse),
          exchange({ status: 200, rawText: "{}" }),
        ],
      },
      { mode: "sequential" },
    );
    const call = () =>
      replay(url, { method: "GET", headers: {}, redirect: "error" });
    await assert.rejects(call(), UnexpectedRequestError);
    await assert.rejects(call(), UnexpectedRequestError);
  }
});
