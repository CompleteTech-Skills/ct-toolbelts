import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createPendingReviewPositionRecovery,
} from "../packages/picker/src/pending-review-position-recovery.ts";

function makeFixtureReader(initialEntries) {
  let entries = initialEntries.map((entry) => ({ ...entry }));
  let failRead = false;
  let readCount = 0;

  return {
    get readCount() {
      return readCount;
    },
    setEntries(nextEntries) {
      entries = nextEntries.map((entry) => ({ ...entry }));
    },
    setFailRead(value) {
      failRead = value;
    },
    snapshot() {
      return entries.map((entry) => ({ ...entry }));
    },
    reader: {
      async list() {
        readCount += 1;
        if (failRead) {
          throw new Error("fixture read failure");
        }
        return entries.map((entry) => ({ ...entry }));
      },
    },
  };
}

function makeRequest(overrides) {
  return {
    kind: "approval",
    itemId: "skill:alpha",
    itemName: "Alpha Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Requires reviewer approval",
    id: "req-a",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

const rowA = makeRequest({
  id: "req-a",
  itemId: "skill:alpha",
  itemName: "Alpha Skill",
  version: "1.0.0",
  askedAt: "2026-12-30T10:00:00.000Z",
});

const rowB = makeRequest({
  id: "req-b",
  itemId: "skill:beta",
  itemName: "Beta Skill",
  version: "2.0.0",
  askedAt: "2026-12-30T10:05:00.000Z",
});

const rowC = makeRequest({
  id: "req-c",
  itemId: "skill:gamma",
  itemName: "Gamma Skill",
  version: "3.0.0",
  askedAt: "2026-12-30T10:10:00.000Z",
});

const answeredEarlier = makeRequest({
  id: "req-answered",
  itemId: "skill:old",
  itemName: "Old Skill",
  version: "0.9.0",
  askedAt: "2026-12-30T09:00:00.000Z",
  status: "approved",
  answeredAt: "2026-12-30T09:15:00.000Z",
});

function snapshotTuple(entries) {
  return entries.map((entry) => [
    entry.id,
    entry.itemId,
    entry.version,
    entry.status,
    entry.answeredAt,
  ]);
}

function assertSuggestedButton(view, expectedId) {
  const html = renderNodes(view.body);
  const pattern = new RegExp(
    `<input[^>]*name="requestId"[^>]*value="${expectedId}"[^>]*>[\\s\\S]*?<button[^>]*data-focus-suggestion="true"`,
  );
  assert.match(html, pattern);
  const suggestionMatches = html.match(/data-focus-suggestion="true"/g) ?? [];
  assert.equal(suggestionMatches.length, 1);
}

test("removal of the first row suggests the surviving next neighbor and preserves answers", async () => {
  const fixture = makeFixtureReader([answeredEarlier, rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const opened = await controller.open();
  assert.equal(opened.status, "list");
  assert.equal(opened.recoveryReason, "none");
  assert.equal(opened.focusSuggestionId, null);
  assert.deepEqual(accessibilityProblems(opened.view), []);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowA.id],
  });
  assert.equal(detail.status, "detail");
  assert.equal(detail.request.id, rowA.id);
  assert.equal(controller.place()?.requestId, rowA.id);
  assert.deepEqual(controller.place()?.afterIds, [rowB.id, rowC.id]);
  assert.deepEqual(controller.place()?.beforeIds, []);

  // Remove the first waiting row (marked refused externally).
  const refusedA = {
    ...rowA,
    status: "refused",
    answeredAt: "2026-12-30T10:12:00.000Z",
  };
  fixture.setEntries([answeredEarlier, refusedA, rowB, rowC]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.selectedStillWaiting, false);
  assert.equal(returned.removedRequestId, rowA.id);
  assert.equal(returned.focusSuggestionId, rowB.id);
  assert.equal(controller.place(), null);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.match(html, /no longer waiting/i);
  assert.match(html, /Alpha Skill/);
  assert.match(html, /Beta Skill/);
  assert.ok(!html.includes(`value="${rowA.id}"`));
  assertSuggestedButton(returned.view, rowB.id);

  // Every remaining entry and answer is untouched.
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("removal of the middle row suggests the surviving following neighbor", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");
  assert.deepEqual(controller.place()?.beforeIds, [rowA.id]);
  assert.deepEqual(controller.place()?.afterIds, [rowC.id]);

  fixture.setEntries([
    rowA,
    { ...rowB, status: "approved", answeredAt: "2026-12-30T10:14:00.000Z" },
    rowC,
  ]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.selectedStillWaiting, false);
  assert.equal(returned.removedRequestId, rowB.id);
  assert.equal(returned.focusSuggestionId, rowC.id);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.match(html, /no longer waiting/i);
  assert.match(html, /Beta Skill/);
  assert.match(html, /Gamma Skill/);
  assertSuggestedButton(returned.view, rowC.id);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("removal of the final row suggests the surviving preceding neighbor", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowC.id],
  });
  assert.equal(detail.status, "detail");
  assert.deepEqual(controller.place()?.beforeIds, [rowB.id, rowA.id]);
  assert.deepEqual(controller.place()?.afterIds, []);

  fixture.setEntries([rowA, rowB]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.selectedStillWaiting, false);
  assert.equal(returned.removedRequestId, rowC.id);
  assert.equal(returned.focusSuggestionId, rowB.id);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.match(html, /no longer waiting/i);
  assert.match(html, /Gamma Skill/);
  assert.match(html, /Beta Skill/);
  assertSuggestedButton(returned.view, rowB.id);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("simultaneous insertions do not steal focus from the surviving neighbor", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");

  const earlyInsert = makeRequest({
    id: "req-early",
    itemId: "skill:early",
    itemName: "Early Skill",
    version: "0.1.0",
    askedAt: "2026-12-30T09:50:00.000Z",
  });
  const lateInsert = makeRequest({
    id: "req-late",
    itemId: "skill:late",
    itemName: "Late Skill",
    version: "4.0.0",
    askedAt: "2026-12-30T10:20:00.000Z",
  });

  fixture.setEntries([earlyInsert, rowA, rowC, lateInsert]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.removedRequestId, rowB.id);
  assert.equal(returned.focusSuggestionId, rowC.id);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.ok(html.includes(`value="${earlyInsert.id}"`));
  assert.ok(html.includes(`value="${lateInsert.id}"`));
  assertSuggestedButton(returned.view, rowC.id);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("reordered results still pick the surviving neighbor from the original order", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");

  // Reorder timestamps and input array so Gamma now appears before Alpha.
  const reorderedC = { ...rowC, askedAt: "2026-12-30T09:30:00.000Z" };
  const reorderedA = { ...rowA, askedAt: "2026-12-30T11:00:00.000Z" };
  fixture.setEntries([reorderedA, reorderedC]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.removedRequestId, rowB.id);
  assert.equal(returned.focusSuggestionId, rowC.id);
  assert.deepEqual(accessibilityProblems(returned.view), []);
  assertSuggestedButton(returned.view, rowC.id);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("replacement with identical item and version is never auto-opened or auto-answered", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");
  assert.equal(detail.request.id, rowB.id);

  // Replace rowB with a brand-new request ID that shares itemId, itemName, version, operation, and kind.
  const replacementB = makeRequest({
    ...rowB,
    id: "req-b-replacement",
    askedAt: "2026-12-30T10:06:00.000Z",
    reason: "Re-submitted request for same item and version",
  });
  fixture.setEntries([rowA, replacementB, rowC]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.selectedStillWaiting, false);
  assert.equal(returned.removedRequestId, rowB.id);
  assert.equal(returned.focusSuggestionId, rowC.id);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.match(html, /no longer waiting/i);
  assert.match(html, /not opened or answered automatically/i);
  assert.ok(!html.includes(`value="${rowB.id}"`));
  assert.ok(html.includes(`value="${replacementB.id}"`));
  assertSuggestedButton(returned.view, rowC.id);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("empty queue on return indicates missing request and suggests no focus row", async () => {
  const fixture = makeFixtureReader([rowB]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");

  fixture.setEntries([
    { ...rowB, status: "refused", answeredAt: "2026-12-30T10:15:00.000Z" },
  ]);
  const beforeReturn = snapshotTuple(fixture.snapshot());

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "empty-queue");
  assert.equal(returned.selectedStillWaiting, false);
  assert.equal(returned.removedRequestId, rowB.id);
  assert.equal(returned.focusSuggestionId, null);
  assert.equal(controller.place(), null);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const html = renderNodes(returned.view.body);
  assert.match(html, /no longer waiting/i);
  assert.match(html, /no unanswered requests/i);
  assert.doesNotMatch(html, /name="requestId"/);
  assert.doesNotMatch(html, /data-focus-suggestion/);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), beforeReturn);
});

test("selected request still waiting keeps it as the focus suggestion on return", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "still-waiting");
  assert.equal(returned.selectedStillWaiting, true);
  assert.equal(returned.removedRequestId, null);
  assert.equal(returned.focusSuggestionId, rowB.id);
  assert.equal(controller.place(), null);
  assert.deepEqual(accessibilityProblems(returned.view), []);
  assertSuggestedButton(returned.view, rowB.id);
});

test("read failure preserves remembered place and retry recovers position with one read per operation", async () => {
  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");
  assert.equal(fixture.readCount, 1);

  fixture.setEntries([rowA, rowC]);
  fixture.setFailRead(true);

  const unavailable = await controller.returnToList();
  assert.equal(unavailable.status, "unavailable");
  assert.equal(fixture.readCount, 2);
  assert.equal(unavailable.recoveryReason, "none");
  assert.equal(unavailable.focusSuggestionId, null);
  assert.equal(controller.place()?.requestId, rowB.id);
  assert.deepEqual(accessibilityProblems(unavailable.view), []);

  fixture.setFailRead(false);
  const retried = await controller.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(retried.status, "list");
  assert.equal(fixture.readCount, 3);
  assert.equal(retried.recoveryReason, "selected-missing");
  assert.equal(retried.removedRequestId, rowB.id);
  assert.equal(retried.focusSuggestionId, rowC.id);
  assert.equal(controller.place(), null);
  assert.deepEqual(accessibilityProblems(retried.view), []);
  assertSuggestedButton(retried.view, rowC.id);
});

test("all original rows replaced by brand-new rows falls back to first waiting row without opening it", async () => {
  const fixture = makeFixtureReader([rowA, rowB]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowA.id],
  });
  assert.equal(detail.status, "detail");

  const brandNew = makeRequest({
    id: "req-new-1",
    itemId: "skill:new",
    itemName: "New Skill",
    version: "5.0.0",
    askedAt: "2026-12-30T11:00:00.000Z",
  });
  fixture.setEntries([brandNew]);

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.recoveryReason, "selected-missing");
  assert.equal(returned.removedRequestId, rowA.id);
  assert.equal(returned.focusSuggestionId, brandNew.id);
  assert.deepEqual(accessibilityProblems(returned.view), []);
  assertSuggestedButton(returned.view, brandNew.id);
});

test("rejects invalid readers and forged actions without mutating queue or losing remembered place", async () => {
  assert.throws(() => createPendingReviewPositionRecovery(null), TypeError);
  assert.throws(() => createPendingReviewPositionRecovery({}), TypeError);

  const fixture = makeFixtureReader([rowA, rowB, rowC]);
  const controller = createPendingReviewPositionRecovery(fixture.reader);
  const before = snapshotTuple(fixture.snapshot());

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [rowB.id],
  });
  assert.equal(detail.status, "detail");

  const denied = await controller.select({
    action: ["approve"],
    requestId: [rowB.id],
  });
  assert.equal(denied.status, "refreshed");
  assert.equal(denied.reason, "invalid-selection");
  assert.equal(controller.place()?.requestId, rowB.id);
  assert.deepEqual(accessibilityProblems(denied.view), []);

  const cancelled = await controller.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(controller.place(), null);
  assert.deepEqual(accessibilityProblems(cancelled.view), []);
  assert.deepEqual(snapshotTuple(fixture.snapshot()), before);
});

test("source is read-only and contains no persistence, approval, or authorization mutations", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "pending-review-position-recovery.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\.\s*add\s*\(/);
  assert.doesNotMatch(source, /\.\s*withLock\s*\(/);
  assert.doesNotMatch(source, /node:fs|packages\/server|\.\.\/\.\.\/server/i);
});
