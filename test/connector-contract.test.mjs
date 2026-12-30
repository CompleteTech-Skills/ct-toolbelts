import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import {
  UnexpectedRequestError,
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const fixtureDir = new URL("./fixtures/sources/", import.meta.url);
const fixtureNames = (await readdir(fixtureDir)).filter((name) =>
  name.endsWith(".json"),
);

test("search input is trimmed and defaults are applied", () => {
  assert.deepEqual(checkSearchInput({ text: "  pdf  " }), {
    text: "pdf",
    limit: 10,
    page: 1,
  });
  assert.deepEqual(
    checkSearchInput({ text: "x", owner: "Octo-cat", limit: 5, page: 2 }),
    {
      text: "x",
      owner: "Octo-cat",
      limit: 5,
      page: 2,
    },
  );
  for (const input of [
    { text: "" },
    { text: "x".repeat(201) },
    { text: "x", owner: "not a login" },
    { text: "x", limit: 0 },
    { text: "x", limit: 51 },
    { text: "x", page: 0 },
    { text: "x", page: 1.5 },
  ])
    assert.throws(() => checkSearchInput(input), RangeError);
});

test("listing validation cleans text, drops unknown fields, and omits invalid optional fields", () => {
  const listing = checkListing({
    source: "skills.sh",
    name: "  safe\u0000name\u202E  ",
    listingUrl: "https://example.com/item",
    description: `hello\u200F${"x".repeat(2001)}`,
    repo: "github.com/octocat/hello-world",
    path: ".",
    refAndPath: "feature/one:folder/file.md",
    contentHash: "a".repeat(64),
    scores: [{ label: "rank", value: 3, max: 5, extra: true }],
    official: { basis: "maintainer", extra: true },
    tags: ["one\u2066two", 3],
    categories: ["docs"],
    commit: "never keep",
  });
  assert.deepEqual(listing, {
    source: "skills.sh",
    name: "safename",
    listingUrl: "https://example.com/item",
    description: `hello${"x".repeat(1995)}`,
    repo: "github.com/octocat/hello-world",
    path: ".",
    refAndPath: "feature/one:folder/file.md",
    contentHash: "a".repeat(64),
    scores: [{ label: "rank", value: 3, max: 5 }],
    official: { basis: "maintainer" },
    tags: ["onetwo"],
    categories: ["docs"],
  });
  assert.equal(
    checkListing({
      source: "ok",
      name: "ok",
      listingUrl: "https://u:p@example.com/",
      scores: [],
    }),
    null,
  );
  for (const bad of [
    { source: "Bad", name: "x", listingUrl: "https://example.com", scores: [] },
    { source: "ok", name: "x", listingUrl: "http://example.com", scores: [] },
    {
      source: "ok",
      name: "x",
      listingUrl: "https://example.com",
      scores: "bad",
    },
  ])
    assert.equal(checkListing(bad), null);
  const omitted = checkListing({
    source: "ok",
    name: "x",
    listingUrl: "https://example.com",
    scores: [],
    repo: "github.com/Octo/Cat",
    path: "a/../b",
    contentHash: "bad",
    official: true,
  });
  assert.deepEqual(omitted, {
    source: "ok",
    name: "x",
    listingUrl: "https://example.com/",
    scores: [],
  });
  assert.equal(
    Object.hasOwn(
      checkListing({
        source: "ok",
        name: "x",
        listingUrl: "https://example.com",
        scores: [],
      }),
      "official",
    ),
    false,
  );
});

test("every saved source fixture replays its exchanges and ignores query order", async () => {
  assert.ok(fixtureNames.length > 0);
  for (const name of fixtureNames) {
    const saved = JSON.parse(await readFile(new URL(name, fixtureDir), "utf8"));
    const fetch = createReplayFetch(saved);
    for (const exchange of saved.exchanges) {
      const url = new URL(exchange.request.url);
      const reordered = [...url.searchParams.entries()].sort(([a], [b]) =>
        b.localeCompare(a),
      );
      url.search = "";
      for (const [key, value] of reordered) url.searchParams.append(key, value);
      const response = await fetch(url.href, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      assert.equal(response.status, exchange.response.status, name);
      assert.equal(
        JSON.parse(await response.text()).error?.code ?? null,
        exchange.response.body?.error?.code ?? null,
        name,
      );
    }
  }
});

test("replay rejects an unknown URL", async () => {
  const fetch = createReplayFetch({ exchanges: [] });
  await assert.rejects(
    fetch("https://example.com/unknown", {
      method: "GET",
      headers: {},
      redirect: "error",
    }),
    UnexpectedRequestError,
  );
});

const fakeResponse = (status, body, headers = {}) => ({
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => body,
});
const requestOptions = { now: () => Date.UTC(2026, 0, 1) };

test("requestJson classifies success and every failure kind", async () => {
  const ok = await requestJson(
    async () => fakeResponse(200, '{"ok":true}'),
    "https://example.com",
    requestOptions,
  );
  assert.deepEqual(ok, { ok: true, body: { ok: true } });

  const limitByCode = await requestJson(
    async () => fakeResponse(400, '{"error":{"code":"SLOW"}}'),
    "https://example.com",
    { ...requestOptions, limitCodes: ["SLOW"] },
  );
  assert.equal(limitByCode.kind, "limit-reached");
  const limitByStatus = await requestJson(
    async () => fakeResponse(429, "{}", { "retry-after": "10" }),
    "https://example.com",
    requestOptions,
  );
  assert.deepEqual(limitByStatus, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: Date.UTC(2026, 0, 1) + 10000,
  });
  const limitDate = await requestJson(
    async () =>
      fakeResponse(429, "{}", {
        "retry-after": "Thu, 01 Jan 2026 00:01:00 GMT",
      }),
    "https://example.com",
    requestOptions,
  );
  assert.equal(limitDate.retryAt, Date.UTC(2026, 0, 1) + 60000);
  assert.equal(
    (
      await requestJson(
        async () => fakeResponse(401, "{}"),
        "https://example.com",
        requestOptions,
      )
    ).kind,
    "sign-in-needed",
  );
  assert.equal(
    (
      await requestJson(
        async () => fakeResponse(503, "{}"),
        "https://example.com",
        requestOptions,
      )
    ).kind,
    "offline",
  );
  assert.equal(
    (
      await requestJson(
        async () => fakeResponse(404, "{}"),
        "https://example.com",
        requestOptions,
      )
    ).kind,
    "bad-response",
  );
  assert.equal(
    (
      await requestJson(
        async () => fakeResponse(200, "{"),
        "https://example.com",
        requestOptions,
      )
    ).kind,
    "bad-response",
  );
  assert.equal(
    (
      await requestJson(
        async () => {
          throw new Error("private detail");
        },
        "https://example.com",
        requestOptions,
      )
    ).kind,
    "offline",
  );
  const unexpected = new UnexpectedRequestError("unknown");
  await assert.rejects(
    requestJson(
      async () => {
        throw unexpected;
      },
      "https://example.com",
      requestOptions,
    ),
    unexpected,
  );
});

test("requestJson refuses oversized payloads without exposing response text", async () => {
  const result = await requestJson(
    async () => fakeResponse(200, "x".repeat(2 * 1024 * 1024 + 1)),
    "https://example.com",
    requestOptions,
  );
  assert.equal(result.kind, "bad-response");
  assert.equal(result.message.includes("x".repeat(20)), false);
});

test("a connector can report the not-installed failure kind", async () => {
  const connector = {
    source: "optional-source",
    search: async () => ({
      ok: false,
      kind: "not-installed",
      message: "This source is not installed.",
    }),
  };
  assert.deepEqual(await connector.search({ text: "pdf" }), {
    ok: false,
    kind: "not-installed",
    message: "This source is not installed.",
  });
});

test("listing paths use portable relative segments", () => {
  const base = {
    source: "ok",
    name: "x",
    listingUrl: "https://example.com",
    scores: [],
  };
  for (const path of [
    "..\\outside",
    "C:\\outside",
    "C:outside",
    "/absolute",
    "a//b",
    "a/./b",
    "a/../b",
    "a/",
    "a b",
    "x".repeat(241),
  ]) {
    assert.equal(
      Object.hasOwn(checkListing({ ...base, path }), "path"),
      false,
      path,
    );
  }
  for (const path of [".", "folder/file-name_1.md"]) {
    assert.equal(checkListing({ ...base, path }).path, path);
  }
});

test("replay matches authentication state and declared non-secret headers", async () => {
  const url = "https://example.com/search?q=test";
  const exchange = (auth, status, headers) => ({
    request: { method: "GET", url, auth, ...(headers ? { headers } : {}) },
    response: { status, body: {} },
  });
  const fetch = createReplayFetch({
    exchanges: [
      exchange("none", 401),
      exchange("bearer", 200, { Accept: "application/json" }),
    ],
  });
  const call = (headers) =>
    fetch(url, { method: "GET", headers, redirect: "error" });
  assert.equal((await call({})).status, 401);
  assert.equal(
    (
      await call({
        authorization: "Bearer synthetic",
        ACCEPT: "application/json",
      })
    ).status,
    200,
  );
  for (const headers of [
    { Authorization: "Basic synthetic" },
    {
      Authorization: "Bearer synthetic",
      authorization: "Bearer synthetic",
      Accept: "application/json",
    },
    { Authorization: "Bearer synthetic" },
    { Cookie: "session=synthetic" },
    { "X-API-Key": "synthetic" },
    { "Proxy-Authorization": "synthetic" },
  ])
    await assert.rejects(call(headers), UnexpectedRequestError);
  for (const auth of [undefined, "unknown"]) {
    const unknown = createReplayFetch({ exchanges: [exchange(auth, 200)] });
    await assert.rejects(
      unknown(url, { method: "GET", headers: {}, redirect: "error" }),
      UnexpectedRequestError,
    );
  }
  const unsafe = createReplayFetch({
    exchanges: [exchange("bearer", 200, { Authorization: "Bearer synthetic" })],
  });
  await assert.rejects(
    unsafe(url, {
      method: "GET",
      headers: { Authorization: "Bearer synthetic" },
      redirect: "error",
    }),
    UnexpectedRequestError,
  );
});

test("listing repositories follow the belt identity rules", () => {
  const base = {
    source: "ok",
    name: "x",
    listingUrl: "https://example.com",
    scores: [],
  };
  for (const repo of [
    "github.com/-owner/repo",
    "github.com/owner-/repo",
    `github.com/${"a".repeat(40)}/repo`,
    "github.com/owner/.",
    "github.com/owner/..",
    "github.com/owner/",
    `github.com/a/${"r".repeat(188)}`,
  ]) {
    assert.equal(
      Object.hasOwn(checkListing({ ...base, repo }), "repo"),
      false,
      repo,
    );
  }
  for (const repo of [
    "github.com/a/repo",
    `github.com/${"a".repeat(39)}/...`,
    "github.com/a--b/repo._-",
    `github.com/a/${"r".repeat(187)}`,
  ]) {
    assert.equal(checkListing({ ...base, repo }).repo, repo);
  }
});

test("replay preserves repeated query value order while sorting names", async () => {
  const fetch = createReplayFetch({
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://example.com/?sort=price&filter=x&sort=name",
          auth: "none",
        },
        response: { status: 201, body: {} },
      },
      {
        request: {
          method: "GET",
          url: "https://example.com/?sort=name&sort=price&filter=x",
          auth: "none",
        },
        response: { status: 202, body: {} },
      },
    ],
  });
  const call = (url) =>
    fetch(url, { method: "GET", headers: {}, redirect: "error" });
  assert.equal(
    (await call("https://example.com/?filter=x&sort=price&sort=name")).status,
    201,
  );
  assert.equal(
    (await call("https://example.com/?filter=x&sort=name&sort=price")).status,
    202,
  );
  await assert.rejects(
    call("https://example.com/?sort=price&sort=other&filter=x"),
    UnexpectedRequestError,
  );
});

test("requestJson does not parse oversized valid JSON", async () => {
  const raw = JSON.stringify("é".repeat(1024 * 1024));
  const originalParse = JSON.parse;
  let parsed = false;
  JSON.parse = (...args) => {
    parsed = true;
    return originalParse(...args);
  };
  try {
    const result = await requestJson(
      async () => fakeResponse(200, raw),
      "https://example.com",
      requestOptions,
    );
    assert.equal(result.kind, "bad-response");
    assert.equal(parsed, false);
  } finally {
    JSON.parse = originalParse;
  }
});
