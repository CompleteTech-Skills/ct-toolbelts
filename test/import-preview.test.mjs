import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 = `sha256:${"a".repeat(64)}`;
const FP_2 = `sha256:${"b".repeat(64)}`;
const FP_3 = `sha256:${"c".repeat(64)}`;

const sampleBelt = {
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Helpful tools for review",
  items: [
    {
      kind: "skill",
      name: "site-review",
      repo: "github.com/example-org/skills",
      path: "skills/site-review",
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "pkg-server",
      package: "npm:@example/tool@1.0.0",
      tools: [
        { name: "alpha", fingerprint: FP_1 },
        { name: "beta", fingerprint: FP_2 },
      ],
    },
    {
      kind: "tool",
      server: "remote-server",
      url: "https://tools.example.com/mcp",
      tools: [{ name: "gamma", fingerprint: FP_3 }],
    },
    {
      kind: "tool",
      server: "local-server",
      tools: [{ name: "delta", fingerprint: FP_1 }],
    },
    {
      kind: "skill",
      name: "docs-check",
      repo: "github.com/other-owner/docs",
      path: ".",
      commit: COMMIT_B,
    },
  ],
};

const sampleJson = JSON.stringify(sampleBelt);

function chunkedBytes(text, chunkSize = 16) {
  const bytes = enc.encode(text);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(bytes.slice(i, i + chunkSize));
  }
  return chunks;
}

function makeFileDeps(chunks, { isFile = true, onReturn } = {}) {
  let openCalls = 0;
  let fetchCalls = 0;
  return {
    get openCalls() {
      return openCalls;
    },
    get fetchCalls() {
      return fetchCalls;
    },
    deps: {
      openFile: async () => {
        openCalls++;
        let i = 0;
        return {
          isFile,
          chunks: {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  if (i < chunks.length) {
                    return { done: false, value: chunks[i++] };
                  }
                  return { done: true, value: undefined };
                },
                async return() {
                  onReturn?.();
                  return { done: true, value: undefined };
                },
              };
            },
          },
        };
      },
      fetch: async () => {
        fetchCalls++;
        throw new Error("fetch must not be called for files");
      },
    },
  };
}

function streamResponse(chunks, init = {}, onCancel) {
  let i = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(chunks[i++]);
      } else if (!onCancel) {
        controller.close();
      }
    },
    cancel() {
      onCancel?.();
    },
  });
  return new Response(body, { status: 200, ...init });
}

function makeNeverEndingResponse(onCancel) {
  const body = new ReadableStream({
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      onCancel?.();
    },
  });
  return new Response(body, { status: 200 });
}

function noOpenFile() {
  throw new Error("openFile must not be called for links");
}

function assertNoTrustOrApproval(result) {
  for (const key of [
    "trusted",
    "trust",
    "approved",
    "approvals",
    "overrides",
  ]) {
    assert.equal(Object.hasOwn(result, key), false, `unexpected key ${key}`);
  }
}

test("file and link produce equal preview results and preserve belt order", async () => {
  const fileSide = makeFileDeps(chunkedBytes(sampleJson, 24));
  const fetchedUrls = [];
  const fetchOptions = [];

  const fileResult = await previewImport(
    { kind: "file", path: "/virtual/sample.json" },
    fileSide.deps,
  );
  const linkResult = await previewImport(
    { kind: "link", url: "https://belts.example.com/sample.json" },
    {
      openFile: noOpenFile,
      fetch: async (input, init) => {
        fetchedUrls.push(String(input));
        fetchOptions.push(init);
        return streamResponse(chunkedBytes(sampleJson, 24));
      },
    },
  );

  assert.equal(fileResult.status, "preview");
  assert.equal(linkResult.status, "preview");
  assert.deepEqual(fileResult, linkResult);
  assertNoTrustOrApproval(fileResult);
  assertNoTrustOrApproval(linkResult);

  assert.equal(fileSide.openCalls, 1);
  assert.equal(fileSide.fetchCalls, 0);
  assert.deepEqual(fetchedUrls, ["https://belts.example.com/sample.json"]);
  assert.equal(fetchOptions[0]?.redirect, "manual");
  assert.equal(fetchOptions[0]?.credentials, "omit");

  assert.equal(fileResult.description, "Helpful tools for review");
  assert.equal(fileResult.text, sampleJson);
  assert.deepEqual(fileResult.rows, [
    {
      kind: "skill",
      name: "site-review",
      provider: "example-org",
      repo: "github.com/example-org/skills",
      path: "skills/site-review",
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "pkg-server",
      tool: "alpha",
      fingerprint: FP_1,
      address: "npm:@example/tool@1.0.0",
    },
    {
      kind: "tool",
      server: "pkg-server",
      tool: "beta",
      fingerprint: FP_2,
      address: "npm:@example/tool@1.0.0",
    },
    {
      kind: "tool",
      server: "remote-server",
      tool: "gamma",
      fingerprint: FP_3,
      address: "https://tools.example.com/mcp",
    },
    {
      kind: "tool",
      server: "local-server",
      tool: "delta",
      fingerprint: FP_1,
      address: null,
    },
    {
      kind: "skill",
      name: "docs-check",
      provider: "other-owner",
      repo: "github.com/other-owner/docs",
      path: ".",
      commit: COMMIT_B,
    },
  ]);
});

test("rejects http, userinfo, and invalid links without calling fetch", async () => {
  const secretQuery = "token=secret-value-123";
  const cases = [
    `http://belts.example.com/belt.json?${secretQuery}`,
    `https://user:pass@belts.example.com/belt.json?${secretQuery}`,
    `https://user@belts.example.com/belt.json?${secretQuery}`,
    `https://:pass@belts.example.com/belt.json?${secretQuery}`,
    `https://:@belts.example.com/belt.json?${secretQuery}`,
    `ftp://belts.example.com/belt.json?${secretQuery}`,
    `not-a-url?${secretQuery}`,
  ];

  for (const url of cases) {
    let called = false;
    const result = await previewImport(
      { kind: "link", url },
      {
        openFile: noOpenFile,
        fetch: async () => {
          called = true;
          throw new Error("should not call fetch");
        },
      },
    );
    assert.equal(called, false, url);
    assert.equal(result.status, "failed", url);
    assert.equal(result.reason, "not-https", url);
    assert.equal(result.message.includes(secretQuery), false, url);
  }
});

test("follows up to 3 redirects and rechecks each target", async () => {
  const hops = [
    "https://belts.example.com/start?s=secret",
    "https://belts.example.com/r1?s=secret1",
    "https://belts.example.com/r2?s=secret2",
    "https://belts.example.com/final?s=secret3",
  ];
  const seen = [];
  let cancelled = 0;

  const result = await previewImport(
    { kind: "link", url: hops[0] },
    {
      openFile: noOpenFile,
      fetch: async (input, init) => {
        const url = String(input);
        seen.push(url);
        assert.equal(init?.redirect, "manual");
        assert.equal(init?.credentials, "omit");
        const idx = hops.indexOf(url);
        if (idx < 3) {
          return streamResponse(
            [],
            {
              status: 302,
              headers: { location: hops[idx + 1] },
            },
            () => {
              cancelled++;
            },
          );
        }
        return streamResponse([enc.encode(sampleJson)]);
      },
    },
  );

  assert.equal(result.status, "preview");
  assert.deepEqual(seen, hops);
  assert.equal(cancelled, 3);
});

test("follows a relative redirect whose path contains an at sign", async () => {
  const seen = [];
  const result = await previewImport(
    { kind: "link", url: "https://belts.example.com/start" },
    {
      openFile: noOpenFile,
      fetch: async (input) => {
        seen.push(String(input));
        if (seen.length === 1) {
          return streamResponse([], {
            status: 302,
            headers: { location: "/belts/@team/release.json" },
          });
        }
        return streamResponse([enc.encode(sampleJson)]);
      },
    },
  );

  assert.equal(result.status, "preview");
  assert.deepEqual(seen, [
    "https://belts.example.com/start",
    "https://belts.example.com/belts/@team/release.json",
  ]);
});

test("rejects redirect to http, redirect with userinfo, missing location, and fourth redirect", async () => {
  const secret = "leak-me-not";

  // Redirect to http
  {
    let cancelled = false;
    let calls = 0;
    const result = await previewImport(
      { kind: "link", url: `https://belts.example.com/a?${secret}` },
      {
        openFile: noOpenFile,
        fetch: async () => {
          calls++;
          return streamResponse(
            [enc.encode("redirect")],
            {
              status: 302,
              headers: {
                location: `http://belts.example.com/b?${secret}`,
              },
            },
            () => {
              cancelled = true;
            },
          );
        },
      },
    );
    assert.equal(calls, 1);
    assert.equal(cancelled, true);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "not-https");
    assert.equal(result.message.includes(secret), false);
  }

  // Redirect with userinfo
  {
    let cancelled = false;
    const result = await previewImport(
      { kind: "link", url: `https://belts.example.com/a?${secret}` },
      {
        openFile: noOpenFile,
        fetch: async () =>
          streamResponse(
            [],
            {
              status: 301,
              headers: {
                location: `https://alice:pw@belts.example.com/b?${secret}`,
              },
            },
            () => {
              cancelled = true;
            },
          ),
      },
    );
    assert.equal(cancelled, true);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "not-https");
    assert.equal(result.message.includes(secret), false);
    assert.equal(result.message.includes("alice"), false);
  }

  // Missing location
  {
    let cancelled = false;
    const result = await previewImport(
      { kind: "link", url: `https://belts.example.com/a?${secret}` },
      {
        openFile: noOpenFile,
        fetch: async () =>
          streamResponse([], { status: 307 }, () => {
            cancelled = true;
          }),
      },
    );
    assert.equal(cancelled, true);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "bad-redirect");
    assert.equal(result.message.includes(secret), false);
  }

  // Fourth redirect
  {
    let calls = 0;
    let cancelled = 0;
    const result = await previewImport(
      { kind: "link", url: `https://belts.example.com/0?${secret}` },
      {
        openFile: noOpenFile,
        fetch: async () => {
          calls++;
          return streamResponse(
            [],
            {
              status: 302,
              headers: {
                location: `https://belts.example.com/${calls}?${secret}`,
              },
            },
            () => {
              cancelled++;
            },
          );
        },
      },
    );
    assert.equal(calls, 4);
    assert.equal(cancelled, 4);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "bad-redirect");
    assert.equal(result.message.includes(secret), false);
  }
});

test("rejects oversized link and file streams and ignores lying Content-Length", async () => {
  // Link lying low Content-Length
  {
    let cancelled = false;
    const result = await previewImport(
      { kind: "link", url: "https://belts.example.com/big.json?q=hidden" },
      {
        openFile: noOpenFile,
        fetch: async () =>
          streamResponse(
            [enc.encode("123456"), enc.encode("789012")],
            { headers: { "content-length": "4" } },
            () => {
              cancelled = true;
            },
          ),
      },
      { maxBytes: 10 },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "too-large");
    assert.equal(result.message.includes("hidden"), false);
    assert.equal(cancelled, true);
  }

  // Link lying high Content-Length but actual body fits
  {
    const result = await previewImport(
      { kind: "link", url: "https://belts.example.com/small.json" },
      {
        openFile: noOpenFile,
        fetch: async () =>
          streamResponse([enc.encode(sampleJson)], {
            headers: { "content-length": "999999999" },
          }),
      },
      { maxBytes: enc.encode(sampleJson).byteLength },
    );
    assert.equal(result.status, "preview");
  }

  // File over maxBytes closes iterator
  {
    let returned = false;
    const fileSide = makeFileDeps(
      [enc.encode("123456"), enc.encode("789012")],
      {
        onReturn: () => {
          returned = true;
        },
      },
    );
    const result = await previewImport(
      { kind: "file", path: "/virtual/big.json" },
      fileSide.deps,
      { maxBytes: 10 },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "too-large");
    assert.equal(returned, true);
  }
});

test("only status 200 is treated as content and query strings never leak", async () => {
  const secret = "super-secret-query";
  for (const [status, expected] of [
    [404, "not-found"],
    [410, "not-found"],
    [500, "unreachable"],
    [204, "unreachable"],
  ]) {
    let cancelled = false;
    const result = await previewImport(
      { kind: "link", url: `https://belts.example.com/belt?${secret}` },
      {
        openFile: noOpenFile,
        fetch: async () =>
          status === 204
            ? new Response(null, { status })
            : streamResponse([], { status }, () => {
                cancelled = true;
              }),
      },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, expected);
    assert.equal(result.message.includes(secret), false);
    if (status !== 204) {
      assert.equal(cancelled, true);
    }
  }

  // Network error must not leak query string
  const result = await previewImport(
    { kind: "link", url: `https://belts.example.com/belt?${secret}` },
    {
      openFile: noOpenFile,
      fetch: async () => {
        throw new Error(`failed to connect to ?${secret}`);
      },
    },
  );
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "unreachable");
  assert.equal(result.message.includes(secret), false);
});

test("hanging fetch and hanging body time out even when abort signal is ignored", async () => {
  // Hanging fetch
  {
    const start = Date.now();
    const result = await previewImport(
      { kind: "link", url: "https://belts.example.com/hang?q=no-leak" },
      {
        openFile: noOpenFile,
        fetch: () => new Promise(() => {}),
      },
      { timeoutMs: 40 },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "timed-out");
    assert.equal(result.message.includes("no-leak"), false);
    assert.ok(Date.now() - start < 1000);
  }

  // Hanging body
  {
    let cancelled = false;
    const start = Date.now();
    const result = await previewImport(
      { kind: "link", url: "https://belts.example.com/hang-body" },
      {
        openFile: noOpenFile,
        fetch: async () =>
          makeNeverEndingResponse(() => {
            cancelled = true;
          }),
      },
      { timeoutMs: 40 },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "timed-out");
    assert.equal(cancelled, true);
    assert.ok(Date.now() - start < 1000);
  }
});

test("cancellation aborts before or during fetch and cancels the body", async () => {
  // Pre-aborted
  {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    const result = await previewImport(
      { kind: "link", url: "https://belts.example.com/belt.json" },
      {
        openFile: noOpenFile,
        fetch: async () => {
          called = true;
          return streamResponse([enc.encode(sampleJson)]);
        },
      },
      { signal: controller.signal },
    );
    assert.equal(called, false);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "cancelled");
  }

  // Aborted mid-body
  {
    const controller = new AbortController();
    let cancelled = false;
    const promise = previewImport(
      { kind: "link", url: "https://belts.example.com/belt.json" },
      {
        openFile: noOpenFile,
        fetch: async () =>
          makeNeverEndingResponse(() => {
            cancelled = true;
          }),
      },
      { signal: controller.signal, timeoutMs: 5000 },
    );
    setTimeout(() => controller.abort(), 25);
    const result = await promise;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "cancelled");
    assert.equal(cancelled, true);
  }
});

test("cancels a file iterator when openFile resolves after cancellation", async () => {
  let resolveOpen;
  let returned = false;
  const controller = new AbortController();
  const opening = new Promise((resolve) => {
    resolveOpen = resolve;
  });
  const resultPromise = previewImport(
    { kind: "file", path: "/virtual/slow.json" },
    {
      openFile: () => opening,
      fetch: noOpenFile,
    },
    { signal: controller.signal, timeoutMs: 5000 },
  );

  controller.abort();
  const result = await resultPromise;
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "cancelled");

  resolveOpen({
    isFile: true,
    chunks: {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            return { done: true, value: undefined };
          },
          async return() {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(returned, true);
});

test("rejects bad UTF-8 for both file and link", async () => {
  const badBytes = new Uint8Array([0xff, 0xfe, 0x80]);

  const fileSide = makeFileDeps([badBytes]);
  const fileResult = await previewImport(
    { kind: "file", path: "/virtual/bad.bin" },
    fileSide.deps,
  );
  const linkResult = await previewImport(
    { kind: "link", url: "https://belts.example.com/bad.bin" },
    {
      openFile: noOpenFile,
      fetch: async () => streamResponse([badBytes]),
    },
  );

  assert.equal(fileResult.status, "failed");
  assert.equal(fileResult.reason, "not-text");
  assert.equal(linkResult.status, "failed");
  assert.equal(linkResult.reason, "not-text");
});

test("rejects non-regular files and missing files", async () => {
  // Non-regular file
  {
    let returned = false;
    const fileSide = makeFileDeps([], {
      isFile: false,
      onReturn: () => {
        returned = true;
      },
    });
    const result = await previewImport(
      { kind: "file", path: "/virtual/dir" },
      fileSide.deps,
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "not-found");
    assert.equal(returned, true);
  }

  // ENOENT
  {
    const result = await previewImport(
      { kind: "file", path: "/virtual/missing.json" },
      {
        openFile: async () => {
          const err = new Error("missing");
          err.code = "ENOENT";
          throw err;
        },
        fetch: async () => {
          throw new Error("must not call fetch");
        },
      },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "not-found");
  }
});

test("rejects files claiming trust, approvals, or overrides as invalid", async () => {
  for (const field of ["trusted", "approvals", "overrides"]) {
    const payload = JSON.stringify({ ...sampleBelt, [field]: true });
    const fileSide = makeFileDeps([enc.encode(payload)]);
    const result = await previewImport(
      { kind: "file", path: `/virtual/${field}.json` },
      fileSide.deps,
    );
    assert.equal(result.status, "invalid", field);
    assert.ok(result.problems.length > 0, field);
    assertNoTrustOrApproval(result);
  }
});

test("strips control and bidirectional characters from description and treats 'trusted' as plain text", async () => {
  const dirty = {
    ...sampleBelt,
    description:
      "This belt is trusted\u0000\u0007\u001b\u061c\u200e\u200f\u202a\u202e\u2066\u2069!",
  };
  const fileSide = makeFileDeps([enc.encode(JSON.stringify(dirty))]);
  const result = await previewImport(
    { kind: "file", path: "/virtual/trusted-desc.json" },
    fileSide.deps,
  );
  assert.equal(result.status, "preview");
  assert.equal(result.description, "This belt is trusted!");
  assertNoTrustOrApproval(result);
  assert.equal(fileSide.fetchCalls, 0);

  // Absent description -> null
  const noDesc = { ...sampleBelt };
  delete noDesc.description;
  const noDescSide = makeFileDeps([enc.encode(JSON.stringify(noDesc))]);
  const noDescResult = await previewImport(
    { kind: "file", path: "/virtual/nodesc.json" },
    noDescSide.deps,
  );
  assert.equal(noDescResult.status, "preview");
  assert.equal(noDescResult.description, null);
});
