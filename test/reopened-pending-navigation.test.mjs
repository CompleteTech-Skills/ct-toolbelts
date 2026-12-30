import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createReopenedPendingNavigation,
} from "../packages/picker/src/reopened-pending-navigation.ts";

function memoryFiles(initial = new Map()) {
  const values = initial;
  const locks = new Map();
  let failRead = false;
  let readError = new Error("storage unavailable");
  return {
    values,
    failReads(value = true, error = new Error("storage unavailable")) {
      failRead = value;
      readError = error;
    },
    api: {
      async read(filePath) {
        if (failRead) throw readError;
        return values.has(filePath) ? values.get(filePath) : null;
      },
      async replace(filePath, text) {
        values.set(filePath, text);
      },
      async withLock(filePath, action) {
        const previous = locks.get(filePath) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
        });
        locks.set(filePath, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(filePath) === current) locks.delete(filePath);
          release();
        }
      },
    },
  };
}

let handleCounter = 0;
const waitingPath = path.resolve("settings", "waiting.json");

function makeQueue(files, options = {}) {
  const handle = ++handleCounter;
  let nextId = 0;
  return createWaitingQueueReopen({
    path: waitingPath,
    files,
    now: options.now ?? (() => new Date("2026-12-30T10:00:00.000Z")),
    newId: options.newId ?? (() => `handle-${handle}-req-${++nextId}`),
  });
}

const downloadInput = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "download",
  reason: "First download needs approval",
};

const loadInput = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "load",
  reason: "Loading this version needs approval",
};

test("opens a fresh list from saved settings and sees requests added by a second handle", async () => {
  const storage = memoryFiles();
  const firstHandle = makeQueue(storage.api);
  const secondHandle = makeQueue(storage.api, {
    now: () => new Date("2026-12-30T10:05:00.000Z"),
  });
  const nav = createReopenedPendingNavigation(firstHandle);

  const initialOpen = await nav.open();
  assert.equal(initialOpen.status, "ready");
  assert.deepEqual(accessibilityProblems(initialOpen.view), []);
  assert.match(renderNodes(initialOpen.view.body), /no unanswered requests/i);

  const addedBySecond = await secondHandle.add(downloadInput);

  const reopened = await nav.open("Queue reopened.");
  assert.equal(reopened.status, "ready");
  assert.deepEqual(accessibilityProblems(reopened.view), []);
  const html = renderNodes(reopened.view.body);
  assert.match(html, /Queue reopened\./);
  assert.match(html, /Unanswered requests: 1/);
  assert.ok(html.includes(`name="requestId" value="${addedBySecond.id}"`));
  assert.match(renderPage(reopened.view), /<title>Pending requests<\/title>/);
});

test("re-reads storage before resolving a selection and distinguishes download from load", async () => {
  const storage = memoryFiles();
  const writer = makeQueue(storage.api);
  const reader = makeQueue(storage.api);
  const downloadReq = await writer.add(downloadInput);
  const loadReq = await writer.add(loadInput);

  const nav = createReopenedPendingNavigation(reader);
  const opened = await nav.open();
  assert.equal(opened.status, "ready");

  const openDownload = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [downloadReq.id],
  });
  assert.equal(openDownload.status, "open");
  assert.equal(openDownload.request.id, downloadReq.id);
  assert.equal(openDownload.request.operation, "download");
  assert.equal(openDownload.request.status, "waiting");
  assert.equal(openDownload.request.answeredAt, null);
  assert.equal(Object.isFrozen(openDownload.request), true);

  const openLoad = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [loadReq.id],
  });
  assert.equal(openLoad.status, "open");
  assert.equal(openLoad.request.id, loadReq.id);
  assert.equal(openLoad.request.operation, "load");

  // Navigation never answers or removes waiting requests in storage.
  assert.deepEqual(
    (await writer.list()).map((entry) => [
      entry.id,
      entry.status,
      entry.answeredAt,
    ]),
    [
      [downloadReq.id, "waiting", null],
      [loadReq.id, "waiting", null],
    ],
  );
});

test("disappearance of a displayed request refreshes the view with the latest saved queue", async () => {
  const storage = memoryFiles();
  const firstHandle = makeQueue(storage.api);
  const secondHandle = makeQueue(storage.api);
  const removedReq = await firstHandle.add(downloadInput);
  const remainingReq = await firstHandle.add(loadInput);

  const nav = createReopenedPendingNavigation(firstHandle);
  const opened = await nav.open();
  assert.equal(opened.status, "ready");
  assert.ok(renderNodes(opened.view.body).includes(`value="${removedReq.id}"`));

  // Simulate the displayed request disappearing from storage and another handle adding a new one.
  const envelope = JSON.parse(storage.values.get(waitingPath));
  envelope.value.requests = envelope.value.requests.filter(
    (entry) => entry.id !== removedReq.id,
  );
  storage.values.set(waitingPath, JSON.stringify(envelope));
  const newReq = await secondHandle.add({
    ...downloadInput,
    itemId: "skill:reviewer",
    itemName: "Reviewer Skill",
  });

  const result = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [removedReq.id],
  });
  assert.equal(result.status, "refreshed");
  assert.equal(result.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(result.view), []);
  const html = renderNodes(result.view.body);
  assert.match(html, /no longer waiting/i);
  assert.match(html, /Unanswered requests: 2/);
  assert.ok(!html.includes(`value="${removedReq.id}"`));
  assert.ok(html.includes(`value="${remainingReq.id}"`));
  assert.ok(html.includes(`value="${newReq.id}"`));
});

test("cancellation reads a fresh queue and leaves all requests waiting", async () => {
  const storage = memoryFiles();
  const writer = makeQueue(storage.api);
  const req = await writer.add(downloadInput);
  const nav = createReopenedPendingNavigation(writer);

  const cancelled = await nav.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelled.view), []);
  const html = renderNodes(cancelled.view.body);
  assert.match(html, /Closed without answering/i);
  assert.ok(html.includes(`value="${req.id}"`));

  assert.deepEqual(
    (await writer.list()).map((entry) => [entry.id, entry.status]),
    [[req.id, "waiting"]],
  );
});

test("failed read shows retryable unavailable state without claiming empty queue and recovers on retry", async () => {
  const storage = memoryFiles();
  const writer = makeQueue(storage.api);
  const req = await writer.add(downloadInput);
  const nav = createReopenedPendingNavigation(writer);

  storage.failReads(true);
  const unavailable = await nav.open();
  assert.equal(unavailable.status, "unavailable");
  assert.deepEqual(accessibilityProblems(unavailable.view), []);
  const unavailableHtml = renderNodes(unavailable.view.body);
  assert.match(unavailableHtml, /unavailable/i);
  assert.match(unavailableHtml, /does not mean the queue is empty/i);
  assert.doesNotMatch(unavailableHtml, /no unanswered requests/i);
  assert.doesNotMatch(unavailableHtml, /name="requestId"/);
  assert.ok(
    unavailableHtml.includes(`value="${RETRY_PENDING_REQUESTS_ACTION}"`),
  );

  // Storage read failure during selection also returns unavailable instead of stale/empty state.
  const failedSelect = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [req.id],
  });
  assert.equal(failedSelect.status, "unavailable");

  const failedCancel = await nav.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(failedCancel.status, "unavailable");

  // Retry while still failing stays unavailable.
  const failedRetry = await nav.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(failedRetry.status, "unavailable");

  // Once storage recovers, retrying reloads the saved request.
  storage.failReads(false);
  const recovered = await nav.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(recovered.status, "ready");
  assert.deepEqual(accessibilityProblems(recovered.view), []);
  assert.ok(renderNodes(recovered.view.body).includes(`value="${req.id}"`));
});

test("damaged snapshot returns unavailable state without overwriting storage", async () => {
  const raw = '{"format":1,"value":{"format":1,"requests":[{"bad":true}]}}\n';
  const storage = memoryFiles(new Map([[waitingPath, raw]]));
  const queue = makeQueue(storage.api);
  const nav = createReopenedPendingNavigation(queue);

  const result = await nav.open();
  assert.equal(result.status, "unavailable");
  assert.doesNotMatch(renderNodes(result.view.body), /no unanswered requests/i);
  assert.doesNotMatch(renderNodes(result.view.body), /Invalid settings file/i);
  assert.equal(storage.values.get(waitingPath), raw);
});

test("invalid action payloads refresh without side effects", async () => {
  const storage = memoryFiles();
  const queue = makeQueue(storage.api);
  const req = await queue.add(downloadInput);
  const nav = createReopenedPendingNavigation(queue);

  const invalidPayloads = [
    null,
    undefined,
    {},
    { action: [OPEN_PENDING_REQUEST_ACTION] },
    { action: [OPEN_PENDING_REQUEST_ACTION], requestId: ["  "] },
    { action: [RETRY_PENDING_REQUESTS_ACTION, OPEN_PENDING_REQUEST_ACTION] },
    { action: ["answer-yes"], requestId: [req.id] },
  ];

  for (const payload of invalidPayloads) {
    const result = await nav.select(payload);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
    assert.deepEqual(accessibilityProblems(result.view), []);
  }
  assert.deepEqual(
    (await queue.list()).map((entry) => [entry.id, entry.status]),
    [[req.id, "waiting"]],
  );
});

test("reads a single stable immutable snapshot per operation", async () => {
  let listCalls = 0;
  const entry = {
    ...downloadInput,
    id: "snap-1",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  };
  const liveArray = [entry];
  const nav = createReopenedPendingNavigation({
    async list() {
      listCalls += 1;
      if (listCalls === 2) {
        return [];
      }
      return liveArray;
    },
  });

  const opened = await nav.open();
  assert.equal(opened.status, "ready");
  assert.equal(listCalls, 1);

  // Even if the caller mutates the original entry/array after open(), select() reads fresh once.
  entry.itemName = "Mutated";
  liveArray.length = 0;

  const missing = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["snap-1"],
  });
  assert.equal(missing.status, "refreshed");
  assert.equal(missing.reason, "stale-or-missing");
  assert.equal(listCalls, 2);
});

test("rejects non-reader queue arguments and malformed list results", async () => {
  assert.throws(() => createReopenedPendingNavigation(null), TypeError);
  assert.throws(() => createReopenedPendingNavigation({}), TypeError);

  for (const malformed of ["not-an-array", [{}], [{ status: "waiting" }]]) {
    const nav = createReopenedPendingNavigation({
      async list() {
        return malformed;
      },
    });
    const result = await nav.open();
    assert.equal(result.status, "unavailable");
    assert.match(
      renderNodes(result.view.body),
      /does not mean the queue is empty/i,
    );

    const selected = await nav.select({
      action: [RETRY_PENDING_REQUESTS_ACTION],
    });
    assert.equal(selected.status, "unavailable");
    assert.match(
      renderNodes(selected.view.body),
      /does not mean the queue is empty/i,
    );
  }
});

test("source performs read-only navigation only", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "reopened-pending-navigation.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\.\s*add\s*\(/);
  assert.doesNotMatch(source, /\.\s*replace\s*\(/);
  assert.doesNotMatch(source, /\.\s*withLock\s*\(/);
  assert.doesNotMatch(source, /packages\/server|\.\.\/\.\.\/server|loader/i);
});
