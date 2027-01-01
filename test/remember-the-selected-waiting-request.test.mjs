import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createPendingReviewPositionRecovery,
} from "../packages/picker/src/pending-review-position-recovery.ts";

function makeRequest(overrides) {
  return {
    kind: "approval",
    itemId: "skill:shared",
    itemName: "Shared Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Requires reviewer approval",
    id: "req-dup-1",
    askedAt: "2026-12-30T10:05:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function makeDeferredReader() {
  let readCount = 0;
  let pending = [];

  return {
    get readCount() {
      return readCount;
    },
    get pendingCount() {
      return pending.length;
    },
    resolveNext(entries) {
      const next = pending.shift();
      assert.ok(next, "Expected a pending deferred list() call");
      next.resolve(entries);
    },
    rejectNext(error) {
      const next = pending.shift();
      assert.ok(next, "Expected a pending deferred list() call");
      next.reject(error);
    },
    reader: {
      list() {
        readCount += 1;
        return new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      },
    },
  };
}

function snapshotRows(rows) {
  return rows.map((row) => ({
    id: row.id,
    itemId: row.itemId,
    itemName: row.itemName,
    version: row.version,
    operation: row.operation,
    kind: row.kind,
    askedAt: row.askedAt,
    reason: row.reason,
    status: row.status,
    answeredAt: row.answeredAt,
  }));
}

function assertSuggestedButton(view, expectedId) {
  const html = renderNodes(view.body);
  const pattern = new RegExp(
    `<input[^>]*name="requestId"[^>]*value="${expectedId}"[^>]*>[\\s\\S]*?<button[^>]*data-focus-suggestion="true"`,
  );
  assert.match(html, pattern);
  const matches = html.match(/data-focus-suggestion="true"/g) ?? [];
  assert.equal(matches.length, 1);
}

function makeSharedLabelQueue() {
  return [
    makeRequest({
      id: "req-before",
      itemId: "skill:alpha",
      itemName: "Alpha Skill",
      version: "0.9.0",
      askedAt: "2026-12-30T10:00:00.000Z",
    }),
    makeRequest({
      id: "req-dup-1",
      itemId: "skill:shared",
      itemName: "Shared Skill",
      version: "1.0.0",
      askedAt: "2026-12-30T10:05:00.000Z",
    }),
    makeRequest({
      id: "req-dup-2",
      itemId: "skill:shared",
      itemName: "Shared Skill",
      version: "1.0.0",
      askedAt: "2026-12-30T10:05:00.000Z",
    }),
    makeRequest({
      id: "req-after",
      itemId: "skill:omega",
      itemName: "Omega Skill",
      version: "2.0.0",
      askedAt: "2026-12-30T10:10:00.000Z",
    }),
  ];
}

test("mutating submitted form values and arrays while list is delayed keeps the original selection", async () => {
  const queue = makeDeferredReader();
  const rows = makeSharedLabelQueue();
  const before = snapshotRows(rows);
  const controller = createPendingReviewPositionRecovery(queue.reader);

  const submitted = {
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["req-dup-1"],
  };
  const selectPromise = controller.select(submitted);
  assert.equal(queue.readCount, 1);
  assert.equal(queue.pendingCount, 1);

  // Mutate the caller's object and arrays while the async read is in flight.
  submitted.action[0] = CANCEL_PENDING_REQUESTS_ACTION;
  submitted.requestId[0] = "req-dup-2";
  submitted.requestId.push("req-after");
  submitted.extra = ["injected"];

  queue.resolveNext(rows);
  const detail = await selectPromise;

  assert.equal(detail.status, "detail");
  assert.equal(detail.request.id, "req-dup-1");
  assert.equal(detail.recoveryReason, "none");
  assert.equal(detail.focusSuggestionId, null);
  assert.deepEqual(accessibilityProblems(detail.view), []);

  const detailHtml = renderNodes(detail.view.body);
  assert.match(detailHtml, /req-dup-1/);
  assert.ok(!detailHtml.includes("req-dup-2"));

  assert.deepEqual(controller.place(), {
    requestId: "req-dup-1",
    itemId: "skill:shared",
    itemName: "Shared Skill",
    version: "1.0.0",
    operation: "download",
    kind: "approval",
    askedAt: "2026-12-30T10:05:00.000Z",
    index: 1,
    beforeIds: ["req-before"],
    afterIds: ["req-dup-2", "req-after"],
    snapshotWaitingIds: ["req-before", "req-dup-1", "req-dup-2", "req-after"],
  });
  assert.equal(queue.readCount, 1);
  assert.deepEqual(snapshotRows(rows), before);
});

test("reusing queue row objects and array between detail and return does not corrupt place or focus recovery", async () => {
  const queue = makeDeferredReader();
  const backingRows = makeSharedLabelQueue();
  const controller = createPendingReviewPositionRecovery(queue.reader);

  const detailPromise = controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["req-dup-1"],
  });
  queue.resolveNext(backingRows);
  // Let the controller's await queue.list() continuation receive the array,
  // then immediately mutate/reuse the array and row objects before detail finishes.
  await Promise.resolve();

  const reusedFirst = backingRows[1];
  const reusedSecond = backingRows[2];
  reusedFirst.id = "req-dup-mutated";
  reusedFirst.itemName = "Corrupted Name";
  reusedFirst.status = "approved";
  reusedFirst.answeredAt = "2026-12-30T10:06:00.000Z";
  reusedSecond.askedAt = "2026-12-30T09:00:00.000Z";
  backingRows.reverse();

  const detail = await detailPromise;
  assert.equal(detail.status, "detail");
  assert.equal(detail.request.id, "req-dup-1");
  assert.equal(detail.request.itemName, "Shared Skill");
  assert.equal(detail.request.status, "waiting");
  assert.equal(queue.readCount, 1);
  assert.deepEqual(controller.place(), {
    requestId: "req-dup-1",
    itemId: "skill:shared",
    itemName: "Shared Skill",
    version: "1.0.0",
    operation: "download",
    kind: "approval",
    askedAt: "2026-12-30T10:05:00.000Z",
    index: 1,
    beforeIds: ["req-before"],
    afterIds: ["req-dup-2", "req-after"],
    snapshotWaitingIds: ["req-before", "req-dup-1", "req-dup-2", "req-after"],
  });

  // Restore clean queue state where req-dup-1 is refused and req-dup-2 remains waiting,
  // reusing the same array and row objects for the return step.
  backingRows.length = 0;
  const freshRows = makeSharedLabelQueue();
  freshRows[1].status = "refused";
  freshRows[1].answeredAt = "2026-12-30T10:08:00.000Z";
  backingRows.push(...freshRows);

  const returnPromise = controller.returnToList();
  queue.resolveNext(backingRows);
  await Promise.resolve();

  // Mutate the reused rows again before returnToList finishes building its view.
  backingRows[2].id = "req-dup-2-mutated";
  backingRows[2].itemName = "Overwritten Skill";
  backingRows.pop();

  const returned = await returnPromise;
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.removedRequestId, "req-dup-1");
  assert.equal(returned.selectedStillWaiting, false);
  assert.equal(returned.focusSuggestionId, "req-dup-2");
  assert.equal(controller.place(), null);
  assert.equal(queue.readCount, 2);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.match(
    html,
    /The earlier request for Shared Skill \(1\.0\.0, req-dup-1\) is no longer waiting and was not opened or answered automatically\. Focus suggestion: Shared Skill \(1\.0\.0, req-dup-2\)\./,
  );
  assert.ok(!html.includes(`value="req-dup-1"`));
  assert.ok(!html.includes("req-dup-2-mutated"));
  assert.ok(!html.includes("Overwritten Skill"));
  assertSuggestedButton(returned.view, "req-dup-2");
});

test("read failure preserves remembered place and retry with mutated action recovers with one read per operation", async () => {
  const queue = makeDeferredReader();
  const rows = makeSharedLabelQueue();
  const controller = createPendingReviewPositionRecovery(queue.reader);

  const detailPromise = controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["req-dup-1"],
  });
  queue.resolveNext(rows);
  const detail = await detailPromise;
  assert.equal(detail.status, "detail");
  assert.equal(queue.readCount, 1);

  const failReturnPromise = controller.returnToList();
  queue.rejectNext(new Error("transient read failure"));
  const unavailable = await failReturnPromise;

  assert.equal(unavailable.status, "unavailable");
  assert.equal(
    unavailable.message,
    "Saved pending requests are unavailable right now. This does not mean the queue is empty. Try again to reload the list.",
  );
  assert.equal(unavailable.recoveryReason, "none");
  assert.equal(unavailable.focusSuggestionId, null);
  assert.equal(controller.place()?.requestId, "req-dup-1");
  assert.deepEqual(controller.place()?.afterIds, ["req-dup-2", "req-after"]);
  assert.equal(queue.readCount, 2);
  assert.deepEqual(accessibilityProblems(unavailable.view), []);

  const afterRemoval = rows.filter((entry) => entry.id !== "req-dup-1");
  const retryValues = { action: [RETRY_PENDING_REQUESTS_ACTION] };
  const retryPromise = controller.select(retryValues);
  retryValues.action[0] = CANCEL_PENDING_REQUESTS_ACTION;

  queue.resolveNext(afterRemoval);
  const retried = await retryPromise;

  assert.equal(retried.status, "list");
  assert.equal(retried.recoveryReason, "selected-missing");
  assert.equal(retried.removedRequestId, "req-dup-1");
  assert.equal(retried.selectedStillWaiting, false);
  assert.equal(retried.focusSuggestionId, "req-dup-2");
  assert.equal(controller.place(), null);
  assert.equal(queue.readCount, 3);
  assert.deepEqual(accessibilityProblems(retried.view), []);
  assertSuggestedButton(retried.view, "req-dup-2");
});

test("cancel clears remembered place even when submitted cancel values are mutated while delayed", async () => {
  const queue = makeDeferredReader();
  const rows = makeSharedLabelQueue();
  const before = snapshotRows(rows);
  const controller = createPendingReviewPositionRecovery(queue.reader);

  const detailPromise = controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["req-dup-1"],
  });
  queue.resolveNext(rows);
  const detail = await detailPromise;
  assert.equal(detail.status, "detail");
  assert.equal(controller.place()?.requestId, "req-dup-1");
  assert.equal(queue.readCount, 1);

  const cancelValues = { action: [CANCEL_PENDING_REQUESTS_ACTION] };
  const cancelPromise = controller.select(cancelValues);
  cancelValues.action[0] = OPEN_PENDING_REQUEST_ACTION;
  cancelValues.requestId = ["req-dup-2"];

  queue.resolveNext(rows);
  const cancelled = await cancelPromise;

  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    cancelled.message,
    "Closed without answering. Unanswered requests are still waiting.",
  );
  assert.equal(cancelled.recoveryReason, "none");
  assert.equal(cancelled.focusSuggestionId, null);
  assert.equal(controller.place(), null);
  assert.equal(queue.readCount, 2);
  assert.deepEqual(accessibilityProblems(cancelled.view), []);

  const afterCancelPromise = controller.returnToList();
  queue.resolveNext(rows);
  const afterCancel = await afterCancelPromise;
  assert.equal(afterCancel.status, "list");
  assert.equal(afterCancel.recoveryReason, "none");
  assert.equal(afterCancel.focusSuggestionId, null);
  assert.equal(controller.place(), null);
  assert.equal(queue.readCount, 3);
  assert.deepEqual(snapshotRows(rows), before);
});

test("mutated back action while delayed still returns with still-waiting recovery", async () => {
  const queue = makeDeferredReader();
  const rows = makeSharedLabelQueue();
  const controller = createPendingReviewPositionRecovery(queue.reader);

  const detailPromise = controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["req-dup-1"],
  });
  queue.resolveNext(rows);
  await detailPromise;

  const backValues = { action: [BACK_TO_PENDING_REQUESTS_ACTION] };
  const backPromise = controller.select(backValues);
  backValues.action[0] = CANCEL_PENDING_REQUESTS_ACTION;

  queue.resolveNext(rows);
  const returned = await backPromise;

  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "still-waiting");
  assert.equal(returned.removedRequestId, null);
  assert.equal(returned.selectedStillWaiting, true);
  assert.equal(returned.focusSuggestionId, "req-dup-1");
  assert.equal(controller.place(), null);
  assert.equal(queue.readCount, 2);
  assert.deepEqual(accessibilityProblems(returned.view), []);
  assertSuggestedButton(returned.view, "req-dup-1");
  assert.match(
    renderNodes(returned.view.body),
    /Returned to pending requests without answering\. Your earlier request for Shared Skill \(1\.0\.0, req-dup-1\) is still waiting\./,
  );
});

test("refuses unauthorized actions and malformed queue entries without losing remembered place", async () => {
  const queue = makeDeferredReader();
  const rows = makeSharedLabelQueue();
  const before = snapshotRows(rows);
  const controller = createPendingReviewPositionRecovery(queue.reader);

  const detailPromise = controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: ["req-dup-1"],
  });
  queue.resolveNext(rows);
  await detailPromise;
  assert.equal(controller.place()?.requestId, "req-dup-1");

  const deniedPromise = controller.select({
    action: ["approve"],
    requestId: ["req-dup-1"],
  });
  queue.resolveNext(rows);
  const denied = await deniedPromise;
  assert.equal(denied.status, "refreshed");
  assert.equal(denied.reason, "invalid-selection");
  assert.equal(controller.place()?.requestId, "req-dup-1");
  assert.equal(queue.readCount, 2);

  const badRowPromise = controller.returnToList();
  queue.resolveNext([Object.create(new Date())]);
  const badRow = await badRowPromise;
  assert.equal(badRow.status, "unavailable");
  assert.equal(controller.place()?.requestId, "req-dup-1");
  assert.equal(queue.readCount, 3);

  assert.deepEqual(snapshotRows(rows), before);
});
