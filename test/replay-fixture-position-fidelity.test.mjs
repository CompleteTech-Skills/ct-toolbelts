import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

const exchange = (url, status, body = { status }) => ({
  request: { method: "GET", url, auth: "none" },
  response: { status, body },
});

const tracked = (fixture) =>
  createReplayFetch(fixture, { mode: "sequential", trackCompletion: true });

test("sparse exchanges preserve one-based positions across leading, intermediate, and trailing gaps", async () => {
  const secondUrl = "https://example.com/items?pos=2";
  const fourthUrl = "https://example.com/items?pos=4";
  const exchanges = [];
  exchanges[1] = exchange(secondUrl, 202);
  exchanges[3] = exchange(fourthUrl, 204);
  exchanges.length = 5;

  const fetch = tracked({ exchanges });
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [2, 4]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 2, 4/);

  const first = await call(fetch, secondUrl);
  assert.equal(first.status, 202);
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [4]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 4/);

  const second = await call(fetch, fourthUrl);
  assert.equal(second.status, 204);
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.doesNotThrow(() => fetch.assertComplete());
});

test("reordered queries on sparse sequential replay keep original fixture positions", async () => {
  const pos2 = "https://example.com/page?n=2";
  const pos5 = "https://example.com/page?n=5";
  const pos6 = "https://example.com/page?n=6";
  const exchanges = [];
  exchanges[1] = exchange(pos2, 212);
  exchanges[4] = exchange(pos5, 215);
  exchanges[5] = exchange(pos6, 216);
  exchanges.length = 7;

  const fetch = tracked({ exchanges });
  assert.deepEqual(fetch.remainingPositions, [2, 5, 6]);
  assert.equal(fetch.remainingCount, 3);

  assert.equal((await call(fetch, pos5)).status, 215);
  assert.deepEqual(fetch.remainingPositions, [2, 6]);
  assert.equal(fetch.remainingCount, 2);

  assert.equal((await call(fetch, pos6)).status, 216);
  assert.deepEqual(fetch.remainingPositions, [2]);
  assert.equal(fetch.remainingCount, 1);
  assert.throws(fetch.assertComplete, /unused fixture positions: 2/);

  assert.equal((await call(fetch, pos2)).status, 212);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.equal(fetch.remainingCount, 0);
  assert.doesNotThrow(() => fetch.assertComplete());
});

test("nested sparse rows serialize exactly like the supplied array", async () => {
  const url = "https://example.com/listings?sparse=1";
  const rows = [];
  rows[1] = { id: "row-2" };
  rows[3] = { id: "row-4" };
  rows.length = 5;

  const nested = [];
  nested[2] = [{ label: "cell" }];
  nested.length = 4;

  const matrix = [];
  matrix[1] = nested;
  matrix.length = 3;

  const body = { rows, matrix };
  const expectedText = JSON.stringify(body);
  const fetch = createReplayFetch({
    exchanges: [exchange(url, 200, body)],
  });

  // Mutating the original sparse arrays after creation must not alter replay output.
  rows[0] = { id: "mutated" };
  nested[0] = [{ label: "mutated" }];

  const response = await call(fetch, url);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), expectedText);
  assert.deepEqual(JSON.parse(expectedText), {
    rows: [null, { id: "row-2" }, null, { id: "row-4" }, null],
    matrix: [null, [null, null, [{ label: "cell" }], null], null],
  });
});

test("two sequential consumers over a sparse fixture stay independent", async () => {
  const urlA = "https://example.com/seq?item=a";
  const urlB = "https://example.com/seq?item=b";
  const exchanges = [];
  exchanges[1] = exchange(urlA, 221, { item: "a" });
  exchanges[3] = exchange(urlB, 222, { item: "b" });
  exchanges.length = 5;

  const fixture = { exchanges };
  const consumerOne = tracked(fixture);
  const consumerTwo = tracked(fixture);

  // Fill a gap and mutate an exchange after both consumers snapshot the fixture.
  exchanges[0] = exchange("https://example.com/seq?item=injected", 200);
  exchanges[1].response.body.item = "changed";

  assert.equal((await call(consumerOne, urlA)).status, 221);
  assert.equal(consumerOne.remainingCount, 1);
  assert.deepEqual(consumerOne.remainingPositions, [4]);
  assert.equal(consumerTwo.remainingCount, 2);
  assert.deepEqual(consumerTwo.remainingPositions, [2, 4]);

  await assert.rejects(
    call(consumerOne, "https://example.com/seq?item=injected"),
    UnexpectedRequestError,
  );

  const resTwoA = await call(consumerTwo, urlA);
  assert.equal(resTwoA.status, 221);
  assert.deepEqual(JSON.parse(await resTwoA.text()), { item: "a" });

  assert.equal((await call(consumerTwo, urlB)).status, 222);
  assert.equal(consumerTwo.remainingCount, 0);
  assert.deepEqual(consumerTwo.remainingPositions, []);
  assert.doesNotThrow(() => consumerTwo.assertComplete());

  assert.equal(consumerOne.remainingCount, 1);
  assert.throws(consumerOne.assertComplete, /unused fixture positions: 4/);
  assert.equal((await call(consumerOne, urlB)).status, 222);
  assert.doesNotThrow(() => consumerOne.assertComplete());
});

test("missing exchanges never masquerade as successful responses", async () => {
  const emptySparse = tracked({ exchanges: new Array(3) });
  assert.equal(emptySparse.remainingCount, 0);
  assert.deepEqual(emptySparse.remainingPositions, []);
  assert.doesNotThrow(() => emptySparse.assertComplete());
  await assert.rejects(
    call(emptySparse, "https://example.com/anything"),
    UnexpectedRequestError,
  );

  const url = "https://example.com/only";
  const exchanges = [];
  exchanges[2] = exchange(url, 200, { ok: true });
  exchanges.length = 4;
  const fetch = tracked({ exchanges });
  assert.deepEqual(fetch.remainingPositions, [3]);

  await assert.rejects(
    call(fetch, "https://example.com/missing"),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [3]);

  assert.equal((await call(fetch, url)).status, 200);
  await assert.rejects(call(fetch, url), UnexpectedRequestError);
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
});

test("dense fixtures and reuse mode retain existing replay semantics", async () => {
  const url = "https://example.com/dense";
  const fixture = {
    exchanges: [
      exchange(url, 201, { step: 1, rows: ["x", "y"] }),
      exchange(url, 202, { step: 2, rows: ["z"] }),
    ],
  };

  const reuse = createReplayFetch(fixture);
  assert.equal(reuse.remainingCount, undefined);
  assert.equal(reuse.remainingPositions, undefined);
  assert.equal(reuse.assertComplete, undefined);
  assert.equal((await call(reuse, url)).status, 201);
  assert.equal((await call(reuse, url)).status, 201);

  const seq = tracked(fixture);
  assert.equal(seq.remainingCount, 2);
  assert.deepEqual(seq.remainingPositions, [1, 2]);
  const r1 = await call(seq, url);
  assert.equal(r1.status, 201);
  assert.equal(await r1.text(), JSON.stringify({ step: 1, rows: ["x", "y"] }));
  assert.equal(seq.remainingCount, 1);
  assert.deepEqual(seq.remainingPositions, [2]);
  const r2 = await call(seq, url);
  assert.equal(r2.status, 202);
  assert.equal(await r2.text(), JSON.stringify({ step: 2, rows: ["z"] }));
  assert.equal(seq.remainingCount, 0);
  assert.deepEqual(seq.remainingPositions, []);
  assert.doesNotThrow(() => seq.assertComplete());
});
