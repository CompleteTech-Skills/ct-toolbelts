import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

const VALID_BELT_YAML = `format_version: 1
name: sample-belt
version: 1.0.0
description: Complete-looking belt payload.
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${FINGERPRINT}
`;

const INVALID_BELT_YAML = `format_version: 1
name: sample-belt
version: 1.0.0
trusted: true
items: []
`;

const EXPECTED_ROWS = [
  {
    kind: "skill",
    name: "site-check",
    provider: "example-org",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit: COMMIT,
  },
  {
    kind: "tool",
    server: "site-tools",
    tool: "check_links",
    fingerprint: FINGERPRINT,
    address: "npm:@example-org/site-tools@1.2.3",
  },
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function splitInHalf(text) {
  const bytes = enc.encode(text);
  const mid = Math.ceil(bytes.byteLength / 2);
  return [bytes.slice(0, mid), bytes.slice(mid)];
}

function noFetch() {
  throw new Error("fetch must not be called for file imports");
}

function noOpenFile() {
  throw new Error("openFile must not be called for link imports");
}

function assertNoPreviewData(result) {
  for (const key of ["rows", "belt", "text", "description"]) {
    assert.equal(Object.hasOwn(result, key), false, `unexpected key ${key}`);
  }
}

function makeFileIteratorDeps({ chunks, afterChunks, onSecondPull, onReturn }) {
  let openCalls = 0;
  let returnCalls = 0;
  const deps = {
    openFile: async () => {
      openCalls++;
      let index = 0;
      return {
        isFile: true,
        chunks: {
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (index < chunks.length) {
                  return Promise.resolve({
                    done: false,
                    value: chunks[index++],
                  });
                }
                if (onSecondPull) {
                  return onSecondPull();
                }
                if (afterChunks) {
                  return afterChunks();
                }
                return Promise.resolve({ done: true, value: undefined });
              },
              return() {
                returnCalls++;
                return onReturn ? onReturn() : Promise.resolve({ done: true });
              },
            };
          },
        },
      };
    },
    fetch: noFetch,
  };
  return {
    deps,
    get openCalls() {
      return openCalls;
    },
    get returnCalls() {
      return returnCalls;
    },
  };
}

function makeStreamResponse({ chunks, errorAfterChunks, onCancel }) {
  let index = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]);
        return;
      }
      if (errorAfterChunks) {
        controller.error(errorAfterChunks);
        return;
      }
      controller.close();
    },
    cancel(reason) {
      return onCancel ? onCancel(reason) : undefined;
    },
  });
  return new Response(body, { status: 200 });
}

function makeControlledStreamResponse({ chunks, onSecondRead, onCancel }) {
  let index = 0;
  let cancelCalls = 0;
  const response = {
    status: 200,
    headers: new Headers(),
    body: {
      getReader() {
        return {
          read() {
            if (index < chunks.length) {
              return Promise.resolve({ done: false, value: chunks[index++] });
            }
            return onSecondRead();
          },
          cancel() {
            cancelCalls++;
            return onCancel ? onCancel() : Promise.resolve();
          },
        };
      },
      cancel() {
        cancelCalls++;
        return onCancel ? onCancel() : Promise.resolve();
      },
    },
  };
  return {
    response,
    get cancelCalls() {
      return cancelCalls;
    },
  };
}

test("clean end of input produces equal preview results for file and link", async () => {
  const chunks = splitInHalf(VALID_BELT_YAML);
  const fileSource = makeFileIteratorDeps({ chunks });
  let linkCancelCalls = 0;

  const fileResult = await previewImport(
    { kind: "file", path: "/virtual/sample-belt.yaml" },
    fileSource.deps,
  );
  const linkResult = await previewImport(
    { kind: "link", url: "https://belts.example.com/sample-belt.yaml" },
    {
      openFile: noOpenFile,
      fetch: async (_input, init) => {
        assert.equal(init?.redirect, "manual");
        assert.equal(init?.credentials, "omit");
        return makeStreamResponse({
          chunks,
          onCancel: () => {
            linkCancelCalls++;
          },
        });
      },
    },
  );

  assert.equal(fileResult.status, "preview");
  assert.equal(linkResult.status, "preview");
  assert.deepEqual(fileResult, linkResult);
  assert.deepEqual(fileResult.rows, EXPECTED_ROWS);
  assert.equal(fileResult.belt.name, "sample-belt");
  assert.equal(fileResult.text, VALID_BELT_YAML);
  assert.equal(fileResult.description, "Complete-looking belt payload.");
  assert.equal(fileSource.openCalls, 1);
  assert.equal(fileSource.returnCalls, 0);
  assert.equal(linkCancelCalls, 0);
});

test("file iterator failing after valid YAML fails with no preview data, cleans up, and retry succeeds", async () => {
  const chunks = splitInHalf(VALID_BELT_YAML);
  const secretDetail = "disk-read-drop-secret-99";
  const cleanupStarted = createDeferred();
  const cleanupFinished = createDeferred();
  let attempt = 0;
  let returnCalls = 0;

  const deps = {
    openFile: async () => {
      attempt++;
      const currentAttempt = attempt;
      let index = 0;
      return {
        isFile: true,
        chunks: {
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (index < chunks.length) {
                  return Promise.resolve({
                    done: false,
                    value: chunks[index++],
                  });
                }
                if (currentAttempt === 1) {
                  return Promise.reject(new Error(secretDetail));
                }
                return Promise.resolve({ done: true, value: undefined });
              },
              return() {
                returnCalls++;
                cleanupStarted.resolve();
                return cleanupFinished.promise.then(() => ({ done: true }));
              },
            };
          },
        },
      };
    },
    fetch: noFetch,
  };

  const source = { kind: "file", path: "/virtual/interrupted.yaml" };
  const firstResult = await previewImport(source, deps);

  await cleanupStarted.promise;
  assert.equal(returnCalls, 1);
  cleanupFinished.resolve();

  assert.equal(firstResult.status, "failed");
  assert.equal(firstResult.reason, "unreachable");
  assert.equal(firstResult.message.includes(secretDetail), false);
  assertNoPreviewData(firstResult);

  const retryResult = await previewImport(source, deps);
  assert.equal(attempt, 2);
  assert.equal(retryResult.status, "preview");
  assert.equal(retryResult.belt.name, "sample-belt");
  assert.deepEqual(retryResult.rows, EXPECTED_ROWS);
});

test("response stream failing after valid YAML fails with no preview data, cleans up reader, and retry succeeds", async () => {
  const chunks = splitInHalf(VALID_BELT_YAML);
  const secretDetail = "tcp-reset-secret-42";
  const cancelStarted = createDeferred();
  const cancelFinished = createDeferred();
  let attempt = 0;
  let cancelCalls = 0;

  const deps = {
    openFile: noOpenFile,
    fetch: async (_input, init) => {
      assert.equal(init?.redirect, "manual");
      assert.equal(init?.credentials, "omit");
      attempt++;
      if (attempt === 1) {
        let index = 0;
        const stream = new ReadableStream({
          pull(controller) {
            if (index < chunks.length) {
              controller.enqueue(chunks[index++]);
              return;
            }
            controller.error(new Error(secretDetail));
          },
        });
        const rawReader = stream.getReader();
        return {
          status: 200,
          headers: new Headers(),
          body: {
            getReader() {
              return {
                read: () => rawReader.read(),
                cancel: (reason) => {
                  cancelCalls++;
                  cancelStarted.resolve();
                  return cancelFinished.promise.then(() =>
                    rawReader.cancel(reason),
                  );
                },
              };
            },
          },
        };
      }
      return makeStreamResponse({ chunks });
    },
  };

  const source = {
    kind: "link",
    url: "https://belts.example.com/interrupted.yaml",
  };
  const firstResult = await previewImport(source, deps);

  await cancelStarted.promise;
  assert.equal(cancelCalls, 1);
  cancelFinished.resolve();

  assert.equal(firstResult.status, "failed");
  assert.equal(firstResult.reason, "unreachable");
  assert.equal(firstResult.message.includes(secretDetail), false);
  assertNoPreviewData(firstResult);

  const retryResult = await previewImport(source, deps);
  assert.equal(attempt, 2);
  assert.equal(retryResult.status, "preview");
  assert.equal(retryResult.belt.name, "sample-belt");
  assert.deepEqual(retryResult.rows, EXPECTED_ROWS);
});

test("explicit cancellation after valid YAML fails as cancelled and cleans up iterator and reader", async () => {
  const chunks = [enc.encode(VALID_BELT_YAML)];

  // File cancellation
  {
    const controller = new AbortController();
    const pendingNext = createDeferred();
    const secondPullReached = createDeferred();
    const cleanupStarted = createDeferred();
    const cleanupFinished = createDeferred();

    const fileSource = makeFileIteratorDeps({
      chunks,
      onSecondPull: () => {
        secondPullReached.resolve();
        return pendingNext.promise;
      },
      onReturn: () => {
        cleanupStarted.resolve();
        return cleanupFinished.promise.then(() => ({ done: true }));
      },
    });

    const resultPromise = previewImport(
      { kind: "file", path: "/virtual/cancel.yaml" },
      fileSource.deps,
      { signal: controller.signal, timeoutMs: 5000 },
    );

    await secondPullReached.promise;
    controller.abort();
    await cleanupStarted.promise;
    assert.equal(fileSource.returnCalls, 1);
    cleanupFinished.resolve();
    pendingNext.resolve({ done: true, value: undefined });

    const result = await resultPromise;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "cancelled");
    assertNoPreviewData(result);
  }

  // Link cancellation
  {
    const controller = new AbortController();
    const pendingRead = createDeferred();
    const secondReadReached = createDeferred();
    const cleanupStarted = createDeferred();
    const cleanupFinished = createDeferred();

    const controlled = makeControlledStreamResponse({
      chunks,
      onSecondRead: () => {
        secondReadReached.resolve();
        return pendingRead.promise;
      },
      onCancel: () => {
        cleanupStarted.resolve();
        return cleanupFinished.promise;
      },
    });

    const resultPromise = previewImport(
      { kind: "link", url: "https://belts.example.com/cancel.yaml" },
      {
        openFile: noOpenFile,
        fetch: async () => controlled.response,
      },
      { signal: controller.signal, timeoutMs: 5000 },
    );

    await secondReadReached.promise;
    controller.abort();
    await cleanupStarted.promise;
    assert.equal(controlled.cancelCalls, 1);
    cleanupFinished.resolve();
    pendingRead.resolve({ done: true, value: undefined });

    const result = await resultPromise;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "cancelled");
    assertNoPreviewData(result);
  }
});

test("ordinary invalid document returns invalid rather than transport failure", async () => {
  const chunks = [enc.encode(INVALID_BELT_YAML)];
  const fileSource = makeFileIteratorDeps({ chunks });
  let linkCancelCalls = 0;

  const fileResult = await previewImport(
    { kind: "file", path: "/virtual/invalid.yaml" },
    fileSource.deps,
  );
  const linkResult = await previewImport(
    { kind: "link", url: "https://belts.example.com/invalid.yaml" },
    {
      openFile: noOpenFile,
      fetch: async () =>
        makeStreamResponse({
          chunks,
          onCancel: () => {
            linkCancelCalls++;
          },
        }),
    },
  );

  assert.equal(fileResult.status, "invalid");
  assert.equal(linkResult.status, "invalid");
  assert.ok(
    Array.isArray(fileResult.problems) && fileResult.problems.length > 0,
  );
  assert.ok(
    Array.isArray(linkResult.problems) && linkResult.problems.length > 0,
  );
  assertNoPreviewData(fileResult);
  assertNoPreviewData(linkResult);
  assert.equal(fileSource.returnCalls, 0);
  assert.equal(linkCancelCalls, 0);
});

test("cleanup rejections after interruption do not leak or mask the failure result", async () => {
  const chunks = [enc.encode(VALID_BELT_YAML)];

  // File iterator return() rejects
  {
    const cleanupCalled = createDeferred();
    const cleanupReject = createDeferred();
    const fileSource = makeFileIteratorDeps({
      chunks,
      afterChunks: () => Promise.reject(new Error("read failed")),
      onReturn: () => {
        cleanupCalled.resolve();
        return cleanupReject.promise;
      },
    });

    const resultPromise = previewImport(
      { kind: "file", path: "/virtual/cleanup-error.yaml" },
      fileSource.deps,
    );

    await cleanupCalled.promise;
    cleanupReject.reject(new Error("return cleanup failed"));

    const result = await resultPromise;
    assert.equal(fileSource.returnCalls, 1);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "unreachable");
    assert.equal(result.message.includes("cleanup"), false);
    assertNoPreviewData(result);
  }

  // Link reader cancel() rejects
  {
    const cleanupCalled = createDeferred();
    const cleanupReject = createDeferred();
    const controlled = makeControlledStreamResponse({
      chunks,
      onSecondRead: () => Promise.reject(new Error("stream failed")),
      onCancel: () => {
        cleanupCalled.resolve();
        return cleanupReject.promise;
      },
    });

    const resultPromise = previewImport(
      { kind: "link", url: "https://belts.example.com/cleanup-error.yaml" },
      {
        openFile: noOpenFile,
        fetch: async () => controlled.response,
      },
    );

    await cleanupCalled.promise;
    cleanupReject.reject(new Error("cancel cleanup failed"));

    const result = await resultPromise;
    assert.equal(controlled.cancelCalls, 1);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "unreachable");
    assert.equal(result.message.includes("cleanup"), false);
    assertNoPreviewData(result);
  }
});
