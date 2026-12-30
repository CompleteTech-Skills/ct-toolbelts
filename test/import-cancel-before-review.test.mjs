import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const enc = new TextEncoder();

const FILE_FIXTURE_PATH = "/virtual/fixture-belt.yaml";
const LINK_FIXTURE_URL = "https://belts.example.com/fixture-belt.yaml";

const V1_COMMIT = "1a".repeat(20);
const V1_FP = `sha256:${"a1".repeat(32)}`;
const V1_CHUNK_1 = `format_version: 1
name: fixture-belt
version: 1.0.0
description: Initial version payload.
items:
  - kind: skill
    name: first-v1-skill
    repo: github.com/org-v1/skills-v1
    path: skills/first-v1
    commit: ${V1_COMMIT}
`;
const V1_CHUNK_2 = `  - kind: tool
    server: server-v1
    package: npm:@org-v1/tool-v1@1.0.0
    tools:
      - name: tool_v1
        fingerprint: ${V1_FP}
`;
const V1_TEXT = V1_CHUNK_1 + V1_CHUNK_2;
const V1_EXPECTED_ROWS = [
  {
    kind: "skill",
    name: "first-v1-skill",
    provider: "org-v1",
    repo: "github.com/org-v1/skills-v1",
    path: "skills/first-v1",
    commit: V1_COMMIT,
  },
  {
    kind: "tool",
    server: "server-v1",
    tool: "tool_v1",
    fingerprint: V1_FP,
    address: "npm:@org-v1/tool-v1@1.0.0",
  },
];
const V1_MARKERS = [
  "1.0.0",
  "first-v1-skill",
  "org-v1",
  "github.com/org-v1/skills-v1",
  V1_COMMIT,
  "server-v1",
  "npm:@org-v1/tool-v1@1.0.0",
  "tool_v1",
  V1_FP,
];

const V2_COMMIT = "2b".repeat(20);
const V2_FP = `sha256:${"b2".repeat(32)}`;
const V2_CHUNK_1 = `format_version: 1
name: fixture-belt
version: 2.0.0
description: Replacement version payload.
items:
  - kind: skill
    name: replacement-v2-skill
    repo: github.com/org-v2/skills-v2
    path: skills/replacement-v2
    commit: ${V2_COMMIT}
`;
const V2_CHUNK_2 = `  - kind: tool
    server: server-v2
    url: https://tools-v2.example.com/mcp
    tools:
      - name: tool_v2
        fingerprint: ${V2_FP}
`;
const V2_TEXT = V2_CHUNK_1 + V2_CHUNK_2;
const V2_EXPECTED_ROWS = [
  {
    kind: "skill",
    name: "replacement-v2-skill",
    provider: "org-v2",
    repo: "github.com/org-v2/skills-v2",
    path: "skills/replacement-v2",
    commit: V2_COMMIT,
  },
  {
    kind: "tool",
    server: "server-v2",
    tool: "tool_v2",
    fingerprint: V2_FP,
    address: "https://tools-v2.example.com/mcp",
  },
];
const V2_MARKERS = [
  "2.0.0",
  "replacement-v2-skill",
  "org-v2",
  "github.com/org-v2/skills-v2",
  V2_COMMIT,
  "server-v2",
  "https://tools-v2.example.com/mcp",
  "tool_v2",
  V2_FP,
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

function noFetch() {
  throw new Error("fetch must not be called for file imports");
}

function noOpenFile() {
  throw new Error("openFile must not be called for link imports");
}

function assertCancelledWithoutPartialReview(result, forbiddenMarkers) {
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "cancelled");
  for (const key of ["rows", "belt", "text", "description"]) {
    assert.equal(Object.hasOwn(result, key), false, `unexpected key ${key}`);
  }

  const html = renderPage(importReviewView(result));
  assert.match(html, /Import failed/);
  assert.equal(html.includes(IMPORT_REVIEW_CONTINUE_ACTION), false);
  for (const marker of forbiddenMarkers) {
    assert.equal(
      html.includes(marker),
      false,
      `cancelled review must not contain ${marker}`,
    );
  }

  const action = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["stale-id"] },
    result,
  );
  assert.equal(action.status, "refreshed");
  assert.equal(action.reason, "not-previewable");
}

function assertPreviewMatchesOnly(
  result,
  expectedVersion,
  expectedText,
  expectedRows,
  expectedMarkers,
  forbiddenMarkers,
) {
  assert.equal(result.status, "preview");
  assert.equal(result.belt.name, "fixture-belt");
  assert.equal(result.belt.version, expectedVersion);
  assert.equal(result.text, expectedText);
  assert.deepEqual(result.rows, expectedRows);

  const html = renderPage(importReviewView(result));
  for (const marker of expectedMarkers) {
    assert.equal(
      html.includes(marker),
      true,
      `preview review must contain ${marker}`,
    );
  }
  for (const marker of forbiddenMarkers) {
    assert.equal(
      html.includes(marker),
      false,
      `preview review must not contain ${marker}`,
    );
  }

  const binding = importPreviewBinding(result);
  const continued = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    result,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.previewId, binding);
  assert.equal(continued.preview, result);
}

function createControlledFileAttempt(steps) {
  let index = 0;
  let returnCalls = 0;
  const reached = [];
  const cleanupStarted = createDeferred();
  const cleanupFinished = createDeferred();

  return {
    handle: {
      isFile: true,
      chunks: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              const step = steps[index++];
              reached[index - 1]?.resolve();
              if (!step) {
                return Promise.resolve({ done: true, value: undefined });
              }
              return step();
            },
            return() {
              returnCalls++;
              cleanupStarted.resolve();
              return cleanupFinished.promise.then(() => ({ done: true }));
            },
          };
        },
      },
    },
    waitForPull(i) {
      while (reached.length <= i) reached.push(createDeferred());
      return reached[i].promise;
    },
    cleanupStarted,
    cleanupFinished,
    get returnCalls() {
      return returnCalls;
    },
  };
}

function createControlledLinkAttempt(steps) {
  let index = 0;
  let cancelCalls = 0;
  const reached = [];
  const cleanupStarted = createDeferred();
  const cleanupFinished = createDeferred();

  return {
    response: {
      status: 200,
      headers: new Headers(),
      body: {
        getReader() {
          return {
            read() {
              const step = steps[index++];
              reached[index - 1]?.resolve();
              if (!step) {
                return Promise.resolve({ done: true, value: undefined });
              }
              return step();
            },
            cancel() {
              cancelCalls++;
              cleanupStarted.resolve();
              return cleanupFinished.promise;
            },
          };
        },
        cancel() {
          cancelCalls++;
          cleanupStarted.resolve();
          return cleanupFinished.promise;
        },
      },
    },
    waitForRead(i) {
      while (reached.length <= i) reached.push(createDeferred());
      return reached[i].promise;
    },
    cleanupStarted,
    cleanupFinished,
    get cancelCalls() {
      return cancelCalls;
    },
  };
}

test("control: normal full read succeeds identically for file and link", async () => {
  const fileAttempt = createControlledFileAttempt([
    () => Promise.resolve({ done: false, value: enc.encode(V1_CHUNK_1) }),
    () => Promise.resolve({ done: false, value: enc.encode(V1_CHUNK_2) }),
  ]);
  const linkAttempt = createControlledLinkAttempt([
    () => Promise.resolve({ done: false, value: enc.encode(V1_CHUNK_1) }),
    () => Promise.resolve({ done: false, value: enc.encode(V1_CHUNK_2) }),
  ]);

  const fileResult = await previewImport(
    { kind: "file", path: FILE_FIXTURE_PATH },
    {
      openFile: async (path) => {
        assert.equal(path, FILE_FIXTURE_PATH);
        return fileAttempt.handle;
      },
      fetch: noFetch,
    },
  );
  const linkResult = await previewImport(
    { kind: "link", url: LINK_FIXTURE_URL },
    {
      openFile: noOpenFile,
      fetch: async (input, init) => {
        assert.equal(String(input), LINK_FIXTURE_URL);
        assert.equal(init?.redirect, "manual");
        assert.equal(init?.credentials, "omit");
        return linkAttempt.response;
      },
    },
  );

  assert.deepEqual(fileResult, linkResult);
  assertPreviewMatchesOnly(
    fileResult,
    "1.0.0",
    V1_TEXT,
    V1_EXPECTED_ROWS,
    V1_MARKERS,
    V2_MARKERS,
  );
  assert.equal(fileAttempt.returnCalls, 0);
  assert.equal(linkAttempt.cancelCalls, 0);
});

test("control: cancellation before reading skips I/O and allows fresh replacement review", async () => {
  // File
  {
    const controller = new AbortController();
    controller.abort();
    const seenPaths = [];
    const replacement = createControlledFileAttempt([
      () => Promise.resolve({ done: false, value: enc.encode(V2_CHUNK_1) }),
      () => Promise.resolve({ done: false, value: enc.encode(V2_CHUNK_2) }),
    ]);

    const deps = {
      openFile: async (path) => {
        seenPaths.push(path);
        return replacement.handle;
      },
      fetch: noFetch,
    };

    const cancelled = await previewImport(
      { kind: "file", path: FILE_FIXTURE_PATH },
      deps,
      { signal: controller.signal },
    );
    assert.deepEqual(seenPaths, []);
    assertCancelledWithoutPartialReview(cancelled, V1_MARKERS);

    const fresh = await previewImport(
      { kind: "file", path: FILE_FIXTURE_PATH },
      deps,
    );
    assert.deepEqual(seenPaths, [FILE_FIXTURE_PATH]);
    assert.equal(replacement.returnCalls, 0);
    assertPreviewMatchesOnly(
      fresh,
      "2.0.0",
      V2_TEXT,
      V2_EXPECTED_ROWS,
      V2_MARKERS,
      V1_MARKERS,
    );
  }

  // Link
  {
    const controller = new AbortController();
    controller.abort();
    const seenUrls = [];
    const replacement = createControlledLinkAttempt([
      () => Promise.resolve({ done: false, value: enc.encode(V2_CHUNK_1) }),
      () => Promise.resolve({ done: false, value: enc.encode(V2_CHUNK_2) }),
    ]);

    const deps = {
      openFile: noOpenFile,
      fetch: async (input, init) => {
        assert.equal(init?.redirect, "manual");
        assert.equal(init?.credentials, "omit");
        seenUrls.push(String(input));
        return replacement.response;
      },
    };

    const cancelled = await previewImport(
      { kind: "link", url: LINK_FIXTURE_URL },
      deps,
      { signal: controller.signal },
    );
    assert.deepEqual(seenUrls, []);
    assertCancelledWithoutPartialReview(cancelled, V1_MARKERS);

    const fresh = await previewImport(
      { kind: "link", url: LINK_FIXTURE_URL },
      deps,
    );
    assert.deepEqual(seenUrls, [LINK_FIXTURE_URL]);
    assert.equal(replacement.cancelCalls, 0);
    assertPreviewMatchesOnly(
      fresh,
      "2.0.0",
      V2_TEXT,
      V2_EXPECTED_ROWS,
      V2_MARKERS,
      V1_MARKERS,
    );
  }
});

for (const order of [
  "cancelled-finishes-first",
  "replacement-finishes-first",
]) {
  test(`file: cancel after first complete-looking item then review v2 at same path (${order})`, async () => {
    const v1PendingFinal = createDeferred();
    const v2Chunk1 = createDeferred();
    const v2Chunk2 = createDeferred();
    const v2End = createDeferred();

    const first = createControlledFileAttempt([
      () => Promise.resolve({ done: false, value: enc.encode(V1_CHUNK_1) }),
      () => v1PendingFinal.promise,
    ]);
    const second = createControlledFileAttempt([
      () => v2Chunk1.promise,
      () => v2Chunk2.promise,
      () => v2End.promise,
    ]);

    const seenPaths = [];
    const deps = {
      openFile: async (path) => {
        seenPaths.push(path);
        return seenPaths.length === 1 ? first.handle : second.handle;
      },
      fetch: noFetch,
    };

    const controller = new AbortController();
    const firstPromise = previewImport(
      { kind: "file", path: FILE_FIXTURE_PATH },
      deps,
      { signal: controller.signal, timeoutMs: 5000 },
    );

    // Wait until the first complete-looking item was delivered and final row read is pending.
    await first.waitForPull(1);
    controller.abort();
    await first.cleanupStarted.promise;

    // Immediately start a fresh review of v2 at the exact same fixture path.
    const secondPromise = previewImport(
      { kind: "file", path: FILE_FIXTURE_PATH },
      deps,
      { timeoutMs: 5000 },
    );
    await second.waitForPull(0);

    if (order === "cancelled-finishes-first") {
      first.cleanupFinished.resolve();
      v1PendingFinal.resolve({ done: false, value: enc.encode(V1_CHUNK_2) });
      const firstResult = await firstPromise;
      assertCancelledWithoutPartialReview(firstResult, V1_MARKERS);

      v2Chunk1.resolve({ done: false, value: enc.encode(V2_CHUNK_1) });
      v2Chunk2.resolve({ done: false, value: enc.encode(V2_CHUNK_2) });
      v2End.resolve({ done: true, value: undefined });
      const secondResult = await secondPromise;
      assertPreviewMatchesOnly(
        secondResult,
        "2.0.0",
        V2_TEXT,
        V2_EXPECTED_ROWS,
        V2_MARKERS,
        V1_MARKERS,
      );
    } else {
      v2Chunk1.resolve({ done: false, value: enc.encode(V2_CHUNK_1) });
      v2Chunk2.resolve({ done: false, value: enc.encode(V2_CHUNK_2) });
      v2End.resolve({ done: true, value: undefined });
      const secondResult = await secondPromise;
      assertPreviewMatchesOnly(
        secondResult,
        "2.0.0",
        V2_TEXT,
        V2_EXPECTED_ROWS,
        V2_MARKERS,
        V1_MARKERS,
      );

      first.cleanupFinished.resolve();
      v1PendingFinal.resolve({ done: false, value: enc.encode(V1_CHUNK_2) });
      const firstResult = await firstPromise;
      assertCancelledWithoutPartialReview(firstResult, V1_MARKERS);
    }

    assert.deepEqual(seenPaths, [FILE_FIXTURE_PATH, FILE_FIXTURE_PATH]);
    assert.equal(first.returnCalls, 1);
    assert.equal(second.returnCalls, 0);
  });

  test(`link: cancel after first complete-looking item then review v2 at same URL (${order})`, async () => {
    const v1PendingFinal = createDeferred();
    const v2Chunk1 = createDeferred();
    const v2Chunk2 = createDeferred();
    const v2End = createDeferred();

    const first = createControlledLinkAttempt([
      () => Promise.resolve({ done: false, value: enc.encode(V1_CHUNK_1) }),
      () => v1PendingFinal.promise,
    ]);
    const second = createControlledLinkAttempt([
      () => v2Chunk1.promise,
      () => v2Chunk2.promise,
      () => v2End.promise,
    ]);

    const seenUrls = [];
    const deps = {
      openFile: noOpenFile,
      fetch: async (input, init) => {
        assert.equal(init?.redirect, "manual");
        assert.equal(init?.credentials, "omit");
        seenUrls.push(String(input));
        return seenUrls.length === 1 ? first.response : second.response;
      },
    };

    const controller = new AbortController();
    const firstPromise = previewImport(
      { kind: "link", url: LINK_FIXTURE_URL },
      deps,
      { signal: controller.signal, timeoutMs: 5000 },
    );

    // Wait until the first complete-looking item was delivered and final row read is pending.
    await first.waitForRead(1);
    controller.abort();
    await first.cleanupStarted.promise;

    // Immediately start a fresh review of v2 at the exact same fixture URL.
    const secondPromise = previewImport(
      { kind: "link", url: LINK_FIXTURE_URL },
      deps,
      { timeoutMs: 5000 },
    );
    await second.waitForRead(0);

    if (order === "cancelled-finishes-first") {
      first.cleanupFinished.resolve();
      v1PendingFinal.resolve({ done: false, value: enc.encode(V1_CHUNK_2) });
      const firstResult = await firstPromise;
      assertCancelledWithoutPartialReview(firstResult, V1_MARKERS);

      v2Chunk1.resolve({ done: false, value: enc.encode(V2_CHUNK_1) });
      v2Chunk2.resolve({ done: false, value: enc.encode(V2_CHUNK_2) });
      v2End.resolve({ done: true, value: undefined });
      const secondResult = await secondPromise;
      assertPreviewMatchesOnly(
        secondResult,
        "2.0.0",
        V2_TEXT,
        V2_EXPECTED_ROWS,
        V2_MARKERS,
        V1_MARKERS,
      );
    } else {
      v2Chunk1.resolve({ done: false, value: enc.encode(V2_CHUNK_1) });
      v2Chunk2.resolve({ done: false, value: enc.encode(V2_CHUNK_2) });
      v2End.resolve({ done: true, value: undefined });
      const secondResult = await secondPromise;
      assertPreviewMatchesOnly(
        secondResult,
        "2.0.0",
        V2_TEXT,
        V2_EXPECTED_ROWS,
        V2_MARKERS,
        V1_MARKERS,
      );

      first.cleanupFinished.resolve();
      v1PendingFinal.resolve({ done: false, value: enc.encode(V1_CHUNK_2) });
      const firstResult = await firstPromise;
      assertCancelledWithoutPartialReview(firstResult, V1_MARKERS);
    }

    assert.deepEqual(seenUrls, [LINK_FIXTURE_URL, LINK_FIXTURE_URL]);
    assert.equal(first.cancelCalls, 1);
    assert.equal(second.cancelCalls, 0);
  });
}
