import assert from "node:assert/strict";
import test from "node:test";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";

const request = (page, options = {}) => {
  const url = new URL("https://catalog.example.test/search");
  url.searchParams.set("q", "widgets");
  url.searchParams.set("limit", "10");
  if (page !== 1) url.searchParams.set("page", String(page));
  if (options.owner) url.searchParams.set("owner", options.owner);
  return { method: "GET", url: url.href, auth: "none" };
};

const exchange = (page, answer, options = {}) => ({
  request: request(page, options),
  response: { status: 200, body: { answer } },
});

const call = (fetch, page, options = {}) => {
  const url = new URL(request(page, options).url);
  return fetch(url.href, { method: "GET", headers: {}, redirect: "error" });
};

test("reports repeated requests in order with fixture positions and safe dimensions", async () => {
  const ledger = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(1, "first"),
      exchange(1, "second"),
      exchange(2, "third"),
    ],
  });
  const first = await call(ledger.fetch, 1);
  const second = await call(ledger.fetch, 1);
  const third = await call(ledger.fetch, 2);

  assert.deepEqual(
    await Promise.all(
      [first, second, third].map((response) => response.text()),
    ),
    [
      JSON.stringify({ answer: "first" }),
      JSON.stringify({ answer: "second" }),
      JSON.stringify({ answer: "third" }),
    ],
  );
  assert.deepEqual(ledger.compare(), { equal: true });
});

test("identifies the first changed search dimensions and request position", async () => {
  const ledger = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(1, "one"),
      exchange(2, "two", { owner: "sample-owner" }),
    ],
  });
  await call(ledger.fetch, 1);
  await assert.rejects(
    call(ledger.fetch, 3, { owner: "other-owner" }),
    UnexpectedRequestError,
  );

  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["owner", "page"],
    },
  });
});

test("reports an incorrect page and changed limit as search dimensions", async () => {
  const pageLedger = createConnectorReplayRequestLedger({
    exchanges: [exchange(1, "one"), exchange(2, "two")],
  });
  await call(pageLedger.fetch, 1);
  await assert.rejects(call(pageLedger.fetch, 3), UnexpectedRequestError);
  assert.deepEqual(pageLedger.compare(), {
    equal: false,
    difference: { position: 2, kind: "request-mismatch", dimensions: ["page"] },
  });

  const limitLedger = createConnectorReplayRequestLedger({
    exchanges: [exchange(1, "one")],
  });
  const changedLimit = new URL(request(1).url);
  changedLimit.searchParams.set("limit", "20");
  await assert.rejects(
    limitLedger.fetch(changedLimit.href, {
      method: "GET",
      headers: {},
      redirect: "error",
    }),
    UnexpectedRequestError,
  );
  assert.deepEqual(limitLedger.compare(), {
    equal: false,
    difference: {
      position: 1,
      kind: "request-mismatch",
      dimensions: ["limit"],
    },
  });
});

test("distinguishes an extra call from unused fixture responses", async () => {
  const extra = createConnectorReplayRequestLedger({
    exchanges: [exchange(1, "one")],
  });
  await call(extra.fetch, 1);
  await assert.rejects(call(extra.fetch, 1), UnexpectedRequestError);
  assert.deepEqual(extra.compare(), {
    equal: false,
    difference: { position: 2, kind: "extra-call", dimensions: [] },
  });

  const unused = createConnectorReplayRequestLedger({
    exchanges: [exchange(1, "one"), exchange(2, "two")],
  });
  await call(unused.fetch, 1);
  assert.deepEqual(unused.compare(), {
    equal: false,
    difference: { position: 2, kind: "unused-response", dimensions: [] },
  });
});

test("keeps an early source failure intact while reporting unused later responses", async () => {
  const ledger = createConnectorReplayRequestLedger({
    exchanges: [
      {
        request: request(1),
        response: { status: 503, body: { error: "synthetic" } },
      },
      exchange(2, "unused"),
    ],
  });
  const response = await call(ledger.fetch, 1);
  const sourceFailure =
    response.status >= 500
      ? { ok: false, kind: "offline", message: "synthetic failure" }
      : { ok: true };

  assert.deepEqual(sourceFailure, {
    ok: false,
    kind: "offline",
    message: "synthetic failure",
  });
  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: { position: 2, kind: "unused-response", dimensions: [] },
  });
});

test("independent runs using one fixture have independent ledgers", async () => {
  const fixture = { exchanges: [exchange(1, "first"), exchange(2, "second")] };
  const first = createConnectorReplayRequestLedger(fixture);
  const second = createConnectorReplayRequestLedger(fixture);
  await call(first.fetch, 1);
  await call(first.fetch, 2);
  await call(second.fetch, 1);

  assert.deepEqual(first.compare(), { equal: true });
  assert.deepEqual(second.compare(), {
    equal: false,
    difference: { position: 2, kind: "unused-response", dimensions: [] },
  });
});
