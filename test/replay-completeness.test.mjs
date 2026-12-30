import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });
const exchange = (url, status) => ({
  request: { method: "GET", url, auth: "none" },
  response: { status, body: { status } },
});
const tracked = (fixture) =>
  createReplayFetch(fixture, { mode: "sequential", trackCompletion: true });

test("tracked sequential replay consumes repeated identical requests in order", async () => {
  const url = "https://example.com/search?q=repeat";
  const fetch = tracked({
    exchanges: [exchange(url, 201), exchange(url, 202)],
  });
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [1, 2]);
  assert.equal((await call(fetch, url)).status, 201);
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [2]);
  assert.equal((await call(fetch, url)).status, 202);
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.doesNotThrow(() => fetch.assertComplete());
  await assert.rejects(call(fetch, url), UnexpectedRequestError);
});

test("tracked sequential replay handles distinct requests out of fixture order", async () => {
  const a = "https://example.com/items?page=1";
  const b = "https://example.com/items?page=2";
  const fetch = tracked({ exchanges: [exchange(a, 210), exchange(b, 220)] });
  assert.equal((await call(fetch, b)).status, 220);
  assert.deepEqual(fetch.remainingPositions, [1]);
  assert.equal((await call(fetch, a)).status, 210);
  assert.doesNotThrow(() => fetch.assertComplete());
});

test("unexpected requests do not consume exchanges and completion names unused positions only", async () => {
  const known = "https://example.com/search?q=known";
  const fetch = tracked({
    exchanges: [exchange(known, 230), exchange(known, 231)],
  });
  await assert.rejects(
    call(fetch, "https://example.com/search?q=unknown"),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [1, 2]);
  await call(fetch, known);
  assert.equal(fetch.remainingCount, 1);
  assert.throws(fetch.assertComplete, /unused fixture positions: 2/);
});

test("an unused final page is reported and replay instances remain independent", async () => {
  const firstUrl = "https://example.com/list?page=1";
  const finalUrl = "https://example.com/list?page=2";
  const fixture = {
    exchanges: [exchange(firstUrl, 240), exchange(finalUrl, 250)],
  };
  const first = tracked(fixture);
  const second = tracked(fixture);
  await call(first, firstUrl);
  assert.equal(first.remainingCount, 1);
  assert.deepEqual(first.remainingPositions, [2]);
  assert.throws(first.assertComplete, /unused fixture positions: 2/);
  assert.equal(second.remainingCount, 2);
  await call(second, firstUrl);
  await call(second, finalUrl);
  assert.doesNotThrow(() => second.assertComplete());
});

test("default and explicit reuse fetches remain reusable and have no completion state", async () => {
  const url = "https://example.com/search?q=reusable";
  const fixture = { exchanges: [exchange(url, 260), exchange(url, 261)] };
  for (const fetch of [
    createReplayFetch(fixture),
    createReplayFetch(fixture, { mode: "reuse" }),
  ]) {
    assert.equal((await call(fetch, url)).status, 260);
    assert.equal((await call(fetch, url)).status, 260);
    assert.equal(fetch.remainingCount, undefined);
    assert.equal(fetch.assertComplete, undefined);
  }
});
