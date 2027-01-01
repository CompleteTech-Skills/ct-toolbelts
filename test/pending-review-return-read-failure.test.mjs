import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createPendingSelectionReturn } from "../packages/picker/src/pending-selection-return.ts";

function makeRequest(overrides) {
  return {
    kind: "approval",
    itemId: "skill:writer-v1",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Review this version before loading",
    id: "request-writer-v1",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

const selectedRequest = makeRequest({ id: "request-selected" });
const oldNamesake = makeRequest({
  id: "request-writer-v2",
  itemId: "skill:writer-v2",
  version: "2.0.0",
  askedAt: "2026-12-30T10:05:00.000Z",
});
const concurrentRequest = makeRequest({
  id: "request-concurrent",
  itemId: "skill:editor",
  itemName: "Editor Skill",
  version: "3.1.0",
  askedAt: "2026-12-30T10:10:00.000Z",
});
const replacementNamesake = makeRequest({
  id: "request-writer-v3",
  itemId: "skill:writer-v3",
  version: "3.0.0",
  askedAt: "2026-12-30T09:55:00.000Z",
});

function makeScriptedReader(initialEntries) {
  let entries = initialEntries.map((entry) => ({ ...entry }));
  const failures = new Set([3, 4]);
  let readCount = 0;
  let answerCalls = 0;

  return {
    get answerCalls() {
      return answerCalls;
    },
    get readCount() {
      return readCount;
    },
    setEntries(nextEntries) {
      entries = nextEntries.map((entry) => ({ ...entry }));
    },
    snapshot() {
      return entries.map((entry) => ({ ...entry }));
    },
    reader: {
      async list() {
        readCount += 1;
        if (failures.has(readCount)) {
          throw new Error(`scripted read failure ${readCount}`);
        }
        return entries.map((entry) => ({ ...entry }));
      },
      answer() {
        answerCalls += 1;
        throw new Error("browsing must not answer a request");
      },
    },
  };
}

function renderedSubmission(view, buttonName, requestId) {
  const html = renderNodes(view.body);
  const escapedName = buttonName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const formMatches = [...html.matchAll(/<form[^>]*>([\s\S]*?)<\/form>/g)];
  const form = formMatches.find(([, contents]) =>
    new RegExp(`<button[^>]*>${escapedName}<\\/button>`).test(contents),
  );
  assert.ok(form, `rendered form for ${buttonName} exists`);
  const action = form[1].match(/name="action" value="([^"]+)"/);
  assert.ok(action, `${buttonName} form renders an action`);
  const values = { action: [action[1]] };
  if (requestId !== undefined) {
    const selected = form[1].match(/name="requestId" value="([^"]+)"/);
    assert.equal(selected?.[1], requestId);
    values.requestId = [selected[1]];
  }
  return values;
}

function snapshotTuples(entries) {
  return entries.map(({ id, version, status, answeredAt }) => [
    id,
    version,
    status,
    answeredAt,
  ]);
}

test("failed return retries the rendered action against the latest queue without answering", async () => {
  const fixture = makeScriptedReader([
    selectedRequest,
    oldNamesake,
    concurrentRequest,
  ]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const initial = await controller.open();
  assert.equal(initial.status, "list");
  assert.deepEqual(accessibilityProblems(initial.view), []);
  assert.ok(
    renderNodes(initial.view.body).indexOf("1.0.0") <
      renderNodes(initial.view.body).indexOf("2.0.0"),
  );
  const detail = await controller.select(
    renderedSubmission(
      initial.view,
      "Open review for load approval of Writer Skill 1.0.0",
      selectedRequest.id,
    ),
  );
  assert.equal(detail.status, "detail");
  assert.equal(detail.request.id, selectedRequest.id);
  assert.deepEqual(accessibilityProblems(detail.view), []);

  const failedReturn = await controller.select(
    renderedSubmission(detail.view, "Back to pending requests"),
  );
  assert.equal(failedReturn.status, "unavailable");
  assert.deepEqual(accessibilityProblems(failedReturn.view), []);
  assert.match(
    renderNodes(failedReturn.view.body),
    /does not mean the queue is empty/i,
  );

  // The order changes, a same-name request is reissued at a new version, and
  // another request is resolved elsewhere before the first retry.
  const externallyResolved = {
    ...concurrentRequest,
    status: "approved",
    answeredAt: "2026-12-30T10:20:00.000Z",
  };
  fixture.setEntries([
    replacementNamesake,
    externallyResolved,
    selectedRequest,
  ]);

  const failedRetry = await controller.select(
    renderedSubmission(failedReturn.view, "Retry loading pending requests"),
  );
  assert.equal(failedRetry.status, "unavailable");
  assert.deepEqual(accessibilityProblems(failedRetry.view), []);

  // Retry again from the action in the second unavailable view.
  const recovered = await controller.select(
    renderedSubmission(failedRetry.view, "Retry loading pending requests"),
  );
  assert.equal(recovered.status, "list");
  assert.deepEqual(accessibilityProblems(recovered.view), []);
  const recoveredHtml = renderNodes(recovered.view.body);
  assert.match(recoveredHtml, /Unanswered requests: 2/);
  assert.ok(recoveredHtml.indexOf("3.0.0") < recoveredHtml.indexOf("1.0.0"));
  assert.ok(recoveredHtml.includes(`value="${replacementNamesake.id}"`));
  assert.ok(recoveredHtml.includes(`value="${selectedRequest.id}"`));
  assert.ok(!recoveredHtml.includes(`value="${oldNamesake.id}"`));
  assert.ok(!recoveredHtml.includes(`value="${concurrentRequest.id}"`));
  assert.match(
    recovered.view.announcement,
    /2 unanswered requests waiting for review/i,
  );

  const staleNamesake = await controller.select({
    ...renderedSubmission(
      recovered.view,
      "Open review for load approval of Writer Skill 3.0.0",
      replacementNamesake.id,
    ),
    requestId: [oldNamesake.id],
  });
  assert.equal(staleNamesake.status, "refreshed");
  assert.equal(staleNamesake.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(staleNamesake.view), []);

  const replacementDetail = await controller.select(
    renderedSubmission(
      staleNamesake.view,
      "Open review for load approval of Writer Skill 3.0.0",
      replacementNamesake.id,
    ),
  );
  assert.equal(replacementDetail.status, "detail");
  assert.equal(replacementDetail.request.id, replacementNamesake.id);
  assert.equal(replacementDetail.request.version, "3.0.0");
  assert.deepEqual(accessibilityProblems(replacementDetail.view), []);

  const returnedAgain = await controller.select(
    renderedSubmission(replacementDetail.view, "Back to pending requests"),
  );
  assert.equal(returnedAgain.status, "list");
  const cancelled = await controller.select(
    renderedSubmission(returnedAgain.view, "Close without answering"),
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelled.view), []);

  // The externally resolved row stays resolved, and browsing did not alter any row.
  assert.deepEqual(snapshotTuples(fixture.snapshot()), [
    [replacementNamesake.id, "3.0.0", "waiting", null],
    [concurrentRequest.id, "3.1.0", "approved", externallyResolved.answeredAt],
    [selectedRequest.id, "1.0.0", "waiting", null],
  ]);

  fixture.setEntries([]);
  const empty = await controller.open();
  assert.equal(empty.status, "list");
  assert.deepEqual(accessibilityProblems(empty.view), []);
  assert.match(renderNodes(empty.view.body), /no unanswered requests/i);
  assert.match(empty.view.announcement, /no unanswered requests waiting/i);
  assert.equal(fixture.answerCalls, 0);
});
