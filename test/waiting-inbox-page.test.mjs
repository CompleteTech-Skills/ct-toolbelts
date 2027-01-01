import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  ANSWER_PENDING_REQUEST_ACTION,
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createWaitingInboxPage,
} from "../packages/picker/src/waiting-inbox-page.ts";

function makeQueueHarness(initialEntries = []) {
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
    queue: {
      async list() {
        readCount += 1;
        if (failRead) {
          throw new Error("queue refresh failed");
        }
        return entries.map((entry) => ({ ...entry }));
      },
    },
  };
}

function answerPayload(request, choice) {
  return {
    action: [ANSWER_PENDING_REQUEST_ACTION],
    choice: [choice],
    requestId: [request.id],
    kind: [request.kind],
    itemId: [request.itemId],
    itemName: [request.itemName],
    version: [request.version],
    operation: [request.operation],
    reason: [request.reason],
    askedAt: [request.askedAt],
  };
}

const matchingFirst = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "download",
  reason: "Owner approval required",
  id: "wait-1",
  askedAt: "2026-12-30T10:00:00.000Z",
  status: "waiting",
  answeredAt: null,
};

const matchingSecond = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "download",
  reason: "Owner approval required",
  id: "wait-2",
  askedAt: "2026-12-30T10:00:00.000Z",
  status: "waiting",
  answeredAt: null,
};

test("rebuilds inbox from injected queue, distinguishes matching labels, and returns an intention tied to the exact record", async () => {
  const harness = makeQueueHarness([matchingFirst, matchingSecond]);
  const page = createWaitingInboxPage(harness.queue);

  const opened = await page.open("Reopened waiting inbox.");
  assert.equal(opened.status, "list");
  assert.equal(opened.grantsPermission, false);
  assert.equal(opened.startsLoad, false);
  assert.equal(harness.readCount, 1);
  assert.deepEqual(accessibilityProblems(opened.view), []);
  const listHtml = renderNodes(opened.view.body);
  assert.match(listHtml, /Reopened waiting inbox\./);
  assert.match(listHtml, /Unanswered requests: 2/);
  assert.ok(listHtml.includes(`value="${matchingFirst.id}"`));
  assert.ok(listHtml.includes(`value="${matchingSecond.id}"`));
  assert.ok(
    listHtml.includes(`(${matchingFirst.itemId}, ${matchingFirst.id})`),
  );
  assert.ok(
    listHtml.includes(`(${matchingSecond.itemId}, ${matchingSecond.id})`),
  );

  // Select the second simultaneous wait with matching labels.
  const detail = await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [matchingSecond.id],
  });
  assert.equal(detail.status, "detail");
  assert.equal(detail.grantsPermission, false);
  assert.equal(detail.startsLoad, false);
  assert.equal(detail.request.id, matchingSecond.id);
  assert.equal(Object.isFrozen(detail.request), true);
  assert.deepEqual(accessibilityProblems(detail.view), []);
  const detailHtml = renderNodes(detail.view.body);
  assert.match(detailHtml, /wait-2/);
  assert.doesNotMatch(detailHtml, /wait-1/);
  assert.ok(detailHtml.includes(`value="${ANSWER_PENDING_REQUEST_ACTION}"`));
  assert.ok(detailHtml.includes(`value="${BACK_TO_PENDING_REQUESTS_ACTION}"`));
  assert.match(
    renderPage(detail.view),
    /<title>Pending request details<\/title>/,
  );

  // Submitting a choice returns a response intention tied to wait-2 only.
  const answered = await page.select(answerPayload(matchingSecond, "yes"));
  assert.equal(answered.status, "response-intention");
  assert.equal(answered.grantsPermission, false);
  assert.equal(answered.startsLoad, false);
  assert.equal(Object.isFrozen(answered.intention), true);
  assert.equal(Object.isFrozen(answered.intention.request), true);
  assert.deepEqual(answered.intention, {
    requestId: matchingSecond.id,
    choice: "yes",
    request: {
      id: matchingSecond.id,
      kind: matchingSecond.kind,
      itemId: matchingSecond.itemId,
      itemName: matchingSecond.itemName,
      version: matchingSecond.version,
      operation: matchingSecond.operation,
      reason: matchingSecond.reason,
      askedAt: matchingSecond.askedAt,
      status: "waiting",
      answeredAt: null,
    },
    by: "person",
    grantsPermission: false,
    startsLoad: false,
  });
  assert.deepEqual(accessibilityProblems(answered.view), []);
  const confirmationHtml = renderNodes(answered.view.body);
  assert.match(confirmationHtml, /does not grant permission/i);
  assert.match(confirmationHtml, /start a load/i);

  // The waiting inbox itself never mutates the queue or grants permission.
  assert.deepEqual(
    harness
      .snapshot()
      .map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [
      [matchingFirst.id, "waiting", null],
      [matchingSecond.id, "waiting", null],
    ],
  );
});

test("rechecks queue on return from detail and rejects earlier reply for replaced or resolved request", async () => {
  const harness = makeQueueHarness([matchingFirst, matchingSecond]);
  const page = createWaitingInboxPage(harness.queue);

  await page.open();
  const detail = await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [matchingFirst.id],
  });
  assert.equal(detail.status, "detail");

  // Case 1: request is resolved concurrently while inspecting detail.
  harness.setEntries([
    {
      ...matchingFirst,
      status: "refused",
      answeredAt: "2026-12-30T10:05:00.000Z",
    },
    matchingSecond,
  ]);
  const rejectedResolved = await page.select(
    answerPayload(matchingFirst, "yes"),
  );
  assert.equal(rejectedResolved.status, "refreshed");
  assert.equal(rejectedResolved.reason, "replaced-or-resolved");
  assert.equal(rejectedResolved.grantsPermission, false);
  assert.equal(rejectedResolved.startsLoad, false);
  assert.deepEqual(accessibilityProblems(rejectedResolved.view), []);
  const resolvedListHtml = renderNodes(rejectedResolved.view.body);
  assert.ok(!resolvedListHtml.includes(`value="${matchingFirst.id}"`));
  assert.ok(resolvedListHtml.includes(`value="${matchingSecond.id}"`));

  // Case 2: request is replaced in-place with the same id but different version/reason.
  const replacedSecond = {
    ...matchingSecond,
    version: "2.0.0",
    reason: "Updated version requires fresh approval",
    askedAt: "2026-12-30T10:10:00.000Z",
  };
  harness.setEntries([matchingSecond]);
  const secondDetail = await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [matchingSecond.id],
  });
  assert.equal(secondDetail.status, "detail");

  harness.setEntries([replacedSecond]);
  const rejectedReplaced = await page.select(
    answerPayload(matchingSecond, "yes"),
  );
  assert.equal(rejectedReplaced.status, "refreshed");
  assert.equal(rejectedReplaced.reason, "replaced-or-resolved");
  assert.equal(rejectedReplaced.grantsPermission, false);
  assert.equal(rejectedReplaced.startsLoad, false);
  assert.deepEqual(accessibilityProblems(rejectedReplaced.view), []);
  assert.match(renderNodes(rejectedReplaced.view.body), /2\.0\.0/);

  // Case 3: returning from detail clears active selection so an earlier reply cannot apply.
  const freshDetail = await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [replacedSecond.id],
  });
  assert.equal(freshDetail.status, "detail");

  const returned = await page.returnToList();
  assert.equal(returned.status, "list");
  assert.equal(returned.grantsPermission, false);
  assert.equal(returned.startsLoad, false);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const staleAfterReturn = await page.select(
    answerPayload(replacedSecond, "yes"),
  );
  assert.equal(staleAfterReturn.status, "refreshed");
  assert.equal(staleAfterReturn.reason, "invalid-selection");
  assert.equal(staleAfterReturn.grantsPermission, false);
  assert.equal(staleAfterReturn.startsLoad, false);
});

test("handles queue refresh failure distinctly from empty queue and recovers on retry", async () => {
  const harness = makeQueueHarness([matchingFirst, matchingSecond]);
  const page = createWaitingInboxPage(harness.queue);

  const opened = await page.open();
  assert.equal(opened.status, "list");

  const detail = await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [matchingFirst.id],
  });
  assert.equal(detail.status, "detail");

  harness.setFailRead(true);
  const failedAnswer = await page.select(answerPayload(matchingFirst, "no"));
  assert.equal(failedAnswer.status, "unavailable");
  assert.equal(failedAnswer.grantsPermission, false);
  assert.equal(failedAnswer.startsLoad, false);
  assert.deepEqual(accessibilityProblems(failedAnswer.view), []);
  const unavailableHtml = renderNodes(failedAnswer.view.body);
  assert.match(unavailableHtml, /unavailable/i);
  assert.match(unavailableHtml, /does not mean the queue is empty/i);
  assert.doesNotMatch(unavailableHtml, /no unanswered requests/i);
  assert.ok(
    unavailableHtml.includes(`value="${RETRY_PENDING_REQUESTS_ACTION}"`),
  );

  const failedReturn = await page.returnToList();
  assert.equal(failedReturn.status, "unavailable");

  const failedClose = await page.close();
  assert.equal(failedClose.status, "unavailable");

  harness.setFailRead(false);
  const recovered = await page.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(recovered.status, "list");
  assert.deepEqual(accessibilityProblems(recovered.view), []);
  assert.match(renderNodes(recovered.view.body), /Unanswered requests: 2/);
});

test("closing without answering leaves requests waiting and reopening lets the surviving request be selected", async () => {
  const harness = makeQueueHarness([matchingFirst, matchingSecond]);
  const page = createWaitingInboxPage(harness.queue);

  await page.open();
  const closed = await page.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(closed.status, "closed");
  assert.equal(closed.grantsPermission, false);
  assert.equal(closed.startsLoad, false);
  assert.deepEqual(accessibilityProblems(closed.view), []);
  assert.match(renderNodes(closed.view.body), /Closed without answering/i);

  // First request is resolved while closed; second request survives.
  harness.setEntries([
    {
      ...matchingFirst,
      status: "approved",
      answeredAt: "2026-12-30T10:20:00.000Z",
    },
    matchingSecond,
  ]);

  const reopened = await page.open();
  assert.equal(reopened.status, "list");
  assert.deepEqual(accessibilityProblems(reopened.view), []);
  const html = renderNodes(reopened.view.body);
  assert.match(html, /Unanswered requests: 1/);
  assert.ok(!html.includes(`value="${matchingFirst.id}"`));
  assert.ok(html.includes(`value="${matchingSecond.id}"`));

  const survivingDetail = await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [matchingSecond.id],
  });
  assert.equal(survivingDetail.status, "detail");
  assert.equal(survivingDetail.request.id, matchingSecond.id);

  const declined = await page.select(answerPayload(matchingSecond, "no"));
  assert.equal(declined.status, "response-intention");
  assert.equal(declined.intention.requestId, matchingSecond.id);
  assert.equal(declined.intention.choice, "no");
  assert.equal(declined.intention.grantsPermission, false);
  assert.equal(declined.intention.startsLoad, false);
});

test("surrounding caller can continue while no answer exists and unanswered requests never grant permission", async () => {
  let seq = 0;
  const store = createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `core-wait-${++seq}`,
  });
  const req = store.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "load",
    reason: "First load needs approval",
  });

  const message = agentWaitingMessage(req);
  assert.match(message, /waiting for the user/i);
  assert.match(message, /was not loaded/i);
  assert.match(message, /carry on with other work/i);

  const page = createWaitingInboxPage({
    async list() {
      return store.list();
    },
  });

  // Open and close without answering: caller continues and cannot take/load.
  const opened = await page.open();
  assert.equal(opened.status, "list");
  const closed = await page.close();
  assert.equal(closed.status, "closed");

  assert.equal(
    store.take(req.id, {
      kind: req.kind,
      itemId: req.itemId,
      version: req.version,
      operation: req.operation,
    }),
    false,
  );
  assert.equal(store.list()[0].status, "waiting");

  // Reopen and produce a response intention: still no permission granted or load started.
  await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [req.id],
  });
  const intentionResult = await page.select(answerPayload(req, "yes"));
  assert.equal(intentionResult.status, "response-intention");
  assert.equal(intentionResult.grantsPermission, false);
  assert.equal(intentionResult.startsLoad, false);
  assert.equal(store.list()[0].status, "waiting");
  assert.equal(
    store.take(req.id, {
      kind: req.kind,
      itemId: req.itemId,
      version: req.version,
      operation: req.operation,
    }),
    false,
  );
});

test("rejects invalid readers and malformed answer payloads without side effects", async () => {
  assert.throws(() => createWaitingInboxPage(null), TypeError);
  assert.throws(() => createWaitingInboxPage({}), TypeError);

  const harness = makeQueueHarness([matchingFirst]);
  const page = createWaitingInboxPage(harness.queue);
  await page.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [matchingFirst.id],
  });

  const invalidPayloads = [
    null,
    undefined,
    {},
    { ...answerPayload(matchingFirst, "maybe") },
    { ...answerPayload(matchingFirst, "yes"), version: [""] },
    { ...answerPayload(matchingFirst, "yes"), choice: ["yes", "no"] },
    { action: ["approve"], requestId: [matchingFirst.id] },
  ];

  for (const payload of invalidPayloads) {
    const result = await page.select(payload);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
    assert.equal(result.grantsPermission, false);
    assert.equal(result.startsLoad, false);
    assert.deepEqual(accessibilityProblems(result.view), []);
  }

  assert.deepEqual(
    harness
      .snapshot()
      .map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [[matchingFirst.id, "waiting", null]],
  );
});

test("source is read-only and never grants permission or starts a load", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "waiting-inbox-page.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\.\s*add\s*\(/);
  assert.doesNotMatch(source, /\b(?:files|store|queue)\s*\.\s*replace\s*\(/);
  assert.doesNotMatch(source, /\.\s*withLock\s*\(/);
  assert.doesNotMatch(source, /packages\/server|\.\.\/\.\.\/server|loader/i);
});
