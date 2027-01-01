import assert from "node:assert/strict";
import test from "node:test";
import {
  requestJson,
  UnexpectedRequestError,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const query = "https://catalog.example.test/search?q=blue+sky&page=1";
const equivalent =
  "https://catalog.example.test/search?page=1&q=blue%20sky#retry";
const other = "https://catalog.example.test/search?q=amber&page=1";
const get = { method: "GET", headers: {}, redirect: "error" };
const now = () => 0;
const offline = {
  ok: false,
  kind: "offline",
  message: "The source could not be reached.",
};

function exchange(url, response) {
  return {
    request: { method: "GET", url, auth: "none" },
    response: { status: 200, ...response },
  };
}

function tracked(...exchanges) {
  return createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );
}

function assertRemaining(replay, positions) {
  assert.equal(replay.remainingCount, positions.length);
  assert.deepEqual(replay.remainingPositions, positions);
}

test("cancellation before dispatch leaves the first match available after another query", async () => {
  const replay = tracked(
    exchange(query, { rawText: " first\n" }),
    exchange(other, { body: { answer: "amber" } }),
    exchange(query, { body: { answer: "second" } }),
  );
  const signal = AbortSignal.abort();
  await assert.rejects(replay(equivalent, { ...get, signal }), {
    name: "AbortError",
  });
  assertRemaining(replay, [1, 2, 3]);

  assert.deepEqual(await requestJson(replay, other, { now }), {
    ok: true,
    body: { answer: "amber" },
  });
  assertRemaining(replay, [1, 3]);
  const first = await replay(equivalent, get);
  assert.equal(await first.text(), " first\n");
  assertRemaining(replay, [3]);
  assert.deepEqual(await requestJson(replay, query, { now }), {
    ok: true,
    body: { answer: "second" },
  });
  assertRemaining(replay, []);
  replay.assertComplete();
  await assert.rejects(
    requestJson(replay, query, { now }),
    UnexpectedRequestError,
  );
});

test("aborting a raw body leaves its exchange consumed and another body readable", async () => {
  const replay = tracked(
    exchange(query, { rawText: "interrupted" }),
    exchange(other, { rawText: "independent" }),
    exchange(query, { rawText: "retry" }),
  );
  const controller = new AbortController();
  const first = await replay(query, { ...get, signal: controller.signal });
  assertRemaining(replay, [2, 3]);
  const independent = await replay(other, get);
  assertRemaining(replay, [3]);

  controller.abort(new Error("cancel first body"));
  await assert.rejects(
    first.text(),
    (error) => error === controller.signal.reason,
  );
  assertRemaining(replay, [3]);
  assert.equal(await independent.text(), "independent");
  const retry = await replay(equivalent, get);
  assert.equal(await retry.text(), "retry");
  assertRemaining(replay, []);
  replay.assertComplete();
});

test("requestJson reports an interrupted 200 body as offline and a retry gets the next exchange", async () => {
  const replay = tracked(
    exchange(query, { body: { attempt: 1 } }),
    exchange(query, { body: { attempt: 2 } }),
  );
  const controller = new AbortController();
  const options = { now, signal: controller.signal };
  await assert.rejects(
    requestJson(replay, other, options),
    UnexpectedRequestError,
  );
  assertRemaining(replay, [1, 2]);

  const pending = requestJson(replay, query, options);
  // Replay dispatches synchronously. requestJson awaits the response before reading it.
  assertRemaining(replay, [2]);
  controller.abort();
  assert.deepEqual(await pending, offline);
  assertRemaining(replay, [2]);
  assert.deepEqual(await requestJson(replay, query, options), offline);
  assertRemaining(replay, [2]);
  assert.deepEqual(await requestJson(replay, query, { now }), {
    ok: true,
    body: { attempt: 2 },
  });
  replay.assertComplete();
});

test("reuse mode checks each request's signal independently", async () => {
  const replay = createReplayFetch(
    { exchanges: [exchange(query, { body: { saved: true } })] },
    { mode: "reuse" },
  );
  const controller = new AbortController();
  const init = { ...get, signal: controller.signal };
  const response = await replay(query, init);
  init.signal = new AbortController().signal;
  const independent = await replay(query, init);
  controller.abort();

  await assert.rejects(response.text(), { name: "AbortError" });
  await assert.rejects(replay(query, { ...get, signal: controller.signal }), {
    name: "AbortError",
  });
  assert.equal(await independent.text(), '{"saved":true}');
  assert.deepEqual(await requestJson(replay, query, { now }), {
    ok: true,
    body: { saved: true },
  });
});
