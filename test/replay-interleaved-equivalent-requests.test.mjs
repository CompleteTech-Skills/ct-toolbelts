import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url, init = {}) =>
  fetch(url, {
    method: init.method ?? "GET",
    headers: init.headers ?? {},
    redirect: "error",
  });

const exchange = (url, status, body) => ({
  request: { method: "GET", url, auth: "none" },
  response: { status, body },
});

const tracked = (fixture) =>
  createReplayFetch(fixture, { mode: "sequential", trackCompletion: true });

test("interleaved equivalent spellings alternate failure and success independently of a distinct query", async () => {
  const fetch = tracked({
    exchanges: [
      exchange(
        "https://catalog.example.test/search?tag=beta&q=a+b&tag=alpha#first",
        503,
        { error: "temporary failure" },
      ),
      exchange("https://catalog.example.test/search?tag=gamma&q=a%2Bb", 200, {
        query: "a+b",
        tag: "gamma",
        step: 1,
      }),
      exchange(
        "https://catalog.example.test/search?q=a%20b&tag=beta&tag=alpha#second",
        200,
        { query: "a b", tags: ["beta", "alpha"], step: 2 },
      ),
    ],
  });

  assert.equal(fetch.remainingCount, 3);
  assert.deepEqual(fetch.remainingPositions, [1, 2, 3]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 1, 2, 3/);

  const firstFailure = await call(
    fetch,
    "https://catalog.example.test/search?tag=beta&q=a%20b&tag=alpha#caller-one",
  );
  assert.equal(firstFailure.status, 503);
  assert.deepEqual(JSON.parse(await firstFailure.text()), {
    error: "temporary failure",
  });
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [2, 3]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 2, 3/);

  await assert.rejects(
    call(
      fetch,
      "https://catalog.example.test/search?q=a%20b&tag=alpha&tag=beta",
    ),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [2, 3]);

  await assert.rejects(
    call(fetch, "https://catalog.example.test/search?tag=gamma&q=a+b"),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [2, 3]);

  const independentSuccess = await call(
    fetch,
    "https://catalog.example.test/search?q=a%2Bb&tag=gamma#caller-two",
  );
  assert.equal(independentSuccess.status, 200);
  assert.deepEqual(JSON.parse(await independentSuccess.text()), {
    query: "a+b",
    tag: "gamma",
    step: 1,
  });
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [3]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 3/);

  const laterSuccess = await call(
    fetch,
    "https://catalog.example.test/search?q=a+b&tag=beta&tag=alpha",
  );
  assert.equal(laterSuccess.status, 200);
  assert.deepEqual(JSON.parse(await laterSuccess.text()), {
    query: "a b",
    tags: ["beta", "alpha"],
    step: 2,
  });
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.doesNotThrow(() => fetch.assertComplete());

  await assert.rejects(
    call(fetch, "https://catalog.example.test/search?q=a+b&tag=beta&tag=alpha"),
    UnexpectedRequestError,
  );
});

test("sorting parameter names preserves repeated value order across interleaved requests", async () => {
  const fetch = tracked({
    exchanges: [
      exchange(
        "https://catalog.example.test/items?z=last&tag=first&tag=second&a=head",
        200,
        { order: ["first", "second"] },
      ),
      exchange(
        "https://catalog.example.test/items?tag=second&a=head&tag=first&z=last",
        200,
        { order: ["second", "first"] },
      ),
    ],
  });

  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [1, 2]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 1, 2/);

  const secondFirst = await call(
    fetch,
    "https://catalog.example.test/items?a=head&tag=second&z=last&tag=first#alt",
  );
  assert.equal(secondFirst.status, 200);
  assert.deepEqual(JSON.parse(await secondFirst.text()), {
    order: ["second", "first"],
  });
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [1]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 1/);

  await assert.rejects(
    call(
      fetch,
      "https://catalog.example.test/items?a=head&tag=first&tag=second&tag=first&z=last",
    ),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [1]);

  const firstSecond = await call(
    fetch,
    "https://catalog.example.test/items?a=head&tag=first&z=last&tag=second",
  );
  assert.equal(firstSecond.status, 200);
  assert.deepEqual(JSON.parse(await firstSecond.text()), {
    order: ["first", "second"],
  });
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.doesNotThrow(() => fetch.assertComplete());
});

test("encoded literal plus signs remain distinct from encoded and form spaces when interleaved", async () => {
  const fetch = tracked({
    exchanges: [
      exchange(
        "https://catalog.example.test/find?term=c%2B%2B&filter=two",
        200,
        { kind: "cpp", attempt: 1 },
      ),
      exchange(
        "https://catalog.example.test/find?filter=one&term=c%20%20",
        502,
        { error: "upstream-error" },
      ),
      exchange("https://catalog.example.test/find?term=c++&filter=one", 200, {
        kind: "c-spaces",
        attempt: 2,
      }),
      exchange(
        "https://catalog.example.test/find?filter=two&term=c%2b%2b",
        200,
        { kind: "cpp", attempt: 2 },
      ),
    ],
  });

  assert.equal(fetch.remainingCount, 4);
  assert.deepEqual(fetch.remainingPositions, [1, 2, 3, 4]);

  await assert.rejects(
    call(fetch, "https://catalog.example.test/find?term=c++&filter=two"),
    UnexpectedRequestError,
  );
  await assert.rejects(
    call(fetch, "https://catalog.example.test/find?term=c%20%20&filter=two"),
    UnexpectedRequestError,
  );
  await assert.rejects(
    call(fetch, "https://catalog.example.test/find?term=c%2B%2B&filter=one"),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 4);
  assert.deepEqual(fetch.remainingPositions, [1, 2, 3, 4]);

  const spaceFailure = await call(
    fetch,
    "https://catalog.example.test/find?term=c++&filter=one",
  );
  assert.equal(spaceFailure.status, 502);
  assert.deepEqual(JSON.parse(await spaceFailure.text()), {
    error: "upstream-error",
  });
  assert.equal(fetch.remainingCount, 3);
  assert.deepEqual(fetch.remainingPositions, [1, 3, 4]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 1, 3, 4/);

  const cppFirst = await call(
    fetch,
    "https://catalog.example.test/find?filter=two&term=c%2b%2b",
  );
  assert.equal(cppFirst.status, 200);
  assert.deepEqual(JSON.parse(await cppFirst.text()), {
    kind: "cpp",
    attempt: 1,
  });
  assert.equal(fetch.remainingCount, 2);
  assert.deepEqual(fetch.remainingPositions, [3, 4]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 3, 4/);

  const spaceSuccess = await call(
    fetch,
    "https://catalog.example.test/find?filter=one&term=c%20%20",
  );
  assert.equal(spaceSuccess.status, 200);
  assert.deepEqual(JSON.parse(await spaceSuccess.text()), {
    kind: "c-spaces",
    attempt: 2,
  });
  assert.equal(fetch.remainingCount, 1);
  assert.deepEqual(fetch.remainingPositions, [4]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 4/);

  const cppSecond = await call(
    fetch,
    "https://catalog.example.test/find?term=c%2B%2B&filter=two",
  );
  assert.equal(cppSecond.status, 200);
  assert.deepEqual(JSON.parse(await cppSecond.text()), {
    kind: "cpp",
    attempt: 2,
  });
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.doesNotThrow(() => fetch.assertComplete());

  await assert.rejects(
    call(fetch, "https://catalog.example.test/find?term=c%2B%2B&filter=two"),
    UnexpectedRequestError,
  );
  await assert.rejects(
    call(fetch, "https://catalog.example.test/find?term=c%20%20&filter=one"),
    UnexpectedRequestError,
  );
});

test("unexpected requests and invalid forms cannot consume remaining interleaved exchanges", async () => {
  const fetch = tracked({
    exchanges: [
      exchange(
        "https://catalog.example.test/query?p=one&p=two&q=alpha%2Bbeta",
        500,
        { error: "first-attempt-failed" },
      ),
      exchange(
        "https://catalog.example.test/query?q=alpha+beta&p=one&p=two",
        200,
        { matched: "space" },
      ),
      exchange(
        "https://catalog.example.test/query?q=alpha%2Bbeta&p=one&p=two",
        200,
        { matched: "plus" },
      ),
    ],
  });

  await assert.rejects(
    call(
      fetch,
      "https://catalog.example.test/query?p=one&p=two&q=alpha%2Bbeta",
      { method: "POST" },
    ),
    UnexpectedRequestError,
  );
  await assert.rejects(call(fetch, "not-a-valid-url"), UnexpectedRequestError);
  await assert.rejects(
    call(
      fetch,
      "https://catalog.example.test/query?p=two&p=one&q=alpha%2Bbeta",
    ),
    UnexpectedRequestError,
  );
  assert.equal(fetch.remainingCount, 3);
  assert.deepEqual(fetch.remainingPositions, [1, 2, 3]);

  const plusFail = await call(
    fetch,
    "https://catalog.example.test/query?q=alpha%2bbeta&p=one&p=two",
  );
  assert.equal(plusFail.status, 500);
  assert.deepEqual(fetch.remainingPositions, [2, 3]);

  const spaceOk = await call(
    fetch,
    "https://catalog.example.test/query?p=one&q=alpha%20beta&p=two",
  );
  assert.equal(spaceOk.status, 200);
  assert.deepEqual(JSON.parse(await spaceOk.text()), { matched: "space" });
  assert.deepEqual(fetch.remainingPositions, [3]);

  await assert.rejects(
    call(fetch, "https://catalog.example.test/query?p=one&q=alpha+beta&p=two"),
    UnexpectedRequestError,
  );
  assert.deepEqual(fetch.remainingPositions, [3]);
  assert.throws(fetch.assertComplete, /unused fixture positions: 3/);

  const plusOk = await call(
    fetch,
    "https://catalog.example.test/query?p=one&q=alpha%2Bbeta&p=two",
  );
  assert.equal(plusOk.status, 200);
  assert.deepEqual(JSON.parse(await plusOk.text()), { matched: "plus" });
  assert.equal(fetch.remainingCount, 0);
  assert.deepEqual(fetch.remainingPositions, []);
  assert.doesNotThrow(() => fetch.assertComplete());
});
