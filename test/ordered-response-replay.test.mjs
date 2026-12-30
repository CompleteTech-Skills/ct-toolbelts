import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

const makeExchange = (url, status, body) => ({
  request: { method: "GET", url, auth: "none" },
  response: { status, body },
});

test("default and explicit reuse modes always return the first matching exchange", async () => {
  const url = "https://example.com/search?q=alpha";
  const fixture = deepFreeze({
    exchanges: [
      makeExchange(url, 503, { error: "temporary" }),
      makeExchange(url, 200, { ok: true }),
    ],
  });
  for (const fetch of [
    createReplayFetch(fixture),
    createReplayFetch(fixture, { mode: "reuse" }),
  ]) {
    const first = await call(fetch, url);
    const second = await call(fetch, url);
    assert.equal(first.status, 503);
    assert.equal(second.status, 503);
    assert.deepEqual(JSON.parse(await first.text()), { error: "temporary" });
    assert.deepEqual(JSON.parse(await second.text()), { error: "temporary" });
  }
});

test("sequential mode replays repeated identical URLs in order and reports exhaustion", async () => {
  const url = "https://example.com/search?q=retry";
  const fixture = deepFreeze({
    exchanges: [
      makeExchange(url, 503, { attempt: 1 }),
      makeExchange(url, 200, { attempt: 2 }),
    ],
  });
  const fetch = createReplayFetch(fixture, { mode: "sequential" });

  const first = await call(fetch, url);
  assert.equal(first.status, 503);
  assert.deepEqual(JSON.parse(await first.text()), { attempt: 1 });

  const second = await call(fetch, url);
  assert.equal(second.status, 200);
  assert.deepEqual(JSON.parse(await second.text()), { attempt: 2 });

  await assert.rejects(call(fetch, url), UnexpectedRequestError);
});

test("sequential mode consumes interleaved requests independently", async () => {
  const urlA = "https://example.com/search?q=alpha";
  const urlB = "https://example.com/search?q=beta";
  const fixture = deepFreeze({
    exchanges: [
      makeExchange(urlA, 503, { id: "a1" }),
      makeExchange(urlB, 200, { id: "b1" }),
      makeExchange(urlA, 200, { id: "a2" }),
      makeExchange(urlB, 201, { id: "b2" }),
    ],
  });
  const fetch = createReplayFetch(fixture, { mode: "sequential" });

  const a1 = await call(fetch, urlA);
  const b1 = await call(fetch, urlB);
  const a2 = await call(fetch, urlA);
  const b2 = await call(fetch, urlB);

  assert.equal(a1.status, 503);
  assert.deepEqual(JSON.parse(await a1.text()), { id: "a1" });
  assert.equal(b1.status, 200);
  assert.deepEqual(JSON.parse(await b1.text()), { id: "b1" });
  assert.equal(a2.status, 200);
  assert.deepEqual(JSON.parse(await a2.text()), { id: "a2" });
  assert.equal(b2.status, 201);
  assert.deepEqual(JSON.parse(await b2.text()), { id: "b2" });

  await assert.rejects(call(fetch, urlA), UnexpectedRequestError);
  await assert.rejects(call(fetch, urlB), UnexpectedRequestError);
});

test("sequential mode matches reordered query parameter names", async () => {
  const fixture = deepFreeze({
    exchanges: [
      makeExchange("https://example.com/items?page=1&q=tool&sort=asc", 503, {
        attempt: 1,
      }),
      makeExchange("https://example.com/items?sort=asc&q=tool&page=1", 200, {
        attempt: 2,
      }),
    ],
  });
  const fetch = createReplayFetch(fixture, { mode: "sequential" });

  const first = await call(
    fetch,
    "https://example.com/items?q=tool&sort=asc&page=1",
  );
  const second = await call(
    fetch,
    "https://example.com/items?page=1&sort=asc&q=tool",
  );
  assert.equal(first.status, 503);
  assert.equal(second.status, 200);
  await assert.rejects(
    call(fetch, "https://example.com/items?sort=asc&page=1&q=tool"),
    UnexpectedRequestError,
  );
});

test("sequential mode rejects an unmatched call without consuming other exchanges", async () => {
  const url = "https://example.com/search?q=known";
  const fixture = deepFreeze({
    exchanges: [
      makeExchange(url, 503, { attempt: 1 }),
      makeExchange(url, 200, { attempt: 2 }),
    ],
  });
  const fetch = createReplayFetch(fixture, { mode: "sequential" });

  await assert.rejects(
    call(fetch, "https://example.com/search?q=unknown"),
    UnexpectedRequestError,
  );

  assert.equal((await call(fetch, url)).status, 503);
  assert.equal((await call(fetch, url)).status, 200);
  await assert.rejects(call(fetch, url), UnexpectedRequestError);
});

test("two sequential instances from the same frozen fixture stay isolated", async () => {
  const url = "https://example.com/search?q=shared";
  const fixture = deepFreeze({
    exchanges: [
      makeExchange(url, 503, { attempt: 1 }),
      makeExchange(url, 200, { attempt: 2 }),
    ],
  });
  const firstInstance = createReplayFetch(fixture, { mode: "sequential" });
  const secondInstance = createReplayFetch(fixture, { mode: "sequential" });

  assert.equal((await call(firstInstance, url)).status, 503);
  assert.equal((await call(firstInstance, url)).status, 200);
  await assert.rejects(call(firstInstance, url), UnexpectedRequestError);

  assert.equal((await call(secondInstance, url)).status, 503);
  assert.equal((await call(secondInstance, url)).status, 200);
  await assert.rejects(call(secondInstance, url), UnexpectedRequestError);
});

test("concurrent calls in sequential mode consume distinct exchanges", async () => {
  const url = "https://example.com/search?q=concurrent";
  const fixture = deepFreeze({
    exchanges: [
      makeExchange(url, 503, { attempt: 1 }),
      makeExchange(url, 200, { attempt: 2 }),
    ],
  });
  const fetch = createReplayFetch(fixture, { mode: "sequential" });

  const [first, second] = await Promise.all([
    call(fetch, url),
    call(fetch, url),
  ]);
  assert.equal(first.status, 503);
  assert.equal(second.status, 200);
  await assert.rejects(call(fetch, url), UnexpectedRequestError);
});

test("unknown replay mode is rejected", () => {
  assert.throws(
    () => createReplayFetch({ exchanges: [] }, { mode: "other" }),
    RangeError,
  );
});
