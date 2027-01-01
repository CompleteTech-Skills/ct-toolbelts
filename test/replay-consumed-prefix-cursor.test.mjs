import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const makeExchange = (url, status, extra = {}) => ({
  request: {
    method: "GET",
    url,
    auth: "none",
    ...(extra.requestHeaders ? { headers: extra.requestHeaders } : {}),
  },
  response:
    "response" in extra
      ? extra.response
      : {
          status,
          body: "body" in extra ? extra.body : { status },
        },
});

const tracked = (fixture) =>
  createReplayFetch(fixture, { mode: "sequential", trackCompletion: true });

const send = (fetch, url, headers = {}) =>
  fetch(url, { method: "GET", headers, redirect: "error" });

function countingHeaders(acceptValue) {
  let inspections = 0;
  const headers = {};
  Object.defineProperty(headers, "accept", {
    enumerable: true,
    get() {
      inspections += 1;
      return acceptValue;
    },
  });
  return {
    headers,
    get count() {
      return inspections;
    },
  };
}

test("long identical sequential requests make amortized O(1) bucket progress", async () => {
  const url = "https://example.invalid/feed?page=1";
  const count = 400;
  const exchanges = Array.from({ length: count }, (_, index) =>
    makeExchange(url, 200, {
      requestHeaders: { accept: "application/json" },
      body: { seq: index + 1 },
    }),
  );

  const replay = tracked({ exchanges });
  const probe = countingHeaders("application/json");
  let setHasCalls = 0;
  let flatMapCalls = 0;
  const originalSetHas = Set.prototype.has;
  const originalFlatMap = Array.prototype.flatMap;
  Set.prototype.has = function (...args) {
    setHasCalls += 1;
    return originalSetHas.apply(this, args);
  };
  Array.prototype.flatMap = function (...args) {
    flatMapCalls += 1;
    return originalFlatMap.apply(this, args);
  };
  try {
    assert.equal(replay.remainingCount, count);
    for (let i = 0; i < count; i += 1) {
      const response = await send(replay, url, probe.headers);
      assert.equal(response.status, 200);
      assert.deepEqual(JSON.parse(await response.text()), { seq: i + 1 });
      assert.equal(replay.remainingCount, count - i - 1);
    }

    // Cursor skips consumed prefix so bucket checks stay linear (not O(n^2)).
    assert.equal(probe.count, count);
    assert.ok(
      setHasCalls <= count * 2,
      `expected amortized O(1) Set.has calls, got ${setHasCalls} for ${count} requests`,
    );
    // remainingCount tracks outstanding exchanges without rebuilding remainingPositions.
    assert.equal(flatMapCalls, 0);
    assert.equal(replay.remainingCount, 0);
    assert.doesNotThrow(() => replay.assertComplete());
    assert.equal(flatMapCalls, 0);

    // Exhausted bucket fails immediately without scanning earlier entries.
    const beforeExhausted = probe.count;
    const hasBeforeExhausted = setHasCalls;
    await assert.rejects(
      send(replay, url, probe.headers),
      UnexpectedRequestError,
    );
    assert.equal(probe.count, beforeExhausted);
    assert.equal(setHasCalls, hasBeforeExhausted);
    assert.equal(replay.remainingCount, 0);
  } finally {
    Set.prototype.has = originalSetHas;
    Array.prototype.flatMap = originalFlatMap;
  }

  assert.deepEqual(replay.remainingPositions, []);
});

test("interleaved Accept headers keep earlier unmatched requests eligible", async () => {
  const url = "https://example.invalid/resource";
  const jsonAccept = { accept: "application/json" };
  const textAccept = { accept: "text/plain" };
  const fixture = {
    exchanges: [
      makeExchange(url, 200, {
        requestHeaders: jsonAccept,
        body: { kind: "json", pos: 1 },
      }),
      makeExchange(url, 200, {
        requestHeaders: textAccept,
        body: { kind: "text", pos: 2 },
      }),
      makeExchange(url, 200, {
        requestHeaders: jsonAccept,
        body: { kind: "json", pos: 3 },
      }),
      makeExchange(url, 200, {
        requestHeaders: textAccept,
        body: { kind: "text", pos: 4 },
      }),
    ],
  };

  const replay = tracked(fixture);
  assert.equal(replay.remainingCount, 4);
  assert.deepEqual(replay.remainingPositions, [1, 2, 3, 4]);

  // Match position 2 while leaving position 1 eligible.
  const r2 = await send(replay, url, textAccept);
  assert.deepEqual(JSON.parse(await r2.text()), { kind: "text", pos: 2 });
  assert.equal(replay.remainingCount, 3);
  assert.deepEqual(replay.remainingPositions, [1, 3, 4]);
  assert.throws(
    () => replay.assertComplete(),
    (error) =>
      error instanceof Error &&
      error.message === "Replay has unused fixture positions: 1, 3, 4.",
  );

  // Match position 4 while positions 1 and 3 remain eligible.
  const r4 = await send(replay, url, textAccept);
  assert.deepEqual(JSON.parse(await r4.text()), { kind: "text", pos: 4 });
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [1, 3]);

  // Third text request cannot match and leaves remaining queue intact.
  await assert.rejects(send(replay, url, textAccept), UnexpectedRequestError);
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [1, 3]);

  // Match earlier unmatched positions 1 and 3 in order.
  const r1 = await send(replay, url, jsonAccept);
  assert.deepEqual(JSON.parse(await r1.text()), { kind: "json", pos: 1 });
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [3]);

  const r3 = await send(replay, url, jsonAccept);
  assert.deepEqual(JSON.parse(await r3.text()), { kind: "json", pos: 3 });
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());

  await assert.rejects(send(replay, url, jsonAccept), UnexpectedRequestError);
});

test("repeated URLs with reordered query parameters share a bucket cursor", async () => {
  const urlAB = "https://example.invalid/search?a=1&b=2";
  const urlBA = "https://example.invalid/search?b=2&a=1";
  const urlDupA = "https://example.invalid/search?a=1&b=2&a=3";
  const urlDupB = "https://example.invalid/search?b=2&a=1&a=3";

  const exchanges = [
    makeExchange(urlAB, 200, { body: { step: 1 } }),
    makeExchange(urlBA, 200, { body: { step: 2 } }),
    makeExchange(urlDupA, 200, { body: { step: 3 } }),
    makeExchange(urlAB, 200, { body: { step: 4 } }),
  ];

  const replay = tracked({ exchanges });
  assert.equal(replay.remainingCount, 4);
  assert.deepEqual(replay.remainingPositions, [1, 2, 3, 4]);

  assert.deepEqual(JSON.parse(await (await send(replay, urlBA)).text()), {
    step: 1,
  });
  assert.equal(replay.remainingCount, 3);
  assert.deepEqual(replay.remainingPositions, [2, 3, 4]);

  assert.deepEqual(JSON.parse(await (await send(replay, urlDupB)).text()), {
    step: 3,
  });
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [2, 4]);

  assert.deepEqual(JSON.parse(await (await send(replay, urlAB)).text()), {
    step: 2,
  });
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [4]);

  assert.throws(
    () => replay.assertComplete(),
    (error) =>
      error instanceof Error &&
      error.message === "Replay has unused fixture positions: 4.",
  );

  assert.deepEqual(JSON.parse(await (await send(replay, urlBA)).text()), {
    step: 4,
  });
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());

  await assert.rejects(send(replay, urlAB), UnexpectedRequestError);
});

test("sparse holes and non-GET or invalid URL entries preserve one-based positions", async () => {
  const url = "https://example.invalid/sparse";
  const exchanges = [];
  exchanges[1] = makeExchange(url, 200, { body: { pos: 2 } });
  exchanges[3] = {
    request: { method: "POST", url, auth: "none" },
    response: { status: 200, body: { ignored: true } },
  };
  exchanges[4] = makeExchange("not-a-valid-url", 200, { body: { bad: true } });
  exchanges[6] = makeExchange(url, 200, { body: { pos: 7 } });
  exchanges.length = 8;

  const replay = tracked({ exchanges });
  assert.equal(replay.remainingCount, 4);
  assert.deepEqual(replay.remainingPositions, [2, 4, 5, 7]);
  assert.throws(
    () => replay.assertComplete(),
    (error) =>
      error instanceof Error &&
      error.message === "Replay has unused fixture positions: 2, 4, 5, 7.",
  );

  assert.deepEqual(JSON.parse(await (await send(replay, url)).text()), {
    pos: 2,
  });
  assert.equal(replay.remainingCount, 3);
  assert.deepEqual(replay.remainingPositions, [4, 5, 7]);

  assert.deepEqual(JSON.parse(await (await send(replay, url)).text()), {
    pos: 7,
  });
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [4, 5]);
  assert.throws(
    () => replay.assertComplete(),
    (error) =>
      error instanceof Error &&
      error.message === "Replay has unused fixture positions: 4, 5.",
  );

  await assert.rejects(send(replay, url), UnexpectedRequestError);
});

test("malformed responses do not advance the cursor or decrement remainingCount", async () => {
  const url = "https://example.invalid/malformed";
  for (const badResponse of [
    null,
    {},
    { status: 200, body: { ok: true }, rawText: "{}" },
    { status: 200, rawText: 42 },
  ]) {
    const replay = tracked({
      exchanges: [
        makeExchange(url, 200, { response: badResponse }),
        makeExchange(url, 200, { body: { ok: true } }),
      ],
    });
    assert.equal(replay.remainingCount, 2);
    assert.deepEqual(replay.remainingPositions, [1, 2]);

    await assert.rejects(send(replay, url), UnexpectedRequestError);
    assert.equal(replay.remainingCount, 2);
    assert.deepEqual(replay.remainingPositions, [1, 2]);

    await assert.rejects(send(replay, url), UnexpectedRequestError);
    assert.equal(replay.remainingCount, 2);
    assert.deepEqual(replay.remainingPositions, [1, 2]);
    assert.throws(
      () => replay.assertComplete(),
      (error) =>
        error instanceof Error &&
        error.message === "Replay has unused fixture positions: 1, 2.",
    );
  }
});

test("concurrent sequential requests consume distinct exchanges once", async () => {
  const url = "https://example.invalid/concurrent";
  const exchanges = [
    makeExchange(url, 200, { body: { pos: 1 } }),
    makeExchange(url, 200, { body: { pos: 2 } }),
    makeExchange(url, 200, { body: { pos: 3 } }),
  ];

  const replay = tracked({ exchanges });
  const results = await Promise.all([
    send(replay, url),
    send(replay, url),
    send(replay, url),
  ]);
  const bodies = await Promise.all(
    results.map(async (res) => JSON.parse(await res.text())),
  );
  assert.deepEqual(bodies, [{ pos: 1 }, { pos: 2 }, { pos: 3 }]);
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());
});

test("reusable mode stays independent of sequential replay state", async () => {
  const url = "https://example.invalid/shared";
  const fixture = {
    exchanges: [
      makeExchange(url, 200, {
        requestHeaders: { accept: "application/json" },
        body: { step: 1 },
      }),
      makeExchange(url, 200, {
        requestHeaders: { accept: "text/plain" },
        body: { step: 2 },
      }),
    ],
  };

  const reuse = createReplayFetch(fixture, { mode: "reuse" });
  const seq = tracked(fixture);

  assert.equal(reuse.remainingCount, undefined);
  assert.equal(reuse.remainingPositions, undefined);
  assert.equal(reuse.assertComplete, undefined);

  assert.deepEqual(
    JSON.parse(
      await (await send(seq, url, { accept: "application/json" })).text(),
    ),
    { step: 1 },
  );
  assert.deepEqual(
    JSON.parse(await (await send(seq, url, { accept: "text/plain" })).text()),
    { step: 2 },
  );
  assert.equal(seq.remainingCount, 0);
  await assert.rejects(
    send(seq, url, { accept: "application/json" }),
    UnexpectedRequestError,
  );

  // Reusable mode still serves both exchanges repeatedly after sequential exhaustion.
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(
      JSON.parse(
        await (await send(reuse, url, { accept: "application/json" })).text(),
      ),
      { step: 1 },
    );
    assert.deepEqual(
      JSON.parse(
        await (await send(reuse, url, { accept: "text/plain" })).text(),
      ),
      { step: 2 },
    );
  }
});
