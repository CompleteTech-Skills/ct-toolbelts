import test from "node:test";
import assert from "node:assert/strict";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  OPEN_PENDING_REQUEST_ACTION as REVIEW_OPEN_ACTION,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  FILTER_PENDING_OPERATIONS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  countPendingOperations,
  filterPendingByOperation,
  pendingReviewOperationView,
  readPendingOperationAction,
} from "../packages/picker/src/pending-review-operation-navigation.ts";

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

function makeQueueWithDownloadAndLoad() {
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

  return { clock, queue, downloadReq, loadReq, approvedReq, refusedReq };
}

function reopenQueue(queue) {
  const saved = JSON.parse(JSON.stringify(queue.snapshot()));
  const clock = makeClock("2026-12-30T14:00:00.000Z");
  return createWaitingRequests({
    now: clock.now,
    newId: makeIds("reopened"),
    saved,
  });
}

test("shows waiting download alongside load for same item with counts, identity, version, and reason", () => {
  const { queue, downloadReq, loadReq, approvedReq, refusedReq } =
    makeQueueWithDownloadAndLoad();

  assert.equal(OPEN_PENDING_REQUEST_ACTION, REVIEW_OPEN_ACTION);

  const state = pendingReviewOperationView(queue);
  assert.equal(state.filter, "all");
  assert.deepEqual(state.counts, { all: 2, download: 1, load: 1 });
  assert.deepEqual(
    state.requests.map((entry) => entry.id),
    [downloadReq.id, loadReq.id],
  );
  assert.equal(Object.isFrozen(state), true);
  assert.equal(Object.isFrozen(state.counts), true);
  assert.equal(Object.isFrozen(state.requests), true);

  assert.equal(state.view.title, "Pending requests by operation");
  assert.deepEqual(accessibilityProblems(state.view), []);

  const html = renderNodes(state.view.body);
  assert.match(html, /All operations \(2\)/);
  assert.match(html, /Download \(1\)/);
  assert.match(html, /Load \(1\)/);
  assert.match(html, /name="operation" value="all" checked/);
  assert.match(html, /Writer Skill \(skill:writer\)/);
  assert.match(html, /1\.2\.0/);
  assert.match(html, /First download needs approval/);
  assert.match(html, /Loading this version needs approval/);
  assert.match(html, new RegExp(downloadReq.id));
  assert.match(html, new RegExp(loadReq.id));
  assert.doesNotMatch(html, new RegExp(approvedReq.id));
  assert.doesNotMatch(html, new RegExp(refusedReq.id));
  assert.ok(html.indexOf(downloadReq.id) < html.indexOf(loadReq.id));

  const page = renderPage(state.view);
  assert.match(page, /<fieldset>/);
  assert.match(page, /<legend>Filter by operation<\/legend>/);
  assert.match(page, /aria-live="polite"/);
});

test("filtering by operation preserves queue order and never answers, dismisses, or grants requests", () => {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const firstLoad = queue.add({
    kind: "approval",
    itemId: "skill:alpha",
    itemName: "Alpha Skill",
    version: "1.0.0",
    operation: "load",
    reason: "First load waiting",
  });
  clock.advanceMs(30_000);
  const firstDownload = queue.add({
    kind: "approval",
    itemId: "skill:beta",
    itemName: "Beta Skill",
    version: "2.0.0",
    operation: "download",
    reason: "Download waiting",
  });
  clock.advanceMs(30_000);
  const secondLoad = queue.add({
    kind: "score",
    itemId: "skill:alpha",
    itemName: "Alpha Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Second load waiting for same item",
  });

  const beforeSnapshot = JSON.stringify(queue.snapshot());
  assert.deepEqual(countPendingOperations(queue.list()), {
    all: 3,
    download: 1,
    load: 2,
  });

  const filteredLoad = readPendingOperationAction(
    {
      action: [FILTER_PENDING_OPERATIONS_ACTION],
      operation: ["load"],
    },
    queue,
    "all",
  );
  assert.equal(filteredLoad.status, "filtered");
  assert.equal(filteredLoad.filter, "load");
  assert.deepEqual(filteredLoad.counts, { all: 3, download: 1, load: 2 });
  assert.deepEqual(
    filteredLoad.requests.map((entry) => entry.id),
    [firstLoad.id, secondLoad.id],
  );
  assert.deepEqual(accessibilityProblems(filteredLoad.view), []);

  const loadHtml = renderNodes(filteredLoad.view.body);
  assert.match(loadHtml, /name="operation" value="load" checked/);
  assert.ok(loadHtml.indexOf(firstLoad.id) < loadHtml.indexOf(secondLoad.id));
  assert.match(loadHtml, /First load waiting/);
  assert.match(loadHtml, /Second load waiting for same item/);
  assert.doesNotMatch(loadHtml, /Download waiting/);

  const filteredDownload = filterPendingByOperation(queue, "download");
  assert.deepEqual(
    filteredDownload.map((entry) => entry.id),
    [firstDownload.id],
  );

  assert.equal(JSON.stringify(queue.snapshot()), beforeSnapshot);
  assert.equal(queue.take(firstLoad.id, firstLoad), false);
  assert.equal(queue.take(firstDownload.id, firstDownload), false);
  assert.equal(queue.take(secondLoad.id, secondLoad), false);
});

test("selection routes back to the existing review identifier", () => {
  const { queue, downloadReq, loadReq } = makeQueueWithDownloadAndLoad();
  const beforeSnapshot = JSON.stringify(queue.snapshot());

  const values = {
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [loadReq.id],
    operation: ["load"],
  };

  const opResult = readPendingOperationAction(values, queue, "load");
  const reviewResult = readPendingRequestSelection(values, queue);

  assert.equal(opResult.status, "open");
  assert.equal(reviewResult.status, "open");
  assert.equal(opResult.filter, "load");
  assert.equal(opResult.request.id, loadReq.id);
  assert.deepEqual(opResult.request, reviewResult.request);
  assert.equal(opResult.request.status, "waiting");

  assert.equal(JSON.stringify(queue.snapshot()), beforeSnapshot);
  assert.equal(queue.take(downloadReq.id, downloadReq), false);
  assert.equal(queue.take(loadReq.id, loadReq), false);
});

test("return after a queue reopen restores waiting requests, counts, and filter", () => {
  const { queue, downloadReq, loadReq } = makeQueueWithDownloadAndLoad();
  const reopened = reopenQueue(queue);

  const reopenedDownloadView = pendingReviewOperationView(reopened, {
    filter: "download",
    notice: "Returned to pending requests.",
  });
  assert.equal(reopenedDownloadView.filter, "download");
  assert.deepEqual(reopenedDownloadView.counts, {
    all: 2,
    download: 1,
    load: 1,
  });
  assert.deepEqual(
    reopenedDownloadView.requests.map((entry) => entry.id),
    [downloadReq.id],
  );
  assert.deepEqual(accessibilityProblems(reopenedDownloadView.view), []);
  assert.match(
    reopenedDownloadView.view.announcement ?? "",
    /Returned to pending requests\./,
  );

  const reopenLoad = readPendingOperationAction(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [loadReq.id],
      operation: ["all"],
    },
    reopened,
    "all",
  );
  assert.equal(reopenLoad.status, "open");
  assert.equal(reopenLoad.request.id, loadReq.id);
  assert.equal(reopenLoad.request.status, "waiting");
});

test("disappearance of the selected request refreshes view and reports stale-or-missing", () => {
  const { queue, downloadReq, loadReq } = makeQueueWithDownloadAndLoad();

  assert.deepEqual(queue.answer(downloadReq.id, "yes", "person"), {
    status: "answered",
  });

  const stale = readPendingOperationAction(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id],
      operation: ["download"],
    },
    queue,
    "download",
  );

  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-or-missing");
  assert.equal(stale.filter, "download");
  assert.deepEqual(stale.counts, { all: 1, download: 0, load: 1 });
  assert.match(stale.message, /no longer waiting/i);
  assert.deepEqual(accessibilityProblems(stale.view), []);

  const html = renderNodes(stale.view.body);
  assert.match(html, /No unanswered download requests are waiting\./);
  assert.match(html, /1 other unanswered request is still waiting\./);
  assert.match(html, /Show all operations/);

  const remaining = filterPendingByOperation(queue, "all");
  assert.deepEqual(
    remaining.map((entry) => entry.id),
    [loadReq.id],
  );
});

test("empty operation group and empty queue stay accessible and preserve waiting items", () => {
  const clock = makeClock();
  const singleQueue = createWaitingRequests({
    now: clock.now,
    newId: makeIds(),
  });
  const onlyDownload = singleQueue.add({
    kind: "approval",
    itemId: "skill:solo",
    itemName: "Solo Skill",
    version: "3.1.0",
    operation: "download",
    reason: "Needs approval before download",
  });

  const beforeSnapshot = JSON.stringify(singleQueue.snapshot());
  const emptyLoad = pendingReviewOperationView(singleQueue, { filter: "load" });
  assert.equal(emptyLoad.filter, "load");
  assert.deepEqual(emptyLoad.counts, { all: 1, download: 1, load: 0 });
  assert.deepEqual(emptyLoad.requests, []);
  assert.deepEqual(accessibilityProblems(emptyLoad.view), []);

  const emptyLoadHtml = renderNodes(emptyLoad.view.body);
  assert.match(emptyLoadHtml, /Load unanswered requests: 0/);
  assert.match(emptyLoadHtml, /No unanswered load requests are waiting\./);
  assert.match(emptyLoadHtml, /Show all operations/);
  assert.equal(JSON.stringify(singleQueue.snapshot()), beforeSnapshot);
  assert.equal(singleQueue.take(onlyDownload.id, onlyDownload), false);

  const emptyQueue = createWaitingRequests({
    now: clock.now,
    newId: makeIds("empty"),
  });
  const emptyAll = pendingReviewOperationView(emptyQueue);
  assert.deepEqual(emptyAll.counts, { all: 0, download: 0, load: 0 });
  assert.deepEqual(emptyAll.requests, []);
  assert.deepEqual(accessibilityProblems(emptyAll.view), []);
  assert.match(
    renderNodes(emptyAll.view.body),
    /There are no unanswered requests waiting for your review\./,
  );
});

test("closing or sending invalid actions never answers, dismisses, or grants requests", () => {
  const { queue, downloadReq, loadReq } = makeQueueWithDownloadAndLoad();
  const beforeSnapshot = JSON.stringify(queue.snapshot());

  const closed = readPendingOperationAction(
    {
      action: [CANCEL_PENDING_REQUESTS_ACTION],
      operation: ["download"],
    },
    queue,
    "download",
  );
  assert.equal(closed.status, "cancelled");
  assert.equal(closed.filter, "download");
  assert.deepEqual(closed.counts, { all: 2, download: 1, load: 1 });
  assert.deepEqual(accessibilityProblems(closed.view), []);

  const badFilter = readPendingOperationAction(
    {
      action: [FILTER_PENDING_OPERATIONS_ACTION],
      operation: ["delete-all"],
    },
    queue,
    "load",
  );
  assert.equal(badFilter.status, "refreshed");
  assert.equal(badFilter.reason, "invalid-selection");
  assert.equal(badFilter.filter, "load");

  const multiFilter = readPendingOperationAction(
    {
      action: [FILTER_PENDING_OPERATIONS_ACTION],
      operation: ["download", "load"],
    },
    queue,
    "all",
  );
  assert.equal(multiFilter.status, "refreshed");
  assert.equal(multiFilter.reason, "invalid-selection");
  assert.equal(multiFilter.filter, "all");

  const badAction = readPendingOperationAction(
    {
      action: ["approve-all"],
      requestId: [downloadReq.id],
    },
    queue,
    "all",
  );
  assert.equal(badAction.status, "refreshed");
  assert.equal(badAction.reason, "invalid-selection");

  const nullValues = readPendingOperationAction(null, queue, "download");
  assert.equal(nullValues.status, "refreshed");
  assert.equal(nullValues.reason, "invalid-selection");
  assert.equal(nullValues.filter, "download");

  assert.equal(JSON.stringify(queue.snapshot()), beforeSnapshot);
  assert.equal(queue.take(downloadReq.id, downloadReq), false);
  assert.equal(queue.take(loadReq.id, loadReq), false);
});

test("cleans unsafe control characters in rendered request fields and notices", () => {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });
  queue.add({
    kind: "approval",
    itemId: "skill:rtl\u202e",
    itemName: "Safe\u202eName",
    version: "1.0.0\u200f",
    operation: "download",
    reason: "Waiting\u0007reason",
  });

  const state = pendingReviewOperationView(queue, {
    notice: "Notice\u202etext",
  });
  const html = renderNodes(state.view.body);
  assert.doesNotMatch(html, /[\u202e\u200f\u0007]/);
  assert.match(html, /SafeName/);
  assert.match(html, /Waitingreason/);
  assert.match(html, /Noticetext/);
  assert.deepEqual(accessibilityProblems(state.view), []);
});
