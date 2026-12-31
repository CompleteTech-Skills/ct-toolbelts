import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";

const encoder = new TextEncoder();
const URL = "https://example.test/concurrent-belt.yaml";
const COMMIT_A = "a1".repeat(20);
const COMMIT_B = "b2".repeat(20);
const FP_A = `sha256:${"c3".repeat(32)}`;
const FP_B = `sha256:${"d4".repeat(32)}`;
const YAML = `format_version: 1
name: concurrent-belt
version: 1.0.0
description: Concurrent reader fixture.
items:
  - kind: skill
    name: first-skill
    repo: github.com/example/first
    path: skills/first
    commit: ${COMMIT_A}
  - kind: tool
    server: first-server
    package: npm:@example/first-tool@1.0.0
    tools:
      - name: first_tool
        fingerprint: ${FP_A}
  - kind: skill
    name: second-skill
    repo: github.com/example/second
    path: skills/second
    commit: ${COMMIT_B}
  - kind: tool
    server: second-server
    url: https://tools.example.test/mcp
    tools:
      - name: second_tool
        fingerprint: ${FP_B}
`;
const bytes = encoder.encode(YAML);

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

function controlledReader(kind) {
  const pulls = [];
  let pullCount = 0;
  let pullChanged = deferred();
  const notePull = () => {
    pullCount++;
    pullChanged.resolve();
    pullChanged = deferred();
  };
  let controller;
  let cancelCalls = 0;
  let returnCalls = 0;
  const cancelled = deferred();
  const iterator = {
    next() {
      const pull = deferred();
      pulls.push(pull);
      notePull();
      return pull.promise;
    },
    return() {
      returnCalls++;
      return { done: true };
    },
  };
  const body = new ReadableStream({
    start(value) {
      controller = value;
    },
    pull() {
      notePull();
    },
    cancel() {
      cancelCalls++;
      cancelled.resolve();
    },
  });

  return {
    response: new Response(body),
    chunks: { [Symbol.asyncIterator]: () => iterator },
    async waitForPull(count) {
      while (pullCount < count) await pullChanged.promise;
    },
    push(chunk) {
      if (kind === "link") controller.enqueue(chunk);
      else {
        const pull = pulls.shift();
        pull.resolve({ done: false, value: chunk });
      }
    },
    async finish() {
      if (kind === "link") controller.close();
      else {
        while (pulls.length === 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        const pull = pulls.shift();
        pull.resolve({ done: true, value: undefined });
      }
    },
    get cancelCalls() {
      return cancelCalls;
    },
    get returnCalls() {
      return returnCalls;
    },
    cancelled: cancelled.promise,
  };
}

function depsFor(kind, queue) {
  return {
    openFile: async () => {
      assert.equal(kind, "file");
      return { isFile: true, chunks: queue.shift().chunks };
    },
    fetch: async (input, init) => {
      assert.equal(kind, "link");
      assert.equal(String(input), URL);
      assert.equal(init.redirect, "manual");
      return queue.shift().response;
    },
  };
}

function assertCancelled(result) {
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "cancelled");
  assert.equal(Object.hasOwn(result, "rows"), false);
  assert.equal(Object.hasOwn(result, "text"), false);
  const view = importReviewView(result);
  assert.equal(JSON.stringify(view).includes("first-skill"), false);
  assert.equal(JSON.stringify(view).includes("first_tool"), false);
}

function assertOrderedPreview(result) {
  assert.equal(result.status, "preview");
  assert.deepEqual(
    result.rows.map((row) => `${row.kind}:${row.name ?? row.tool}`),
    [
      "skill:first-skill",
      "tool:first_tool",
      "skill:second-skill",
      "tool:second_tool",
    ],
  );
  const rendered = JSON.stringify(importReviewView(result));
  let previous = -1;
  for (const marker of [
    "first-skill",
    "first_tool",
    "second-skill",
    "second_tool",
  ]) {
    const position = rendered.indexOf(marker);
    assert.ok(position > previous, `${marker} should remain in review order`);
    previous = position;
  }
}

for (const kind of ["link", "file"]) {
  for (const cancelledIndex of [0, 1]) {
    test(`${kind}: concurrent reads isolate cancellation of reader ${cancelledIndex + 1}`, async () => {
      const firstCut = 37;
      const secondCut = 91;
      const attempts = [controlledReader(kind), controlledReader(kind)];
      const queue = [...attempts];
      const deps = depsFor(kind, queue);
      const controllers = [new AbortController(), new AbortController()];
      const source =
        kind === "file"
          ? { kind, path: "/fixture/belt.yaml" }
          : { kind, url: URL };
      const promises = attempts.map((_, index) =>
        previewImport(source, deps, {
          signal: controllers[index].signal,
          timeoutMs: 5000,
        }),
      );

      await Promise.all(attempts.map((reader) => reader.waitForPull(1)));
      attempts[0].push(bytes.slice(0, firstCut));
      attempts[1].push(bytes.slice(0, secondCut));
      await Promise.all(attempts.map((reader) => reader.waitForPull(2)));

      const successfulIndex = 1 - cancelledIndex;
      controllers[cancelledIndex].abort();
      if (kind === "link") await attempts[cancelledIndex].cancelled;
      else {
        // The async iterator is returned as cancellation reaches its own pending next().
        while (attempts[cancelledIndex].returnCalls === 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
      assert.equal(attempts[successfulIndex].cancelCalls, 0);
      assert.equal(attempts[successfulIndex].returnCalls, 0);

      attempts[successfulIndex].push(
        bytes.slice(successfulIndex === 0 ? firstCut : secondCut),
      );
      await attempts[successfulIndex].waitForPull(3);
      await attempts[successfulIndex].finish();
      const successful = await promises[successfulIndex];
      assertOrderedPreview(successful);
      assert.equal(attempts[successfulIndex].cancelCalls, 0);
      assert.equal(attempts[successfulIndex].returnCalls, 0);

      const cancelled = await promises[cancelledIndex];
      assertCancelled(cancelled);
      assert.equal(
        attempts[cancelledIndex].cancelCalls,
        kind === "link" ? 1 : 0,
      );
      assert.equal(
        attempts[cancelledIndex].returnCalls,
        kind === "file" ? 1 : 0,
      );

      const retryReader = controlledReader(kind);
      const retry = previewImport(source, depsFor(kind, [retryReader]), {
        timeoutMs: 5000,
      });
      await retryReader.waitForPull(1);
      retryReader.push(bytes);
      await retryReader.waitForPull(2);
      await retryReader.finish();
      const retried = await retry;
      assertOrderedPreview(retried);
      assert.equal(
        importPreviewBinding(retried),
        importPreviewBinding(successful),
      );
    });
  }
}
