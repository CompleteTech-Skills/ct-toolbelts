import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
} from "../packages/picker/src/pending-request-review.ts";
import {
  buildPendingRequestKindCrosswalk,
  pendingRequestDetailWithCrosswalkView,
  readPendingRequestCrosswalkSelection,
  renderPendingRequestKindCrosswalkSection,
} from "../packages/picker/src/pending-request-kind-crosswalk.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeQueue(initialInputs = []) {
  let tick = 0;
  let seq = 0;
  const startMs = Date.parse("2026-12-31T10:00:00.000Z");
  const queue = createWaitingRequests({
    now: () => new Date(startMs + tick++ * 60_000),
    newId: () => `req-${++seq}`,
  });
  const created = initialInputs.map((input) => queue.add(input));
  return { queue, created };
}

function makeSnapshotReader(requests) {
  let current = requests.map((entry) => ({ ...entry }));
  return {
    set(next) {
      current = next.map((entry) => ({ ...entry }));
    },
    reader: {
      list() {
        return current.map((entry) => ({ ...entry }));
      },
    },
  };
}

function collectActionValues(html) {
  return Array.from(
    html.matchAll(/<input[^>]*name="action"[^>]*value="([^"]*)"/gi),
    (match) => match[1],
  );
}

test("simultaneous download and load approval questions for the same item and version list each other", () => {
  const { queue, created } = makeQueue([
    {
      kind: "approval",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "download",
      reason: "Download requires review",
    },
    {
      kind: "approval",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "load",
      reason: "Load requires separate review",
    },
  ]);

  const [downloadReq, loadReq] = created;
  const result = readPendingRequestCrosswalkSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id],
    },
    queue,
  );

  assert.equal(result.status, "open");
  assert.equal(result.crosswalk.current.id, downloadReq.id);
  assert.equal(result.crosswalk.current.operation, "download");
  assert.equal(result.crosswalk.current.kind, "approval");
  assert.equal(result.crosswalk.totalForItemVersion, 2);
  assert.equal(result.crosswalk.siblings.length, 1);
  assert.deepEqual(result.crosswalk.distinctOperations, ["download", "load"]);
  assert.deepEqual(result.crosswalk.distinctKinds, ["approval"]);
  assert.equal(result.crosswalk.siblings[0].id, loadReq.id);
  assert.equal(result.crosswalk.siblings[0].operation, "load");
  assert.equal(result.crosswalk.siblings[0].kind, "approval");
  assert.equal(result.crosswalk.siblings[0].status, "waiting");
  assert.match(result.crosswalk.explanation, /1 other question/i);
  assert.match(result.crosswalk.explanation, /leaves/i);

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.crosswalk), true);
  assert.equal(Object.isFrozen(result.crosswalk.siblings), true);
  assert.equal(Object.isFrozen(result.crosswalk.siblings[0]), true);

  assert.deepEqual(accessibilityProblems(result.view), []);
  const html = renderNodes(result.view.body);
  assert.match(html, /Download/);
  assert.match(html, /Load/);
  assert.match(html, /Approval/);
  assert.ok(html.includes(downloadReq.id));
  assert.ok(html.includes(loadReq.id));
  assert.match(html, /waiting/i);
  assert.deepEqual(collectActionValues(html), [OPEN_PENDING_REQUEST_ACTION]);
  assert.doesNotMatch(
    html,
    /<button[^>]*>[^<]*(approve|refuse|deny|answer|submit answer)[^<]*<\/button>/i,
  );
  assert.doesNotMatch(html, /<button[^>]*>[^<]*\bload now\b[^<]*<\/button>/i);

  // Reading the crosswalk never answers or removes either request.
  const waiting = listPendingRequests(queue);
  assert.equal(waiting.length, 2);
  assert.ok(waiting.every((entry) => entry.status === "waiting"));
});

test("separate score question is distinguished by kind alongside download and load approvals", () => {
  const { queue, created } = makeQueue([
    {
      kind: "approval",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "download",
      reason: "Download needs approval",
    },
    {
      kind: "approval",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "load",
      reason: "Load needs approval",
    },
    {
      kind: "score",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "load",
      reason: "Score is below threshold",
    },
  ]);

  const [downloadApproval, loadApproval, loadScore] = created;
  const crosswalk = buildPendingRequestKindCrosswalk(downloadApproval, queue);

  assert.equal(crosswalk.totalForItemVersion, 3);
  assert.equal(crosswalk.siblings.length, 2);
  assert.deepEqual(crosswalk.distinctOperations, ["download", "load"]);
  assert.deepEqual(crosswalk.distinctKinds, ["approval", "score"]);
  assert.deepEqual(
    crosswalk.siblings.map((entry) => ({
      id: entry.id,
      operation: entry.operation,
      kind: entry.kind,
      operationLabel: entry.operationLabel,
      kindLabel: entry.kindLabel,
      status: entry.status,
    })),
    [
      {
        id: loadApproval.id,
        operation: "load",
        kind: "approval",
        operationLabel: "Load",
        kindLabel: "Approval",
        status: "waiting",
      },
      {
        id: loadScore.id,
        operation: "load",
        kind: "score",
        operationLabel: "Load",
        kindLabel: "Score question",
        status: "waiting",
      },
    ],
  );

  const sectionHtml = renderNodes([
    renderPendingRequestKindCrosswalkSection(crosswalk),
  ]);
  assert.match(sectionHtml, /Load — Approval/);
  assert.match(sectionHtml, /Load — Score question/);
  assert.ok(sectionHtml.includes(loadApproval.id));
  assert.ok(sectionHtml.includes(loadScore.id));
  assert.match(sectionHtml, /2 other questions/i);
  assert.match(sectionHtml, /each one remains separate/i);
  assert.deepEqual(collectActionValues(sectionHtml), [
    OPEN_PENDING_REQUEST_ACTION,
    OPEN_PENDING_REQUEST_ACTION,
  ]);
});

test("another version or different item ID with the same label is excluded from the crosswalk", () => {
  const { queue, created } = makeQueue([
    {
      kind: "approval",
      itemId: "skill:writer",
      itemName: "Writer Skill",
      version: "1.2.0",
      operation: "download",
      reason: "Download 1.2.0",
    },
    {
      kind: "score",
      itemId: "skill:writer",
      itemName: "Writer Skill",
      version: "1.2.0",
      operation: "load",
      reason: "Score check for 1.2.0",
    },
    {
      kind: "approval",
      itemId: "skill:writer",
      itemName: "Writer Skill",
      version: "2.0.0",
      operation: "load",
      reason: "Different version with identical label",
    },
    {
      kind: "flagged",
      itemId: "skill:writer-copy",
      itemName: "Writer Skill",
      version: "1.2.0",
      operation: "load",
      reason: "Different item ID with identical label and version",
    },
  ]);

  const [v1Download, v1Score, v2Load, otherItem] = created;
  const crosswalk = buildPendingRequestKindCrosswalk(v1Download, queue);

  assert.equal(crosswalk.totalForItemVersion, 2);
  assert.deepEqual(
    crosswalk.siblings.map((entry) => entry.id),
    [v1Score.id],
  );

  const view = pendingRequestDetailWithCrosswalkView(v1Download, queue);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.ok(html.includes(v1Score.id));
  assert.ok(!html.includes(v2Load.id));
  assert.ok(!html.includes(otherItem.id));
  assert.doesNotMatch(html, /Different version with identical label/);
  assert.doesNotMatch(
    html,
    /Different item ID with identical label and version/,
  );
});

test("refreshing after one sibling is answered elsewhere drops the answered sibling and keeps remaining ones waiting", () => {
  const { queue, created } = makeQueue([
    {
      kind: "approval",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "download",
      reason: "Download needs approval",
    },
    {
      kind: "approval",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "load",
      reason: "Load needs approval",
    },
    {
      kind: "score",
      itemId: "skill:audit",
      itemName: "Audit Helper",
      version: "1.4.0",
      operation: "load",
      reason: "Score question needs review",
    },
  ]);

  const [downloadApproval, loadApproval, loadScore] = created;

  const before = readPendingRequestCrosswalkSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadApproval.id],
    },
    queue,
  );
  assert.equal(before.status, "open");
  assert.equal(before.crosswalk.siblings.length, 2);

  // Answer the load approval elsewhere.
  const answered = queue.answer(loadApproval.id, "yes", "person");
  assert.equal(answered.status, "answered");

  // Re-reading the crosswalk for the still-waiting download request reflects only the remaining waiting sibling.
  const after = readPendingRequestCrosswalkSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadApproval.id],
    },
    queue,
  );
  assert.equal(after.status, "open");
  assert.equal(after.crosswalk.totalForItemVersion, 2);
  assert.deepEqual(
    after.crosswalk.siblings.map((entry) => entry.id),
    [loadScore.id],
  );
  const afterHtml = renderNodes(after.view.body);
  assert.ok(!afterHtml.includes(loadApproval.id));
  assert.ok(afterHtml.includes(loadScore.id));
  assert.match(afterHtml, /1 other question/i);

  // Trying to open the answered sibling refreshes instead of opening it.
  const stale = readPendingRequestCrosswalkSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [loadApproval.id],
    },
    queue,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(stale.view), []);

  // Unanswered entries remain waiting.
  const remaining = listPendingRequests(queue);
  assert.deepEqual(
    remaining.map((entry) => entry.id),
    [downloadApproval.id, loadScore.id],
  );
  assert.ok(remaining.every((entry) => entry.status === "waiting"));
});

test("one selection uses one queue snapshot and the next selection sees new answers", () => {
  const input = {
    kind: "approval",
    itemId: "skill:audit",
    itemName: "Audit Helper",
    version: "1.4.0",
    operation: "download",
    reason: "Download needs approval",
  };
  const {
    queue,
    created: [current, sibling],
  } = makeQueue([
    input,
    { ...input, operation: "load", reason: "Load needs approval" },
  ]);
  const before = queue.list();
  queue.answer(sibling.id, "no", "person");
  const after = queue.list();
  let reads = 0;
  const reader = { list: () => (++reads === 1 ? before : after) };
  const values = {
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [current.id],
  };

  const first = readPendingRequestCrosswalkSelection(values, reader);
  assert.equal(first.status, "open");
  assert.deepEqual(
    first.crosswalk.siblings.map((entry) => entry.id),
    [sibling.id],
  );
  assert.ok(renderNodes([first.section]).includes(sibling.id));
  assert.ok(renderNodes(first.view.body).includes(sibling.id));
  assert.match(first.view.announcement, /1 other question/);
  assert.equal(reads, 1);

  const refreshed = readPendingRequestCrosswalkSelection(values, reader);
  assert.equal(refreshed.status, "open");
  assert.equal(refreshed.crosswalk.siblings.length, 0);
  assert.ok(!renderNodes(refreshed.view.body).includes(sibling.id));
  assert.match(refreshed.view.announcement, /no other waiting questions/i);
  assert.equal(reads, 2);
});

test("unanswered entries remain waiting across snapshot reopen", () => {
  const { queue: firstQueue, created } = makeQueue([
    {
      kind: "approval",
      itemId: "skill:deploy",
      itemName: "Deploy Assistant",
      version: "3.1.0",
      operation: "download",
      reason: "Download needs approval",
    },
    {
      kind: "score",
      itemId: "skill:deploy",
      itemName: "Deploy Assistant",
      version: "3.1.0",
      operation: "load",
      reason: "Score question needs review",
    },
  ]);

  const [downloadReq, scoreReq] = created;
  const firstOpen = readPendingRequestCrosswalkSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id],
    },
    firstQueue,
  );
  assert.equal(firstOpen.status, "open");
  assert.equal(firstOpen.crosswalk.siblings.length, 1);

  const saved = firstQueue.snapshot();
  const reopenedQueue = createWaitingRequests({
    now: () => new Date("2026-12-31T12:00:00.000Z"),
    newId: () => "req-after-reopen",
    saved,
  });

  const secondOpen = readPendingRequestCrosswalkSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [downloadReq.id],
    },
    reopenedQueue,
  );
  assert.equal(secondOpen.status, "open");
  assert.equal(secondOpen.crosswalk.current.id, downloadReq.id);
  assert.equal(secondOpen.crosswalk.current.status, "waiting");
  assert.deepEqual(
    secondOpen.crosswalk.siblings.map((entry) => ({
      id: entry.id,
      status: entry.status,
      operation: entry.operation,
      kind: entry.kind,
    })),
    [
      {
        id: scoreReq.id,
        status: "waiting",
        operation: "load",
        kind: "score",
      },
    ],
  );
  assert.equal(listPendingRequests(reopenedQueue).length, 2);
});

test("invalid selection refreshes cleanly and non-waiting entries are never listed as siblings", () => {
  const waitingDownload = {
    kind: "approval",
    itemId: "skill:check",
    itemName: "Link Checker",
    version: "1.0.0",
    operation: "download",
    reason: "Waiting download",
    id: "req-wait-1",
    askedAt: "2026-12-31T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  };
  const refusedLoad = {
    kind: "approval",
    itemId: "skill:check",
    itemName: "Link Checker",
    version: "1.0.0",
    operation: "load",
    reason: "Already refused",
    id: "req-refused-2",
    askedAt: "2026-12-31T10:01:00.000Z",
    status: "refused",
    answeredAt: "2026-12-31T10:02:00.000Z",
  };
  const approvedScore = {
    kind: "score",
    itemId: "skill:check",
    itemName: "Link Checker",
    version: "1.0.0",
    operation: "load",
    reason: "Already approved",
    id: "req-approved-3",
    askedAt: "2026-12-31T10:03:00.000Z",
    status: "approved",
    answeredAt: "2026-12-31T10:04:00.000Z",
  };

  const fixture = makeSnapshotReader([
    waitingDownload,
    refusedLoad,
    approvedScore,
  ]);

  const invalid = readPendingRequestCrosswalkSelection(
    { action: ["approve-now"], requestId: [waitingDownload.id] },
    fixture.reader,
  );
  assert.equal(invalid.status, "refreshed");
  assert.equal(invalid.reason, "invalid-selection");

  const loneCrosswalk = buildPendingRequestKindCrosswalk(
    waitingDownload,
    fixture.reader,
  );
  assert.equal(loneCrosswalk.totalForItemVersion, 1);
  assert.equal(loneCrosswalk.siblings.length, 0);
  assert.match(loneCrosswalk.explanation, /no other waiting questions/i);

  const sectionHtml = renderNodes([
    renderPendingRequestKindCrosswalkSection(loneCrosswalk),
  ]);
  assert.ok(!sectionHtml.includes(refusedLoad.id));
  assert.ok(!sectionHtml.includes(approvedScore.id));
  assert.match(sectionHtml, /No other questions are waiting/i);
});

test("CRLF and LF separate words in review text without changing request data", () => {
  const input = {
    kind: "approval",
    itemId: "skill:audit",
    itemName: "Audit\r\nHelper",
    version: "1.4.0",
    operation: "download",
    reason: "Review\r\nbefore downloading",
  };
  const {
    queue,
    created: [current],
  } = makeQueue([
    input,
    { ...input, operation: "load", reason: "Review\nbefore loading" },
  ]);
  const result = readPendingRequestCrosswalkSelection(
    { requestId: [current.id] },
    queue,
  );
  assert.equal(result.status, "open");
  const html = renderNodes(result.view.body);
  assert.match(html, /Review before downloading/);
  assert.match(html, /Review before loading/);
  assert.match(result.view.announcement, /Audit Helper/);
  assert.doesNotMatch(html, /[\r\n]/);
  assert.equal(result.crosswalk.current.reason, input.reason);
  assert.equal(result.crosswalk.siblings[0].reason, "Review\nbefore loading");
});

test("crosswalk sanitizes control and bidi characters in rendered output", () => {
  const dirtyDownload = {
    kind: "approval",
    itemId: "skill:safe\u202e",
    itemName: "Safe\u200e Item",
    version: "1.0.0",
    operation: "download",
    reason: "Reason\u0007 text",
    id: "req-dirty-1",
    askedAt: "2026-12-31T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  };
  const dirtyLoad = {
    kind: "flagged",
    itemId: "skill:safe\u202e",
    itemName: "Safe\u200e Item",
    version: "1.0.0",
    operation: "load",
    reason: "Flagged\u202e reason",
    id: "req-dirty-2",
    askedAt: "2026-12-31T10:01:00.000Z",
    status: "waiting",
    answeredAt: null,
  };

  const fixture = makeSnapshotReader([dirtyDownload, dirtyLoad]);
  const view = pendingRequestDetailWithCrosswalkView(
    dirtyDownload,
    fixture.reader,
  );
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /[\u0007\u200e\u202e]/);
  assert.match(html, /Flagged item/);
});
