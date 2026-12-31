import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createPendingSelectionReturn,
} from "../packages/picker/src/pending-selection-return.ts";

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

const firstSameName = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "download",
  reason: "Initial download requires owner approval",
  id: "req-writer-1",
  askedAt: "2026-12-30T10:00:00.000Z",
  status: "waiting",
  answeredAt: null,
};

const secondSameName = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.3.0",
  operation: "load",
  reason: "New version load requires owner approval",
  id: "req-writer-2",
  askedAt: "2026-12-30T10:05:00.000Z",
  status: "waiting",
  answeredAt: null,
};

const arrivalDuringInspection = {
  kind: "flagged",
  itemId: "skill:reviewer",
  itemName: "Reviewer Skill",
  version: "2.0.1",
  operation: "load",
  reason: "Flagged metadata changed upstream",
  id: "req-reviewer-3",
  askedAt: "2026-12-30T10:12:00.000Z",
  status: "waiting",
  answeredAt: null,
};

test("two requests for one name show exact details independently and return without answering", async () => {
  const fixture = makeFixtureReader([firstSameName, secondSameName]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const list = await controller.open();
  assert.equal(list.status, "list");
  assert.deepEqual(accessibilityProblems(list.view), []);
  const listHtml = renderNodes(list.view.body);
  assert.match(listHtml, /Unanswered requests: 2/);
  assert.ok(listHtml.includes(`value="${firstSameName.id}"`));
  assert.ok(listHtml.includes(`value="${secondSameName.id}"`));

  // Inspect the first request.
  const firstDetail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [firstSameName.id],
  });
  assert.equal(firstDetail.status, "detail");
  assert.equal(firstDetail.request.id, firstSameName.id);
  assert.equal(Object.isFrozen(firstDetail.request), true);
  assert.deepEqual(accessibilityProblems(firstDetail.view), []);
  const firstHtml = renderNodes(firstDetail.view.body);
  assert.match(firstHtml, /<dd>download<\/dd>/);
  assert.match(firstHtml, /<dd>1\.2\.0<\/dd>/);
  assert.match(firstHtml, /<dd>2026-12-30T10:00:00\.000Z<\/dd>/);
  assert.match(firstHtml, /Initial download requires owner approval/);
  assert.doesNotMatch(firstHtml, /New version load requires owner approval/);
  assert.ok(firstHtml.includes(`value="${BACK_TO_PENDING_REQUESTS_ACTION}"`));
  assert.doesNotMatch(
    firstHtml,
    /<input[^>]*name="action"[^>]*value="(?!back-to-pending-requests")/i,
  );
  assert.doesNotMatch(
    firstHtml,
    /<button[^>]*>[^<]*(approve|refuse|deny|answer)[^<]*<\/button>/i,
  );
  assert.match(
    renderPage(firstDetail.view),
    /<title>Pending request details<\/title>/,
  );

  // Return to the list and inspect the second request for the same name.
  const returned = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(returned.status, "list");
  assert.deepEqual(accessibilityProblems(returned.view), []);
  assert.match(renderNodes(returned.view.body), /Unanswered requests: 2/);

  const secondDetail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [secondSameName.id],
  });
  assert.equal(secondDetail.status, "detail");
  assert.equal(secondDetail.request.id, secondSameName.id);
  assert.deepEqual(accessibilityProblems(secondDetail.view), []);
  const secondHtml = renderNodes(secondDetail.view.body);
  assert.match(secondHtml, /<dd>load<\/dd>/);
  assert.match(secondHtml, /<dd>1\.3\.0<\/dd>/);
  assert.match(secondHtml, /<dd>2026-12-30T10:05:00\.000Z<\/dd>/);
  assert.match(secondHtml, /New version load requires owner approval/);
  assert.doesNotMatch(secondHtml, /Initial download requires owner approval/);

  // Neither request was answered or modified by navigation.
  assert.deepEqual(
    fixture
      .snapshot()
      .map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [
      [firstSameName.id, "waiting", null],
      [secondSameName.id, "waiting", null],
    ],
  );
});

test("concurrent refusal during inspection disappears on return and new arrival appears", async () => {
  const fixture = makeFixtureReader([firstSameName, secondSameName]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const initialList = await controller.open();
  assert.equal(initialList.status, "list");

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [firstSameName.id],
  });
  assert.equal(detail.status, "detail");
  assert.equal(fixture.readCount, 2);

  // While the person inspects req-writer-1, it is refused concurrently and req-reviewer-3 arrives.
  const concurrentlyRefused = {
    ...firstSameName,
    status: "refused",
    answeredAt: "2026-12-30T10:11:00.000Z",
  };
  fixture.setEntries([
    concurrentlyRefused,
    secondSameName,
    arrivalDuringInspection,
  ]);

  const returned = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(returned.status, "list");
  assert.equal(fixture.readCount, 3);
  assert.deepEqual(accessibilityProblems(returned.view), []);

  const returnedHtml = renderNodes(returned.view.body);
  assert.match(returnedHtml, /Unanswered requests: 2/);
  assert.ok(!returnedHtml.includes(`value="${firstSameName.id}"`));
  assert.ok(returnedHtml.includes(`value="${secondSameName.id}"`));
  assert.ok(returnedHtml.includes(`value="${arrivalDuringInspection.id}"`));
  assert.match(returnedHtml, /Reviewer Skill/);

  // Re-selecting the refused entry refreshes without opening stale details.
  const staleSelect = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [firstSameName.id],
  });
  assert.equal(staleSelect.status, "refreshed");
  assert.equal(staleSelect.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(staleSelect.view), []);
});

test("failed return distinguishes unavailable state from empty queue and recovers on retry", async () => {
  const fixture = makeFixtureReader([firstSameName, secondSameName]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [firstSameName.id],
  });
  assert.equal(detail.status, "detail");

  // Queue updates while failing to read: first completed, new arrival waiting.
  fixture.setEntries([
    {
      ...firstSameName,
      status: "approved",
      answeredAt: "2026-12-30T10:10:00.000Z",
    },
    secondSameName,
    arrivalDuringInspection,
  ]);
  fixture.setFailRead(true);

  const failedReturn = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(failedReturn.status, "unavailable");
  assert.deepEqual(accessibilityProblems(failedReturn.view), []);
  const unavailableHtml = renderNodes(failedReturn.view.body);
  assert.match(unavailableHtml, /unavailable/i);
  assert.match(unavailableHtml, /does not mean the queue is empty/i);
  assert.doesNotMatch(unavailableHtml, /no unanswered requests/i);
  assert.ok(
    unavailableHtml.includes(`value="${RETRY_PENDING_REQUESTS_ACTION}"`),
  );

  // Direct returnToList() also preserves the unavailable distinction.
  const failedDirectReturn = await controller.returnToList();
  assert.equal(failedDirectReturn.status, "unavailable");
  assert.doesNotMatch(
    renderNodes(failedDirectReturn.view.body),
    /no unanswered requests/i,
  );

  // Retrying while still failing remains unavailable.
  const failedRetry = await controller.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(failedRetry.status, "unavailable");

  // Once the reader recovers, retrying displays the refreshed queue.
  fixture.setFailRead(false);
  const recovered = await controller.select({
    action: [RETRY_PENDING_REQUESTS_ACTION],
  });
  assert.equal(recovered.status, "list");
  assert.deepEqual(accessibilityProblems(recovered.view), []);
  const recoveredHtml = renderNodes(recovered.view.body);
  assert.match(recoveredHtml, /Unanswered requests: 2/);
  assert.ok(!recoveredHtml.includes(`value="${firstSameName.id}"`));
  assert.ok(recoveredHtml.includes(`value="${secondSameName.id}"`));
  assert.ok(recoveredHtml.includes(`value="${arrivalDuringInspection.id}"`));
});

test("empty queue on return is distinct from a read failure", async () => {
  const fixture = makeFixtureReader([firstSameName]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const detail = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [firstSameName.id],
  });
  assert.equal(detail.status, "detail");

  fixture.setEntries([
    {
      ...firstSameName,
      status: "refused",
      answeredAt: "2026-12-30T10:15:00.000Z",
    },
  ]);

  const returned = await controller.returnToList();
  assert.equal(returned.status, "list");
  assert.deepEqual(accessibilityProblems(returned.view), []);
  const html = renderNodes(returned.view.body);
  assert.match(html, /no unanswered requests/i);
  assert.doesNotMatch(html, /unavailable/i);
  assert.doesNotMatch(html, /name="requestId"/);
});

test("rejects invalid readers and refuses forged or malformed actions without side effects", async () => {
  assert.throws(() => createPendingSelectionReturn(null), TypeError);
  assert.throws(() => createPendingSelectionReturn({}), TypeError);

  const fixture = makeFixtureReader([firstSameName]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const invalidActions = [
    null,
    undefined,
    {},
    { action: ["approve"], requestId: [firstSameName.id] },
    { action: ["answer-yes"], requestId: [firstSameName.id] },
    {
      action: [BACK_TO_PENDING_REQUESTS_ACTION, OPEN_PENDING_REQUEST_ACTION],
      requestId: [firstSameName.id],
    },
    { action: [BACK_TO_PENDING_REQUESTS_ACTION, "approve"] },
  ];

  for (const payload of invalidActions) {
    const result = await controller.select(payload);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
    assert.deepEqual(accessibilityProblems(result.view), []);
  }

  assert.deepEqual(
    fixture
      .snapshot()
      .map((entry) => [entry.id, entry.status, entry.answeredAt]),
    [[firstSameName.id, "waiting", null]],
  );
});

test("source is read-only and has no answer or agent action calls", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "pending-selection-return.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\.\s*add\s*\(/);
  assert.doesNotMatch(source, /\b(?:files|store|queue)\s*\.\s*replace\s*\(/);
  assert.doesNotMatch(source, /\.\s*withLock\s*\(/);
  assert.doesNotMatch(source, /packages\/server|\.\.\/\.\.\/server|loader/i);
});
