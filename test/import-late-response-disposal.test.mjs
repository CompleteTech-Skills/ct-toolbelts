import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();
const validBelt = enc.encode(`format_version: 1
name: late-response
version: 1.0.0
items:
  - kind: skill
    name: sample
    repo: github.com/example-org/sample
    path: skills/sample
    commit: 0123456789abcdef0123456789abcdef01234567
`);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function response(status, body, location) {
  return {
    status,
    headers: new Headers(location ? { location } : undefined),
    body,
  };
}

function assertAbortedWithoutPreview(result, reason) {
  assert.equal(result.status, "failed");
  assert.equal(result.reason, reason);
  for (const key of ["rows", "belt", "text", "description"]) {
    assert.equal(Object.hasOwn(result, key), false);
  }
}

test("disposes late success and redirect responses after cancellation", async (t) => {
  for (const status of [200, 302]) {
    await t.test(`late status ${status}`, async () => {
      const fetchResult = deferred();
      const controller = new AbortController();
      let fetchCalls = 0;
      let cancelCalls = 0;
      const pending = previewImport(
        { kind: "link", url: "https://example.com/belt" },
        {
          openFile: async () => {
            throw new Error("unexpected file open");
          },
          fetch: () => {
            fetchCalls++;
            return fetchResult.promise;
          },
        },
        { signal: controller.signal },
      );

      controller.abort();
      assertAbortedWithoutPreview(await pending, "cancelled");
      fetchResult.resolve(
        response(
          status,
          {
            cancel() {
              cancelCalls++;
            },
          },
          status === 302 ? "https://example.com/next" : undefined,
        ),
      );
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(fetchCalls, 1);
      assert.equal(cancelCalls, 1);
    });
  }
});

test("disposes a late response after the deadline without delaying timeout", async () => {
  const fetchResult = deferred();
  let cancelCalls = 0;
  const pending = previewImport(
    { kind: "link", url: "https://example.com/belt" },
    {
      openFile: async () => {
        throw new Error("unexpected file open");
      },
      fetch: () => fetchResult.promise,
    },
    { timeoutMs: 1 },
  );

  assertAbortedWithoutPreview(await pending, "timed-out");
  fetchResult.resolve(response(200, { cancel: () => cancelCalls++ }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelCalls, 1);
});

test("cancellation during redirect cleanup prevents the next request", async () => {
  const controller = new AbortController();
  const cleanup = deferred();
  let fetchCalls = 0;
  let cancelCalls = 0;
  const result = await previewImport(
    { kind: "link", url: "https://example.com/belt" },
    {
      openFile: async () => {
        throw new Error("unexpected file open");
      },
      fetch: async () => {
        fetchCalls++;
        return response(
          302,
          {
            cancel() {
              cancelCalls++;
              controller.abort();
              return cleanup.promise;
            },
          },
          "https://example.com/next",
        );
      },
    },
    { signal: controller.signal },
  );

  assertAbortedWithoutPreview(result, "cancelled");
  assert.equal(fetchCalls, 1);
  assert.equal(cancelCalls, 1);
  cleanup.resolve();
});

test("a rejecting redirect cleanup still permits the redirect", async () => {
  let fetchCalls = 0;
  const result = await previewImport(
    { kind: "link", url: "https://example.com/belt" },
    {
      openFile: async () => {
        throw new Error("unexpected file open");
      },
      fetch: async () => {
        fetchCalls++;
        if (fetchCalls === 1) {
          return response(
            302,
            { cancel: () => Promise.reject(new Error("cleanup failed")) },
            "/next",
          );
        }
        return new Response(validBelt, { status: 200 });
      },
    },
  );

  assert.equal(result.status, "preview");
  assert.equal(fetchCalls, 2);
});

test("an abandoned fetch can be followed by an independent successful retry", async () => {
  const fetchResult = deferred();
  const controller = new AbortController();
  let firstCalls = 0;
  let lateCancelCalls = 0;
  const first = previewImport(
    { kind: "link", url: "https://example.com/belt" },
    {
      openFile: async () => {
        throw new Error("unexpected file open");
      },
      fetch: () => {
        firstCalls++;
        return fetchResult.promise;
      },
    },
    { signal: controller.signal },
  );
  controller.abort();
  assertAbortedWithoutPreview(await first, "cancelled");
  fetchResult.resolve(response(200, { cancel: () => lateCancelCalls++ }));
  await new Promise((resolve) => setImmediate(resolve));

  let retryCalls = 0;
  const retry = await previewImport(
    { kind: "link", url: "https://example.com/belt" },
    {
      openFile: async () => {
        throw new Error("unexpected file open");
      },
      fetch: async () => {
        retryCalls++;
        return new Response(validBelt, { status: 200 });
      },
    },
  );

  assert.equal(firstCalls, 1);
  assert.equal(lateCancelCalls, 1);
  assert.equal(retryCalls, 1);
  assert.equal(retry.status, "preview");
});
