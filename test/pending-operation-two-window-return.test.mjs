import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  HANDOFF_PENDING_REVIEW_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createTwoWindowPendingReview,
} from "../packages/picker/src/pending-review-two-windows.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  FILTER_PENDING_OPERATIONS_ACTION,
  OPEN_PENDING_REQUEST_ACTION as OPERATION_OPEN_ACTION,
  countPendingOperations,
  filterPendingByOperation,
  pendingReviewOperationView,
  readPendingOperationAction,
} from "../packages/picker/src/pending-review-operation-navigation.ts";

function makeClock(initialIso = "2026-12-30T10:00:00.000Z") {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => new Date(currentMs),
    advanceMinutes(minutes) {
      currentMs += minutes * 60_000;
    },
  };
}

function makeRequestRecord({
  id,
  kind = "approval",
  itemId = "belt:release-kit",
  itemName = "Release Kit Belt",
  version,
  operation,
  reason,
  askedAt,
  status = "waiting",
  answeredAt = null,
}) {
  return Object.freeze({
    kind,
    itemId,
    itemName,
    version,
    operation,
    reason,
    id,
    askedAt,
    status,
    answeredAt,
  });
}

function makeMutableQueueFixture(initialEntries = []) {
  let currentEntries = initialEntries.map((entry) => ({ ...entry }));
  let failRead = false;
  let readCount = 0;

  const asyncReader = {
    async list() {
      readCount += 1;
      if (failRead) {
        throw new Error("simulated in-memory queue read failure");
      }
      return currentEntries.map((entry) => ({ ...entry }));
    },
  };

  const syncReader = {
    list() {
      if (failRead) {
        throw new Error("simulated in-memory queue read failure");
      }
      return currentEntries.map((entry) => ({ ...entry }));
    },
  };

  return {
    asyncReader,
    syncReader,
    get readCount() {
      return readCount;
    },
    setEntries(entries) {
      currentEntries = entries.map((entry) => ({ ...entry }));
    },
    setFailRead(value) {
      failRead = value;
    },
    snapshot() {
      return currentEntries.map((entry) => ({ ...entry }));
    },
    statusSnapshot() {
      return currentEntries.map((entry) => [
        entry.id,
        entry.status,
        entry.answeredAt,
      ]);
    },
  };
}

test("two windows open downloads and loads for the same belt with independent counts and selection identity", async () => {
  const clock = makeClock();
  let counter = 0;
  const store = createWaitingRequests({
    now: clock.now,
    newId: () => `belt-req-${++counter}`,
  });

  const downloadV1 = store.add({
    kind: "approval",
    itemId: "belt:release-kit",
    itemName: "Release Kit Belt",
    version: "1.0.0",
    operation: "download",
    reason: "Initial download requires approval",
  });
  clock.advanceMinutes(1);
  const loadV1 = store.add({
    kind: "approval",
    itemId: "belt:release-kit",
    itemName: "Release Kit Belt",
    version: "1.0.0",
    operation: "load",
    reason: "Initial load requires approval",
  });
  clock.advanceMinutes(1);
  const downloadV1_1 = store.add({
    kind: "score",
    itemId: "belt:release-kit",
    itemName: "Release Kit Belt",
    version: "1.1.0",
    operation: "download",
    reason: "Score question on newer download",
  });
  clock.advanceMinutes(1);
  const loadOther = store.add({
    kind: "flagged",
    itemId: "belt:audit-kit",
    itemName: "Audit Kit Belt",
    version: "2.0.0",
    operation: "load",
    reason: "Flagged metadata on separate belt",
  });

  assert.equal(OPEN_PENDING_REQUEST_ACTION, OPERATION_OPEN_ACTION);

  const fixture = makeMutableQueueFixture(store.list());
  const coordinator = createTwoWindowPendingReview(fixture.asyncReader);

  const downloadNav = pendingReviewOperationView(fixture.syncReader, {
    filter: "download",
  });
  const loadNav = pendingReviewOperationView(fixture.syncReader, {
    filter: "load",
  });

  assert.equal(downloadNav.filter, "download");
  assert.deepEqual(downloadNav.counts, { all: 4, download: 2, load: 2 });
  assert.deepEqual(
    downloadNav.requests.map((entry) => entry.id),
    [downloadV1.id, downloadV1_1.id],
  );
  assert.deepEqual(accessibilityProblems(downloadNav.view), []);

  assert.equal(loadNav.filter, "load");
  assert.deepEqual(loadNav.counts, { all: 4, download: 2, load: 2 });
  assert.deepEqual(
    loadNav.requests.map((entry) => entry.id),
    [loadV1.id, loadOther.id],
  );
  assert.deepEqual(accessibilityProblems(loadNav.view), []);

  const dlWindowSetup = await coordinator.openWindow("window-downloads");
  const ldWindowSetup = await coordinator.openWindow("window-loads");
  assert.equal(dlWindowSetup.result.status, "list");
  assert.equal(ldWindowSetup.result.status, "list");
  assert.deepEqual(coordinator.listWindowIds(), [
    "window-downloads",
    "window-loads",
  ]);

  const dlAction = readPendingOperationAction(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadV1.id],
      operation: ["download"],
    },
    fixture.syncReader,
    "download",
  );
  assert.equal(dlAction.status, "open");
  assert.equal(dlAction.filter, "download");
  assert.equal(dlAction.request.id, downloadV1.id);

  const ldAction = readPendingOperationAction(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [loadV1.id],
      operation: ["load"],
    },
    fixture.syncReader,
    "load",
  );
  assert.equal(ldAction.status, "open");
  assert.equal(ldAction.filter, "load");
  assert.equal(ldAction.request.id, loadV1.id);

  const dlDetail = await dlWindowSetup.window.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [dlAction.request.id],
  });
  const ldDetail = await ldWindowSetup.window.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [ldAction.request.id],
  });

  assert.equal(dlDetail.status, "detail");
  assert.equal(dlDetail.windowId, "window-downloads");
  assert.equal(dlDetail.request.id, downloadV1.id);
  assert.equal(dlDetail.request.operation, "download");
  assert.equal(dlDetail.request.version, "1.0.0");
  assert.deepEqual(accessibilityProblems(dlDetail.view), []);

  assert.equal(ldDetail.status, "detail");
  assert.equal(ldDetail.windowId, "window-loads");
  assert.equal(ldDetail.request.id, loadV1.id);
  assert.equal(ldDetail.request.operation, "load");
  assert.equal(ldDetail.request.version, "1.0.0");
  assert.deepEqual(accessibilityProblems(ldDetail.view), []);

  assert.equal(dlWindowSetup.window.currentRequest()?.id, downloadV1.id);
  assert.equal(ldWindowSetup.window.currentRequest()?.id, loadV1.id);

  assert.deepEqual(
    store.list().map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [
      [downloadV1.id, "waiting", null],
      [loadV1.id, "waiting", null],
      [downloadV1_1.id, "waiting", null],
      [loadOther.id, "waiting", null],
    ],
  );
});

test("return from detail after another window refreshes queue without the request shows missing honestly without substituting the version in its former position", async () => {
  const initialDlV1 = makeRequestRecord({
    id: "req-dl-1",
    version: "1.0.0",
    operation: "download",
    reason: "Original download waiting for review",
    askedAt: "2026-12-30T10:00:00.000Z",
  });
  const initialLoadV1 = makeRequestRecord({
    id: "req-ld-1",
    version: "1.0.0",
    operation: "load",
    reason: "Original load waiting for review",
    askedAt: "2026-12-30T10:01:00.000Z",
  });
  const remainingDl = makeRequestRecord({
    id: "req-dl-keep",
    kind: "score",
    itemId: "belt:other-kit",
    itemName: "Other Kit Belt",
    version: "0.8.0",
    operation: "download",
    reason: "Still waiting download request",
    askedAt: "2026-12-30T10:02:00.000Z",
  });
  const remainingLoad = makeRequestRecord({
    id: "req-ld-keep",
    kind: "flagged",
    itemId: "belt:audit-kit",
    itemName: "Audit Kit Belt",
    version: "3.1.0",
    operation: "load",
    reason: "Still waiting load request",
    askedAt: "2026-12-30T10:03:00.000Z",
  });

  const fixture = makeMutableQueueFixture([
    initialDlV1,
    initialLoadV1,
    remainingDl,
    remainingLoad,
  ]);
  const initialStatuses = fixture.statusSnapshot();

  const coordinator = createTwoWindowPendingReview(fixture.asyncReader);
  const { window: dlWindow } = await coordinator.openWindow("window-downloads");
  const { window: ldWindow } = await coordinator.openWindow("window-loads");

  // Open detail in both windows while the initial queue is active.
  const dlOpen = await dlWindow.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [initialDlV1.id],
  });
  const ldOpen = await ldWindow.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [initialLoadV1.id],
  });
  assert.equal(dlOpen.status, "detail");
  assert.equal(ldOpen.status, "detail");

  // Replace the queue with a newer snapshot: remove req-dl-1 and put v2.0.0 in index 0.
  const replacementDlV2 = makeRequestRecord({
    id: "req-dl-2-replacement",
    version: "2.0.0",
    operation: "download",
    reason: "Newer download version placed in former position",
    askedAt: "2026-12-30T10:15:00.000Z",
  });
  fixture.setEntries([
    replacementDlV2,
    initialLoadV1,
    remainingDl,
    remainingLoad,
  ]);

  // Rechecking the download window reports the original request missing honestly.
  const dlHandoff = await dlWindow.handoffToReview();
  assert.equal(dlHandoff.status, "not-found");
  assert.equal(dlHandoff.windowId, "window-downloads");
  assert.equal(dlHandoff.requestId, initialDlV1.id);
  assert.equal(dlHandoff.reason, "missing");
  assert.equal(dlHandoff.pendingCount, 4);
  assert.equal(dlWindow.currentRequest(), null);
  assert.deepEqual(
    dlHandoff.supersedingCandidates.map((entry) => entry.id),
    [initialLoadV1.id, replacementDlV2.id],
  );
  assert.match(dlHandoff.message, /no longer waiting/i);
  assert.deepEqual(accessibilityProblems(dlHandoff.view), []);

  const dlHandoffHtml = renderNodes(dlHandoff.view.body);
  assert.match(dlHandoffHtml, /None was substituted for the original request/i);
  assert.match(dlHandoffHtml, /req-dl-2-replacement/);
  assert.match(dlHandoffHtml, /2\.0\.0/);
  assert.match(dlHandoffHtml, /req-dl-keep/);
  assert.match(dlHandoffHtml, /req-ld-1/);
  assert.match(dlHandoffHtml, /req-ld-keep/);

  // Returning to the operation-filtered download list preserves the download filter and counts.
  const dlReturnAction = readPendingOperationAction(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [initialDlV1.id],
      operation: ["download"],
    },
    fixture.syncReader,
    "download",
  );
  assert.equal(dlReturnAction.status, "refreshed");
  assert.equal(dlReturnAction.reason, "stale-or-missing");
  assert.equal(dlReturnAction.filter, "download");
  assert.deepEqual(dlReturnAction.counts, { all: 4, download: 2, load: 2 });
  assert.deepEqual(accessibilityProblems(dlReturnAction.view), []);

  const dlRefreshedView = pendingReviewOperationView(fixture.syncReader, {
    filter: "download",
    notice: dlHandoff.message,
  });
  assert.equal(dlRefreshedView.filter, "download");
  assert.deepEqual(dlRefreshedView.counts, { all: 4, download: 2, load: 2 });
  assert.deepEqual(
    dlRefreshedView.requests.map((entry) => entry.id),
    [remainingDl.id, replacementDlV2.id],
  );
  assert.equal(
    dlRefreshedView.requests.some((entry) => entry.id === initialDlV1.id),
    false,
  );
  assert.deepEqual(accessibilityProblems(dlRefreshedView.view), []);

  // Other waiting download requests remain reachable through the coordinator.
  const dlReturn = await dlWindow.returnToList(dlHandoff.message);
  assert.equal(dlReturn.status, "list");
  const openRemainingDl = await dlWindow.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [remainingDl.id],
  });
  assert.equal(openRemainingDl.status, "detail");
  assert.equal(openRemainingDl.request.id, remainingDl.id);
  assert.equal(openRemainingDl.request.version, "0.8.0");

  // Window B (loads) retained its own selection identity throughout Window A's refresh.
  assert.equal(ldWindow.currentRequest()?.id, initialLoadV1.id);
  assert.equal(ldWindow.currentRequest()?.operation, "load");

  const ldHandoff = await ldWindow.handoffToReview();
  assert.equal(ldHandoff.status, "handoff-ready");
  assert.equal(ldHandoff.windowId, "window-loads");
  assert.equal(ldHandoff.request.id, initialLoadV1.id);
  assert.equal(ldHandoff.request.version, "1.0.0");
  assert.equal(ldHandoff.pendingCount, 4);
  assert.deepEqual(
    ldHandoff.supersedingCandidates.map((entry) => entry.id),
    [replacementDlV2.id],
  );
  assert.deepEqual(accessibilityProblems(ldHandoff.view), []);

  const ldNavAfter = pendingReviewOperationView(fixture.syncReader, {
    filter: "load",
  });
  assert.equal(ldNavAfter.filter, "load");
  assert.deepEqual(ldNavAfter.counts, { all: 4, download: 2, load: 2 });
  assert.deepEqual(
    ldNavAfter.requests.map((entry) => entry.id),
    [initialLoadV1.id, remainingLoad.id],
  );

  // Confirm no permissions were recorded anywhere.
  assert.deepEqual(
    fixture.statusSnapshot().every(([, status, answered]) => {
      return status === "waiting" && answered === null;
    }),
    true,
  );
  assert.deepEqual(
    initialStatuses.every(([, status, answered]) => {
      return status === "waiting" && answered === null;
    }),
    true,
  );
});

test("symmetric refresh removing load request keeps download window intact and reports missing load honestly", async () => {
  const dlV1 = makeRequestRecord({
    id: "dl-1",
    version: "1.0.0",
    operation: "download",
    reason: "Download waiting",
    askedAt: "2026-12-30T11:00:00.000Z",
  });
  const ldV1 = makeRequestRecord({
    id: "ld-1",
    version: "1.0.0",
    operation: "load",
    reason: "Load waiting",
    askedAt: "2026-12-30T11:01:00.000Z",
  });
  const ldReplacementV2 = makeRequestRecord({
    id: "ld-2-new",
    version: "2.0.0",
    operation: "load",
    reason: "Replacement load version in former slot",
    askedAt: "2026-12-30T11:10:00.000Z",
  });
  const ldOther = makeRequestRecord({
    id: "ld-keep",
    itemId: "belt:other",
    itemName: "Other Belt",
    version: "1.4.0",
    operation: "load",
    reason: "Another load request",
    askedAt: "2026-12-30T11:02:00.000Z",
  });

  const fixture = makeMutableQueueFixture([dlV1, ldV1, ldOther]);
  const coordinator = createTwoWindowPendingReview(fixture.asyncReader);
  const { window: dlWindow } = await coordinator.openWindow("dl-win");
  const { window: ldWindow } = await coordinator.openWindow("ld-win");

  await dlWindow.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [dlV1.id],
  });
  await ldWindow.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [ldV1.id],
  });

  // Remove ld-1 and put ld-2-new at its former index (1).
  fixture.setEntries([dlV1, ldReplacementV2, ldOther]);

  const ldBack = await ldWindow.select({
    action: [HANDOFF_PENDING_REVIEW_ACTION],
    requestId: [ldV1.id],
  });
  assert.equal(ldBack.status, "refreshed");
  assert.equal(ldBack.reason, "stale-or-missing");
  assert.equal(ldWindow.currentRequest(), null);
  assert.match(ldBack.message, /no longer waiting/i);
  assert.deepEqual(accessibilityProblems(ldBack.view), []);

  // Load operation view lists the replacement and other load, not the missing ld-1.
  const ldFiltered = filterPendingByOperation(fixture.syncReader, "load");
  assert.deepEqual(
    ldFiltered.map((entry) => entry.id),
    [ldOther.id, ldReplacementV2.id],
  );
  assert.deepEqual(countPendingOperations(fixture.snapshot()), {
    all: 3,
    download: 1,
    load: 2,
  });

  // Download window still holds dl-1.
  assert.equal(dlWindow.currentRequest()?.id, dlV1.id);
  const dlCheck = await dlWindow.handoffToReview();
  assert.equal(dlCheck.status, "handoff-ready");
  assert.equal(dlCheck.request.id, dlV1.id);
  assert.equal(dlCheck.request.operation, "download");

  const dlFiltered = pendingReviewOperationView(fixture.syncReader, {
    filter: "download",
  });
  assert.equal(dlFiltered.filter, "download");
  assert.deepEqual(dlFiltered.counts, { all: 3, download: 1, load: 2 });
  assert.deepEqual(
    dlFiltered.requests.map((entry) => entry.id),
    [dlV1.id],
  );

  // Return action keeps back navigation usable without recording an answer.
  const backResult = await dlWindow.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(backResult.status, "list");
  assert.equal(dlWindow.currentRequest(), null);

  for (const [, status, answeredAt] of fixture.statusSnapshot()) {
    assert.equal(status, "waiting");
    assert.equal(answeredAt, null);
  }
});

test("read failure never counts as an answer or an empty queue and recovers cleanly on retry", async () => {
  const dlV1 = makeRequestRecord({
    id: "dl-fail-1",
    version: "1.0.0",
    operation: "download",
    reason: "Download waiting during read outage",
    askedAt: "2026-12-30T12:00:00.000Z",
  });
  const ldV1 = makeRequestRecord({
    id: "ld-fail-1",
    version: "1.0.0",
    operation: "load",
    reason: "Load waiting during read outage",
    askedAt: "2026-12-30T12:01:00.000Z",
  });

  const fixture = makeMutableQueueFixture([dlV1, ldV1]);
  const coordinator = createTwoWindowPendingReview(fixture.asyncReader);
  const { window: dlWindow } = await coordinator.openWindow("dl-win");
  const { window: ldWindow } = await coordinator.openWindow("ld-win");

  await dlWindow.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [dlV1.id],
  });
  assert.equal(dlWindow.currentRequest()?.id, dlV1.id);

  // Simulate read failure.
  fixture.setFailRead(true);

  const handoffFail = await dlWindow.handoffToReview();
  assert.equal(handoffFail.status, "unavailable");
  assert.match(handoffFail.message, /does not mean the queue is empty/i);
  assert.deepEqual(accessibilityProblems(handoffFail.view), []);
  assert.match(
    renderPage(handoffFail.view),
    new RegExp(RETRY_PENDING_REQUESTS_ACTION),
  );

  const returnFail = await dlWindow.returnToList();
  assert.equal(returnFail.status, "unavailable");
  assert.match(returnFail.message, /does not mean the queue is empty/i);

  const openFail = await ldWindow.open();
  assert.equal(openFail.status, "unavailable");
  assert.match(openFail.message, /does not mean the queue is empty/i);

  // Synchronous operation navigation fails loudly instead of returning an empty queue.
  assert.throws(
    () => pendingReviewOperationView(fixture.syncReader, { filter: "load" }),
    /read failure/i,
  );

  // Restore readability and retry.
  fixture.setFailRead(false);

  const retryResult = await dlWindow.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(retryResult.status, "list");
  assert.deepEqual(accessibilityProblems(retryResult.view), []);

  const ldRetry = await ldWindow.open();
  assert.equal(ldRetry.status, "list");

  const recoveredCounts = countPendingOperations(fixture.snapshot());
  assert.deepEqual(recoveredCounts, { all: 2, download: 1, load: 1 });
  for (const [, status, answeredAt] of fixture.statusSnapshot()) {
    assert.equal(status, "waiting");
    assert.equal(answeredAt, null);
  }
});

test("empty operation filter, invalid filter, and cancel never count as an answer", async () => {
  const onlyLoad = makeRequestRecord({
    id: "ld-only-1",
    version: "1.0.0",
    operation: "load",
    reason: "Only load request waiting",
    askedAt: "2026-12-30T13:00:00.000Z",
  });
  const secondLoad = makeRequestRecord({
    id: "ld-only-2",
    itemId: "belt:extra",
    itemName: "Extra Belt",
    version: "1.2.0",
    operation: "load",
    reason: "Second load request waiting",
    askedAt: "2026-12-30T13:01:00.000Z",
  });

  const fixture = makeMutableQueueFixture([onlyLoad, secondLoad]);

  // Empty download filter still reports the other waiting load requests.
  const emptyDlView = pendingReviewOperationView(fixture.syncReader, {
    filter: "download",
  });
  assert.equal(emptyDlView.filter, "download");
  assert.deepEqual(emptyDlView.counts, { all: 2, download: 0, load: 2 });
  assert.deepEqual(emptyDlView.requests, []);
  assert.match(
    emptyDlView.view.announcement,
    /No unanswered download requests waiting\. 2 other unanswered requests are still waiting\./,
  );
  assert.deepEqual(accessibilityProblems(emptyDlView.view), []);
  assert.match(renderNodes(emptyDlView.view.body), /Show all operations/);

  // Invalid filter submission refreshes without answering anything.
  const invalidFilter = readPendingOperationAction(
    {
      action: [FILTER_PENDING_OPERATIONS_ACTION],
      operation: [""],
    },
    fixture.syncReader,
    "download",
  );
  assert.equal(invalidFilter.status, "refreshed");
  assert.equal(invalidFilter.reason, "invalid-selection");
  assert.equal(invalidFilter.filter, "download");
  assert.deepEqual(invalidFilter.counts, { all: 2, download: 0, load: 2 });
  assert.deepEqual(accessibilityProblems(invalidFilter.view), []);

  // Cancelling the filtered view preserves filter and keeps all load requests waiting.
  const cancelled = readPendingOperationAction(
    {
      action: [CANCEL_PENDING_REQUESTS_ACTION],
      operation: ["download"],
    },
    fixture.syncReader,
    "download",
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.filter, "download");
  assert.deepEqual(cancelled.counts, { all: 2, download: 0, load: 2 });
  assert.match(cancelled.message, /Unanswered requests are still waiting/i);
  assert.deepEqual(accessibilityProblems(cancelled.view), []);

  // Switching back to "all" shows both load requests remain reachable and unanswered.
  const showAll = readPendingOperationAction(
    {
      action: [FILTER_PENDING_OPERATIONS_ACTION],
      operation: ["all"],
    },
    fixture.syncReader,
    "download",
  );
  assert.equal(showAll.status, "filtered");
  assert.equal(showAll.filter, "all");
  assert.deepEqual(
    showAll.requests.map((entry) => entry.id),
    [onlyLoad.id, secondLoad.id],
  );
  for (const [, status, answeredAt] of fixture.statusSnapshot()) {
    assert.equal(status, "waiting");
    assert.equal(answeredAt, null);
  }
});
