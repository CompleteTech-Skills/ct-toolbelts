import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
    advanceMs(ms) {
      time += ms;
    },
  };
}

function makeIds(prefix = "req") {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

function makeSyntheticQueue() {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const downloadReq = queue.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "download",
    reason: "First download needs approval",
  });

  clock.advanceMs(60_000);

  const loadReq = queue.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "load",
    reason: "Loading this version needs approval",
  });

  clock.advanceMs(60_000);

  const approvedReq = queue.add({
    kind: "score",
    itemId: "skill:already-yes",
    itemName: "Already Approved",
    version: "0.9.0",
    operation: "load",
    reason: "Score check was approved",
  });
  assert.deepEqual(queue.answer(approvedReq.id, "yes", "person"), {
    status: "answered",
  });

  clock.advanceMs(60_000);

  const refusedReq = queue.add({
    kind: "flagged",
    itemId: "skill:already-no",
    itemName: "Already Refused",
    version: "2.0.0",
    operation: "download",
    reason: "Flagged item was refused",
  });
  assert.deepEqual(queue.answer(refusedReq.id, "no", "person"), {
    status: "answered",
  });

  return {
    clock,
    queue,
    downloadReq,
    loadReq,
    approvedReq,
    refusedReq,
  };
}

function restoreFromSnapshot(queue) {
  const saved = JSON.parse(JSON.stringify(queue.snapshot()));
  const clock = makeClock("2026-12-30T12:00:00.000Z");
  return createWaitingRequests({
    now: clock.now,
    newId: makeIds("later"),
    saved,
  });
}

test("restored snapshot lists only waiting requests with operation, item, version, reason, and time", () => {
  const { queue, downloadReq, loadReq, approvedReq, refusedReq } =
    makeSyntheticQueue();
  const restored = restoreFromSnapshot(queue);

  const pending = listPendingRequests(restored);
  assert.deepEqual(
    pending.map((entry) => entry.id),
    [downloadReq.id, loadReq.id],
  );
  assert.equal(Object.isFrozen(pending), true);
  assert.equal(Object.isFrozen(pending[0]), true);

  const view = pendingRequestReviewView(restored);
  assert.equal(view.title, "Pending requests");
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderNodes(view.body);
  assert.match(html, /Unanswered requests: 2/);
  assert.match(html, /Download/);
  assert.match(html, /Load/);
  assert.match(html, /Writer Skill/);
  assert.match(html, /1\.2\.0/);
  assert.match(html, /First download needs approval/);
  assert.match(html, /Loading this version needs approval/);
  assert.match(html, /2026-12-30T10:00:00\.000Z/);
  assert.match(html, /2026-12-30T10:01:00\.000Z/);
  assert.ok(html.includes(`name="requestId" value="${downloadReq.id}"`));
  assert.ok(html.includes(`name="requestId" value="${loadReq.id}"`));
  assert.doesNotMatch(html, /Already Approved/);
  assert.doesNotMatch(html, /Already Refused/);
  assert.ok(!html.includes(approvedReq.id));
  assert.ok(!html.includes(refusedReq.id));

  const page = renderPage(view);
  assert.match(page, /<title>Pending requests<\/title>/);
});

test("distinguishes a download from a load of the same version and opens only the matching request ID", () => {
  const { queue, downloadReq, loadReq } = makeSyntheticQueue();
  const restored = restoreFromSnapshot(queue);

  const openDownload = readPendingRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id],
    },
    restored,
  );
  assert.equal(openDownload.status, "open");
  assert.equal(openDownload.request.id, downloadReq.id);
  assert.equal(openDownload.request.operation, "download");
  assert.equal(openDownload.request.version, "1.2.0");
  assert.equal(openDownload.request.status, "waiting");
  assert.equal(openDownload.request.answeredAt, null);
  assert.equal(Object.isFrozen(openDownload.request), true);

  const openLoad = readPendingRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [loadReq.id],
    },
    restored,
  );
  assert.equal(openLoad.status, "open");
  assert.equal(openLoad.request.id, loadReq.id);
  assert.equal(openLoad.request.operation, "load");
  assert.equal(openLoad.request.version, "1.2.0");
  assert.equal(openLoad.request.status, "waiting");
  assert.equal(openLoad.request.answeredAt, null);

  // Viewing and selecting are navigation only; both remain unanswered in the queue
  assert.deepEqual(
    restored.list().map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [
      [downloadReq.id, "waiting", null],
      [loadReq.id, "waiting", null],
    ],
  );
});

test("rechecks the queue before returning a selection so resolved or missing IDs refresh the list", () => {
  const { queue, downloadReq, loadReq } = makeSyntheticQueue();
  const restored = restoreFromSnapshot(queue);

  // Render while both are waiting
  pendingRequestReviewView(restored);

  // Download request is answered elsewhere before the person clicks it
  assert.deepEqual(restored.answer(downloadReq.id, "yes", "person"), {
    status: "answered",
  });

  const stale = readPendingRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id],
    },
    restored,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(stale.view), []);

  const staleHtml = renderNodes(stale.view.body);
  assert.match(staleHtml, /no longer waiting/i);
  assert.match(staleHtml, /Unanswered requests: 1/);
  assert.ok(!staleHtml.includes(`value="${downloadReq.id}"`));
  assert.ok(staleHtml.includes(`value="${loadReq.id}"`));

  // Missing request ID also refreshes the list
  const missing = readPendingRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: ["req-does-not-exist"],
    },
    restored,
  );
  assert.equal(missing.status, "refreshed");
  assert.equal(missing.reason, "stale-or-missing");
  assert.ok(renderNodes(missing.view.body).includes(`value="${loadReq.id}"`));

  // The remaining unanswered request is still waiting and untouched
  const loadAfter = restored.list().find((entry) => entry.id === loadReq.id);
  assert.equal(loadAfter.status, "waiting");
  assert.equal(loadAfter.answeredAt, null);
});

test("invalid selections and cancellation leave all unanswered requests waiting", () => {
  const { queue, downloadReq, loadReq } = makeSyntheticQueue();
  const restored = restoreFromSnapshot(queue);

  const invalidPayloads = [
    null,
    undefined,
    {},
    { action: [OPEN_PENDING_REQUEST_ACTION] },
    { action: [OPEN_PENDING_REQUEST_ACTION], requestId: [] },
    { action: [OPEN_PENDING_REQUEST_ACTION], requestId: ["   "] },
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id, loadReq.id],
    },
    { action: ["answer-yes"], requestId: [downloadReq.id] },
    { action: ["approve-belt"], requestId: [downloadReq.id] },
    {
      action: [OPEN_PENDING_REQUEST_ACTION, CANCEL_PENDING_REQUESTS_ACTION],
      requestId: [downloadReq.id],
    },
  ];

  for (const payload of invalidPayloads) {
    const result = readPendingRequestSelection(payload, restored);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
    assert.deepEqual(accessibilityProblems(result.view), []);
  }

  const cancelled = readPendingRequestSelection(
    { action: [CANCEL_PENDING_REQUESTS_ACTION] },
    restored,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelled.view), []);
  assert.match(renderNodes(cancelled.view.body), /Unanswered requests: 2/);

  // Neither invalid selections nor cancellation answered or consumed any entry
  assert.deepEqual(
    restored.list().map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [
      [downloadReq.id, "waiting", null],
      [loadReq.id, "waiting", null],
    ],
  );
});

test("empty queue renders an accessible empty state", () => {
  const clock = makeClock();
  const empty = createWaitingRequests({ now: clock.now, newId: makeIds() });

  assert.deepEqual(listPendingRequests(empty), []);
  const view = pendingRequestReviewView(empty);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(renderNodes(view.body), /no unanswered requests/i);
  assert.doesNotMatch(renderNodes(view.body), /name="requestId"/);
});

test("escapes hostile text and strips control and bidi characters", () => {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });
  queue.add({
    kind: "approval",
    itemId: "skill:hostile",
    itemName: "<script>alert('x')</script>\u202e\x00",
    version: "1.0.0-<b>bad</b>",
    operation: "download",
    reason: "<img src=x onerror=alert(1)>\u2066hidden\u2069",
  });

  const html = renderNodes(pendingRequestReviewView(queue).body);
  assert.doesNotMatch(html, /<script>|<img|<b>bad/i);
  assert.doesNotMatch(
    html,
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u,
  );
  assert.match(html, /&lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;hidden/);
});

test("orders requests with identical timestamps deterministically by request id", () => {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds("z") });
  const first = queue.add({
    kind: "approval",
    itemId: "skill:same",
    itemName: "Same Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Load needs approval",
  });
  const second = queue.add({
    kind: "approval",
    itemId: "skill:same",
    itemName: "Same Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Download needs approval",
  });

  const pending = listPendingRequests(queue);
  assert.deepEqual(
    pending.map((entry) => entry.id),
    [first.id, second.id],
  );
});

test("source performs navigation only without calling answer, take, or add", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "pending-request-review.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\.\s*add\s*\(/);
  assert.doesNotMatch(source, /packages\/server|\.\.\/\.\.\/server/);
});
