import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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

function makeClock(initialIso = "2026-12-30T10:00:00.000Z") {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => new Date(currentMs),
    advanceMinutes(minutes) {
      currentMs += minutes * 60_000;
    },
  };
}

function makeStoreFixture(initialIso = "2026-12-30T10:00:00.000Z") {
  const clock = makeClock(initialIso);
  let counter = 0;
  const store = createWaitingRequests({
    now: clock.now,
    newId: () => `req-${++counter}`,
  });

  let failRead = false;
  let overrideList = null;
  let readCount = 0;
  let nextReadHook = null;

  const reader = {
    async list() {
      readCount += 1;
      if (nextReadHook) {
        const hook = nextReadHook;
        nextReadHook = null;
        await hook(readCount);
      }
      if (failRead) {
        throw new Error("temporary queue read failure");
      }
      if (overrideList !== null) {
        return overrideList.map((entry) => ({ ...entry }));
      }
      return store.list().map((entry) => ({ ...entry }));
    },
  };

  return {
    clock,
    store,
    reader,
    get readCount() {
      return readCount;
    },
    setFailRead(value) {
      failRead = value;
    },
    setOverrideList(entries) {
      overrideList = entries;
    },
    onNextRead(fn) {
      nextReadHook = fn;
    },
    statusSnapshot() {
      return store
        .list()
        .map((entry) => [entry.id, entry.status, entry.answeredAt]);
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("two windows open independently over the same queue without answering", async () => {
  const fixture = makeStoreFixture();
  const writerV1 = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "download",
    reason: "First version requires approval",
  });
  fixture.clock.advanceMinutes(2);
  const unrelated = fixture.store.add({
    kind: "flagged",
    itemId: "skill:audit",
    itemName: "Audit Skill",
    version: "2.1.0",
    operation: "load",
    reason: "Metadata flagged for review",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const first = await coordinator.openWindow("window-a");
  const second = await coordinator.openWindow("window-b");

  assert.equal(first.result.status, "list");
  assert.equal(first.result.windowId, "window-a");
  assert.equal(second.result.status, "list");
  assert.equal(second.result.windowId, "window-b");
  assert.deepEqual(coordinator.listWindowIds(), ["window-a", "window-b"]);
  assert.deepEqual(accessibilityProblems(first.result.view), []);
  assert.deepEqual(accessibilityProblems(second.result.view), []);

  // Window A inspects writerV1; Window B inspects unrelated.
  const detailA = await first.window.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [writerV1.id],
  });
  const detailB = await second.window.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [unrelated.id],
  });

  assert.equal(detailA.status, "detail");
  assert.equal(detailA.windowId, "window-a");
  assert.equal(detailA.request.id, writerV1.id);
  assert.equal(detailB.status, "detail");
  assert.equal(detailB.windowId, "window-b");
  assert.equal(detailB.request.id, unrelated.id);
  assert.deepEqual(accessibilityProblems(detailA.view), []);
  assert.deepEqual(accessibilityProblems(detailB.view), []);

  const detailAHtml = renderNodes(detailA.view.body);
  assert.ok(detailAHtml.includes(`value="${HANDOFF_PENDING_REVIEW_ACTION}"`));
  assert.ok(detailAHtml.includes(`value="${BACK_TO_PENDING_REQUESTS_ACTION}"`));
  assert.doesNotMatch(
    detailAHtml,
    /<button[^>]*>[^<]*(approve|refuse|deny|answer)[^<]*<\/button>/i,
  );
  assert.match(
    renderPage(detailA.view),
    /<title>Pending request details<\/title>/,
  );

  assert.equal(first.window.currentRequest().id, writerV1.id);
  assert.equal(second.window.currentRequest().id, unrelated.id);

  // Neither window changed any request status.
  assert.deepEqual(fixture.statusSnapshot(), [
    [writerV1.id, "waiting", null],
    [unrelated.id, "waiting", null],
  ]);
});

test("interleaved opens preserve per-window state when reads resolve out of order", async () => {
  const fixture = makeStoreFixture();
  const reqOne = fixture.store.add({
    kind: "approval",
    itemId: "skill:one",
    itemName: "Skill One",
    version: "1.0.0",
    operation: "download",
    reason: "Download approval needed",
  });
  fixture.clock.advanceMinutes(1);
  const reqTwo = fixture.store.add({
    kind: "score",
    itemId: "skill:two",
    itemName: "Skill Two",
    version: "1.0.0",
    operation: "load",
    reason: "Score question pending",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const winA = coordinator.window("window-a");
  const winB = coordinator.window("window-b");

  const gateA = deferred();
  const gateB = deferred();

  fixture.onNextRead(() => gateA.promise);
  const selectAPromise = winA.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [reqOne.id],
  });

  fixture.onNextRead(() => gateB.promise);
  const selectBPromise = winB.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [reqTwo.id],
  });

  // Resolve Window B first, then Window A.
  gateB.resolve();
  const resultB = await selectBPromise;
  gateA.resolve();
  const resultA = await selectAPromise;

  assert.equal(resultB.status, "detail");
  assert.equal(resultB.request.id, reqTwo.id);
  assert.equal(resultA.status, "detail");
  assert.equal(resultA.request.id, reqOne.id);
  assert.equal(winA.currentRequest().id, reqOne.id);
  assert.equal(winB.currentRequest().id, reqTwo.id);
  assert.deepEqual(accessibilityProblems(resultA.view), []);
  assert.deepEqual(accessibilityProblems(resultB.view), []);

  // Returning Window A to list does not clear Window B's selection.
  const backA = await winA.returnToList();
  assert.equal(backA.status, "list");
  assert.equal(winA.currentRequest(), null);
  assert.equal(winB.currentRequest().id, reqTwo.id);
});

test("handoff rereads queue after completion elsewhere and keeps unrelated work visible", async () => {
  const fixture = makeStoreFixture();
  const shared = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "download",
    reason: "Download needs owner review",
  });
  fixture.clock.advanceMinutes(1);
  const unrelated = fixture.store.add({
    kind: "flagged",
    itemId: "skill:checker",
    itemName: "Checker Skill",
    version: "3.0.0",
    operation: "load",
    reason: "Flagged for manual check",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const winA = coordinator.window("window-a");
  const winB = coordinator.window("window-b");

  await winA.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [shared.id],
  });
  await winB.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [shared.id],
  });

  // Window A's request is approved elsewhere (by a person directly on the store).
  fixture.clock.advanceMinutes(5);
  const answered = fixture.store.answer(shared.id, "yes", "person");
  assert.equal(answered.status, "answered");
  const expectedAnsweredAt = fixture.clock.now().toISOString();

  // Window B hands off to review: must reread queue and report already-handled.
  const readsBefore = fixture.readCount;
  const handoff = await winB.handoffToReview();
  assert.equal(fixture.readCount, readsBefore + 1);
  assert.equal(handoff.status, "already-handled");
  assert.equal(handoff.windowId, "window-b");
  assert.equal(handoff.requestId, shared.id);
  assert.equal(handoff.currentStatus, "approved");
  assert.equal(handoff.request.answeredAt, expectedAnsweredAt);
  assert.equal(handoff.pendingCount, 1);
  assert.equal(winB.currentRequest(), null);
  assert.deepEqual(accessibilityProblems(handoff.view), []);

  const html = renderNodes(handoff.view.body);
  assert.match(html, /approved/i);
  assert.ok(html.includes(expectedAnsweredAt));
  assert.match(html, /Unanswered requests: 1/);
  assert.ok(html.includes(`value="${unrelated.id}"`));
  assert.ok(!html.includes(`value="${shared.id}"`));
  assert.match(html, /Checker Skill/);

  // Unrelated request remains untouched and waiting.
  assert.deepEqual(fixture.statusSnapshot(), [
    [shared.id, "approved", expectedAnsweredAt],
    [unrelated.id, "waiting", null],
  ]);
});

test("superseding version with same label is never substituted for the original request", async () => {
  const fixture = makeStoreFixture();
  const original = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Original download approval",
  });
  fixture.clock.advanceMinutes(1);
  const unrelated = fixture.store.add({
    kind: "score",
    itemId: "skill:notes",
    itemName: "Notes Skill",
    version: "0.9.0",
    operation: "load",
    reason: "Unrelated score question",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const winA = coordinator.window("window-a");
  const winB = coordinator.window("window-b");

  await winA.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [original.id],
  });
  await winB.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [original.id],
  });

  // A superseding version with the exact same label arrives while original is still waiting.
  fixture.clock.advanceMinutes(2);
  const superseding = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "2.0.0",
    operation: "download",
    reason: "Superseding version approval",
  });

  // While original is still waiting, handoff keeps original identity and flags candidate.
  const stillWaitingHandoff = await winA.handoffToReview();
  assert.equal(stillWaitingHandoff.status, "handoff-ready");
  assert.equal(stillWaitingHandoff.request.id, original.id);
  assert.equal(stillWaitingHandoff.request.version, "1.0.0");
  assert.equal(stillWaitingHandoff.supersedingCandidates.length, 1);
  assert.equal(stillWaitingHandoff.supersedingCandidates[0].id, superseding.id);
  assert.equal(stillWaitingHandoff.pendingCount, 3);
  assert.deepEqual(accessibilityProblems(stillWaitingHandoff.view), []);

  // Original is refused elsewhere.
  fixture.clock.advanceMinutes(3);
  fixture.store.answer(original.id, "no", "person");

  // Window B hands off using the action form for the original request ID.
  const staleHandoff = await winB.select({
    action: [HANDOFF_PENDING_REVIEW_ACTION],
    requestId: [original.id],
  });
  assert.equal(staleHandoff.status, "refreshed");
  assert.equal(staleHandoff.reason, "stale-or-missing");
  assert.equal(winB.currentRequest(), null);
  assert.deepEqual(accessibilityProblems(staleHandoff.view), []);

  const html = renderNodes(staleHandoff.view.body);
  assert.match(html, /refused/i);
  assert.match(html, /not substituted/i);
  assert.match(html, /Unanswered requests: 2/);
  assert.ok(html.includes(`value="${superseding.id}"`));
  assert.ok(html.includes(`value="${unrelated.id}"`));
  assert.ok(!html.includes(`value="${original.id}"`));

  // Superseding and unrelated requests remain waiting and unanswered.
  assert.deepEqual(fixture.statusSnapshot(), [
    [original.id, "refused", fixture.clock.now().toISOString()],
    [unrelated.id, "waiting", null],
    [superseding.id, "waiting", null],
  ]);
});

test("missing original request keeps superseding and unrelated waiting work visible", async () => {
  const fixture = makeStoreFixture();
  const original = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Original load approval",
  });
  fixture.clock.advanceMinutes(1);
  const superseding = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.1.0",
    operation: "load",
    reason: "Newer load approval",
  });
  fixture.clock.advanceMinutes(1);
  const unrelated = fixture.store.add({
    kind: "flagged",
    itemId: "skill:helper",
    itemName: "Helper Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Flagged helper",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const win = coordinator.window("window-a");
  await win.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [original.id],
  });

  // Original disappears from queue snapshot.
  fixture.setOverrideList([superseding, unrelated]);
  const handoff = await win.handoffToReview();
  assert.equal(handoff.status, "not-found");
  assert.equal(handoff.requestId, original.id);
  assert.equal(handoff.reason, "missing");
  assert.equal(handoff.pendingCount, 2);
  assert.equal(handoff.supersedingCandidates.length, 1);
  assert.equal(handoff.supersedingCandidates[0].id, superseding.id);
  assert.equal(win.currentRequest(), null);
  assert.deepEqual(accessibilityProblems(handoff.view), []);

  const html = renderNodes(handoff.view.body);
  assert.match(html, /not substituted/i);
  assert.match(html, /Unanswered requests: 2/);
  assert.ok(html.includes(`value="${superseding.id}"`));
  assert.ok(html.includes(`value="${unrelated.id}"`));
});

test("reused request ID with changed version or operation fails identity check", async () => {
  const fixture = makeStoreFixture();
  const original = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Original download approval",
  });
  fixture.clock.advanceMinutes(1);
  const unrelated = fixture.store.add({
    kind: "approval",
    itemId: "skill:other",
    itemName: "Other Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Other waiting request",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const win = coordinator.window("window-a");
  await win.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [original.id],
  });

  // Corrupt/replace the record under the same ID with a different version.
  const swapped = {
    ...original,
    version: "9.9.9",
    reason: "Swapped version reusing ID",
  };
  fixture.setOverrideList([swapped, unrelated]);

  const handoff = await win.handoffToReview();
  assert.equal(handoff.status, "identity-mismatch");
  assert.equal(handoff.reason, "identity-mismatch");
  assert.equal(handoff.requestId, original.id);
  assert.equal(win.currentRequest(), null);
  assert.deepEqual(accessibilityProblems(handoff.view), []);

  const html = renderNodes(handoff.view.body);
  assert.match(html, /no longer matches the version or identity/i);
  assert.ok(html.includes(`value="${unrelated.id}"`));
});

test("temporary read failure preserves selection and recovers on subsequent handoff", async () => {
  const fixture = makeStoreFixture();
  const target = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Approval required",
  });
  fixture.clock.advanceMinutes(1);
  const unrelated = fixture.store.add({
    kind: "flagged",
    itemId: "skill:keep",
    itemName: "Keep Skill",
    version: "2.0.0",
    operation: "load",
    reason: "Unrelated waiting item",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  const win = coordinator.window("window-a");
  await win.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [target.id],
  });

  // Queue updates while failing to read.
  fixture.clock.advanceMinutes(2);
  fixture.store.answer(target.id, "no", "person");
  fixture.setFailRead(true);

  const failed = await win.handoffToReview();
  assert.equal(failed.status, "unavailable");
  assert.equal(failed.windowId, "window-a");
  assert.equal(win.currentRequest().id, target.id);
  assert.deepEqual(accessibilityProblems(failed.view), []);
  const failedHtml = renderNodes(failed.view.body);
  assert.match(failedHtml, /unavailable/i);
  assert.match(failedHtml, /does not mean the queue is empty/i);
  assert.ok(failedHtml.includes(`value="${RETRY_PENDING_REQUESTS_ACTION}"`));

  // Malformed reader payload also fails closed as unavailable.
  fixture.setFailRead(false);
  fixture.setOverrideList([{ broken: true }]);
  const malformed = await win.handoffToReview();
  assert.equal(malformed.status, "unavailable");
  assert.equal(win.currentRequest().id, target.id);

  // Recovery rereads the real queue and reports the updated refused status.
  fixture.setOverrideList(null);
  const recovered = await win.handoffToReview();
  assert.equal(recovered.status, "already-handled");
  assert.equal(recovered.currentStatus, "refused");
  assert.equal(recovered.pendingCount, 1);
  assert.equal(win.currentRequest(), null);
  assert.deepEqual(accessibilityProblems(recovered.view), []);
  const recoveredHtml = renderNodes(recovered.view.body);
  assert.match(recoveredHtml, /refused/i);
  assert.ok(recoveredHtml.includes(`value="${unrelated.id}"`));
  assert.ok(!recoveredHtml.includes(`value="${target.id}"`));
});

test("rejects invalid arguments and forged actions with no side effects", async () => {
  assert.throws(() => createTwoWindowPendingReview(null), TypeError);
  assert.throws(() => createTwoWindowPendingReview({}), TypeError);

  const fixture = makeStoreFixture();
  const target = fixture.store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Approval required",
  });

  const coordinator = createTwoWindowPendingReview(fixture.reader);
  assert.throws(() => coordinator.window(""), TypeError);
  assert.throws(() => coordinator.window("   "), TypeError);

  const win = coordinator.window("window-a");

  // Handoff with no selected request refreshes safely.
  const emptyHandoff = await win.handoffToReview();
  assert.equal(emptyHandoff.status, "refreshed");
  assert.equal(emptyHandoff.reason, "invalid-selection");
  assert.deepEqual(accessibilityProblems(emptyHandoff.view), []);

  const forged = [
    null,
    {},
    { action: ["approve"], requestId: [target.id] },
    { action: ["answer-yes"], requestId: [target.id] },
    {
      action: [HANDOFF_PENDING_REVIEW_ACTION, "approve"],
      requestId: [target.id],
    },
    { action: [HANDOFF_PENDING_REVIEW_ACTION], requestId: ["  "] },
    { action: [HANDOFF_PENDING_REVIEW_ACTION] },
  ];

  for (const payload of forged) {
    const result = await win.handoffToReview(payload);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
    assert.deepEqual(accessibilityProblems(result.view), []);
  }

  assert.deepEqual(fixture.statusSnapshot(), [[target.id, "waiting", null]]);
});

test("source is read-only with no timers, answers, or browser calls", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "pending-review-two-windows.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\.\s*add\s*\(/);
  assert.doesNotMatch(source, /\b(?:files|store|queue)\s*\.\s*replace\s*\(/);
  assert.doesNotMatch(source, /\.\s*withLock\s*\(/);
  assert.doesNotMatch(source, /\b(setTimeout|setInterval|setImmediate)\b/);
  assert.doesNotMatch(source, /packages\/server|\.\.\/\.\.\/server|loader/i);
});
