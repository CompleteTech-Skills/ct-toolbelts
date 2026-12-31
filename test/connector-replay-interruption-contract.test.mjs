import assert from "node:assert/strict";
import test from "node:test";
import {
  requestJson,
  UnexpectedRequestError,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";

const endpoint = "https://catalog.example.test/search";
const url = (text, page = 1) => {
  const value = new URL(endpoint);
  value.searchParams.set("q", text);
  value.searchParams.set("page", String(page));
  return value.href;
};
const listing = (name) => ({
  source: "fictional-catalog",
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [],
});

test("unexpected fixture requests remain visible as harness errors", async () => {
  const fixture = createReplayInterruptionFixture({
    url: "https://catalog.example.test/expected",
    status: 200,
    body: {},
  });

  await assert.rejects(
    requestJson(fixture.fetch, "https://catalog.example.test/wrong", {
      now: () => 0,
    }),
    UnexpectedRequestError,
  );
  await assert.rejects(
    requestJson(fixture.fetch, "not a URL", { now: () => 0 }),
    UnexpectedRequestError,
  );
  await assert.rejects(
    fixture.fetch("https://catalog.example.test/expected", { method: "POST" }),
    UnexpectedRequestError,
  );
  assert.deepEqual(fixture.requestsStarted, []);
});

function connector(fetch) {
  return {
    async search(text, page = 1, signal) {
      const response = await requestJson(fetch, url(text, page), {
        now: () => 1_800_000_000_000,
        signal,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.hasNext !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      return {
        ok: true,
        results: body.items,
        more: body.hasNext,
        dropped: 0,
      };
    },
  };
}

test("interruption before the first result is offline and a fresh retry recovers", async () => {
  const gate = createReplayInterruptionFixture({
    url: url("amber"),
    pause: "before-response",
    status: 200,
    body: { items: [listing("Amber")], hasNext: false },
  });
  const controller = new AbortController();
  const pending = connector(gate.fetch).search("amber", 1, controller.signal);
  assert.deepEqual(gate.requestsStarted, [url("amber")]);
  assert.deepEqual(gate.requestsSettled, []);
  controller.abort(new Error("stop before first result"));
  assert.deepEqual(await pending, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.deepEqual(gate.requestsSettled, [
    { url: url("amber"), outcome: "aborted" },
  ]);

  const retry = createReplayInterruptionFixture({
    url: url("amber"),
    status: 200,
    body: { items: [listing("Amber")], hasNext: false },
  });
  assert.deepEqual(await connector(retry.fetch).search("amber"), {
    ok: true,
    results: [listing("Amber")],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(retry.requestsStarted, [url("amber")]);
  assert.deepEqual(retry.requestsSettled, [
    { url: url("amber"), outcome: "completed" },
  ]);
});

test("body interruption between pages preserves offline and a fresh page retry works", async () => {
  const pageOne = createReplayInterruptionFixture({
    url: url("amber", 1),
    status: 200,
    body: { items: [listing("First")], hasNext: true },
  });
  const pageTwo = createReplayInterruptionFixture({
    url: url("amber", 2),
    pause: "during-body",
    status: 200,
    body: { items: [listing("Second")], hasNext: false },
  });
  const controller = new AbortController();
  const pages = connector(async (...args) => {
    const requestUrl = args[0];
    return (requestUrl === url("amber", 1) ? pageOne : pageTwo).fetch(...args);
  });
  assert.equal((await pages.search("amber", 1)).more, true);
  const pending = pages.search("amber", 2, controller.signal);
  assert.deepEqual(pageTwo.requestsStarted, [url("amber", 2)]);
  controller.abort(new Error("stop between pages"));
  assert.equal((await pending).kind, "offline");
  assert.deepEqual(pageTwo.requestsSettled, [
    { url: url("amber", 2), outcome: "aborted" },
  ]);

  const retry = createReplayInterruptionFixture({
    url: url("amber", 2),
    status: 200,
    body: { items: [listing("Second")], hasNext: false },
  });
  assert.equal((await connector(retry.fetch).search("amber", 2)).more, false);
  assert.deepEqual(retry.requestsSettled, [
    { url: url("amber", 2), outcome: "completed" },
  ]);
});

test("cancelling one query leaves an independent query successful", async () => {
  const slow = createReplayInterruptionFixture({
    url: url("amber"),
    pause: "before-response",
    status: 200,
    body: { items: [listing("Amber")], hasNext: false },
  });
  const fast = createReplayInterruptionFixture({
    url: url("violet"),
    status: 200,
    body: { items: [listing("Violet")], hasNext: false },
  });
  const abort = new AbortController();
  const searches = connector(async (...args) =>
    (args[0] === url("amber") ? slow : fast).fetch(...args),
  );
  const cancelled = searches.search("amber", 1, abort.signal);
  const successful = searches.search("violet");
  assert.deepEqual(await successful, {
    ok: true,
    results: [listing("Violet")],
    more: false,
    dropped: 0,
  });
  abort.abort(new Error("cancel amber"));
  assert.equal((await cancelled).kind, "offline");
  assert.deepEqual(slow.requestsSettled, [
    { url: url("amber"), outcome: "aborted" },
  ]);
  assert.deepEqual(fast.requestsSettled, [
    { url: url("violet"), outcome: "completed" },
  ]);
});

test("complete empty and malformed responses remain distinct from interruption", async () => {
  const empty = createReplayInterruptionFixture({
    url: url("empty"),
    status: 200,
    body: { items: [], hasNext: false },
  });
  const malformed = createReplayInterruptionFixture({
    url: url("malformed"),
    status: 200,
    body: { items: "not-an-array", hasNext: false },
  });
  assert.deepEqual(
    await connector(async (...args) => {
      if (args[0] === url("empty")) return empty.fetch(...args);
      return malformed.fetch(...args);
    }).search("empty"),
    {
      ok: true,
      results: [],
      more: false,
      dropped: 0,
    },
  );
  assert.equal(
    (await connector(malformed.fetch).search("malformed")).kind,
    "bad-response",
  );
  assert.deepEqual(empty.requestsSettled, [
    { url: url("empty"), outcome: "completed" },
  ]);
  assert.deepEqual(malformed.requestsSettled, [
    { url: url("malformed"), outcome: "completed" },
  ]);
});
