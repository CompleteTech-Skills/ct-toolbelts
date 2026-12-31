import assert from "node:assert/strict";
import test from "node:test";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

const exchange = (url, status, body, headers = {}) => ({
  request: { method: "GET", url, auth: "none" },
  response: { status, body, headers },
});

test("reuse and sequential runs keep their fixture order and completion positions", async () => {
  const firstUrl = "https://example.com/items?id=first";
  const secondUrl = "https://example.com/items?id=second";
  const addedUrl = "https://example.com/items?id=added";
  const fixture = {
    exchanges: [
      exchange(firstUrl, 201, { id: "first" }),
      exchange(secondUrl, 202, { id: "second" }),
    ],
  };
  const reuse = createReplayFetch(fixture);
  const sequential = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  fixture.exchanges.reverse();
  fixture.exchanges.push(exchange(addedUrl, 203, { id: "added" }));
  fixture.exchanges.splice(1, 1);

  assert.equal((await call(reuse, firstUrl)).status, 201);
  assert.equal((await call(reuse, secondUrl)).status, 202);
  assert.equal((await call(sequential, firstUrl)).status, 201);
  assert.equal(sequential.remainingCount, 1);
  assert.deepEqual(sequential.remainingPositions, [2]);
  assert.throws(sequential.assertComplete, /unused fixture positions: 2/);
  assert.equal((await call(sequential, secondUrl)).status, 202);
  assert.equal(sequential.remainingCount, 0);
  assert.deepEqual(sequential.remainingPositions, []);
  assert.doesNotThrow(() => sequential.assertComplete());

  const nextRun = createReplayFetch(fixture, { mode: "sequential" });
  assert.equal((await call(nextRun, addedUrl)).status, 203);
  await assert.rejects(call(nextRun, firstUrl), /No saved exchange matches/);
});

test("a response already handed out keeps nested body and header values until text is read", async () => {
  const url = "https://example.com/items?id=body";
  const fixture = {
    exchanges: [
      exchange(
        url,
        211,
        { item: { name: "before", tags: ["saved"] } },
        { "content-type": "application/json", "x-label": "before" },
      ),
    ],
  };
  const reuse = createReplayFetch(fixture);
  const sequential = createReplayFetch(fixture, { mode: "sequential" });
  const handedOutReuse = await call(reuse, url);
  const handedOutSequential = await call(sequential, url);

  fixture.exchanges[0].response.body.item.name = "after";
  fixture.exchanges[0].response.body.item.tags.push("changed");
  fixture.exchanges[0].response.headers["content-type"] = "text/plain";
  fixture.exchanges[0].response.headers["x-label"] = "after";

  for (const response of [handedOutReuse, handedOutSequential]) {
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("x-label"), "before");
    assert.deepEqual(JSON.parse(await response.text()), {
      item: { name: "before", tags: ["saved"] },
    });
  }

  const nextRun = createReplayFetch(fixture);
  const revisedResponse = await call(nextRun, url);
  assert.equal(revisedResponse.headers.get("content-type"), "text/plain");
  assert.deepEqual(JSON.parse(await revisedResponse.text()), {
    item: { name: "after", tags: ["saved", "changed"] },
  });
});
