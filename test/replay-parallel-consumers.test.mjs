import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const url = "https://example.com/search?q=shared";
const call = (fetch) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

const exchange = (id, status) => ({
  request: { method: "GET", url, auth: "none" },
  response: {
    status,
    headers: { "x-replay-id": id },
    body: { id },
  },
});

test("parallel replay consumers keep sequence state and response pairs independent", async () => {
  const fixture = deepFreeze({
    exchanges: [exchange("first", 201), exchange("second", 202)],
  });
  const first = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const second = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const reuse = createReplayFetch(fixture, { mode: "reuse" });

  assert.equal(first.remainingCount, 2);
  assert.deepEqual(first.remainingPositions, [1, 2]);
  assert.equal(second.remainingCount, 2);
  assert.deepEqual(second.remainingPositions, [1, 2]);
  assert.equal(reuse.remainingCount, undefined);
  assert.equal(reuse.assertComplete, undefined);

  const firstResponse = await call(first);
  assert.equal(firstResponse.status, 201);
  assert.equal(firstResponse.headers.get("x-replay-id"), "first");
  assert.equal(first.remainingCount, 1);
  assert.deepEqual(first.remainingPositions, [2]);
  assert.equal(second.remainingCount, 2);
  assert.deepEqual(second.remainingPositions, [1, 2]);
  assert.throws(first.assertComplete, /unused fixture positions: 2/);
  assert.throws(second.assertComplete, /unused fixture positions: 1, 2/);

  const secondResponse = await call(second);
  assert.equal(secondResponse.status, 201);
  assert.equal(secondResponse.headers.get("x-replay-id"), "first");
  assert.equal(second.remainingCount, 1);
  assert.deepEqual(second.remainingPositions, [2]);

  const reuseResponse = await call(reuse);
  assert.equal(reuseResponse.status, 201);
  assert.equal(reuseResponse.headers.get("x-replay-id"), "first");
  assert.equal(first.remainingCount, 1);
  assert.deepEqual(first.remainingPositions, [2]);
  assert.equal(second.remainingCount, 1);
  assert.deepEqual(second.remainingPositions, [2]);

  const firstLastResponse = await call(first);
  assert.equal(firstLastResponse.status, 202);
  assert.equal(firstLastResponse.headers.get("x-replay-id"), "second");
  assert.equal(first.remainingCount, 0);
  assert.deepEqual(first.remainingPositions, []);
  assert.doesNotThrow(() => first.assertComplete());

  await assert.rejects(call(first), UnexpectedRequestError);
  assert.equal(first.remainingCount, 0);
  assert.deepEqual(first.remainingPositions, []);
  assert.equal(second.remainingCount, 1);
  assert.deepEqual(second.remainingPositions, [2]);
  assert.throws(second.assertComplete, /unused fixture positions: 2/);

  const secondLastResponse = await call(second);
  assert.equal(secondLastResponse.status, 202);
  assert.equal(secondLastResponse.headers.get("x-replay-id"), "second");
  assert.equal(second.remainingCount, 0);
  assert.deepEqual(second.remainingPositions, []);
  assert.doesNotThrow(() => second.assertComplete());

  const reuseAgain = await call(reuse);
  assert.equal(reuseAgain.status, 201);
  assert.equal(reuseAgain.headers.get("x-replay-id"), "first");
  assert.equal(first.remainingCount, 0);
  assert.deepEqual(first.remainingPositions, []);
  assert.equal(second.remainingCount, 0);
  assert.deepEqual(second.remainingPositions, []);

  assert.deepEqual(JSON.parse(await firstResponse.text()), { id: "first" });
  assert.deepEqual(JSON.parse(await secondResponse.text()), { id: "first" });
  assert.deepEqual(JSON.parse(await firstLastResponse.text()), {
    id: "second",
  });
  assert.deepEqual(JSON.parse(await secondLastResponse.text()), {
    id: "second",
  });
  assert.deepEqual(JSON.parse(await reuseResponse.text()), { id: "first" });
  assert.deepEqual(JSON.parse(await reuseAgain.text()), { id: "first" });
});
