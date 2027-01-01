import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
} from "../packages/picker/src/pending-request-review.ts";
import {
  buildPendingRequestKindCrosswalk,
  newPendingRequestId,
  pendingRequestDetailWithCrosswalkView,
  readPendingRequestCrosswalkSelection,
  renderPendingRequestKindCrosswalkSection,
} from "../packages/picker/src/pending-request-kind-crosswalk.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function makeQueue(
  initialInputs = [],
  {
    saved,
    start = "2026-12-31T10:00:00.000Z",
    newId = newPendingRequestId,
  } = {},
) {
  let tick = 0;
  const startMs = Date.parse(start);
  const queue = createWaitingRequests({
    now: () => new Date(startMs + tick++ * 60_000),
    newId,
    saved,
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

function listForms(queue) {
  const { view } = readPendingRequestCrosswalkSelection({}, queue);
  return submittedForms(...view.body);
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
  const [openDownload] = listForms(queue);
  const result = readPendingRequestCrosswalkSelection(openDownload, queue);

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

  const [openDownload, openLoad] = listForms(queue);
  const before = readPendingRequestCrosswalkSelection(openDownload, queue);
  assert.equal(before.status, "open");
  assert.equal(before.crosswalk.siblings.length, 2);

  // Answer the load approval elsewhere.
  const answered = queue.answer(loadApproval.id, "yes", "person");
  assert.equal(answered.status, "answered");

  // Re-reading the crosswalk for the still-waiting download request reflects only the remaining waiting sibling.
  const after = readPendingRequestCrosswalkSelection(openDownload, queue);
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
  const stale = readPendingRequestCrosswalkSelection(openLoad, queue);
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

function makeApprovalPair() {
  const input = {
    kind: "approval",
    itemId: "skill:audit",
    itemName: "Audit Helper",
    version: "1.4.0",
    operation: "download",
    reason: "Download needs approval",
  };
  return makeQueue([
    input,
    { ...input, operation: "load", reason: "Load needs approval" },
  ]);
}

test("a frozen download request cannot be counted after refusal or snapshot reopen", () => {
  const {
    queue,
    created: [download, load],
  } = makeApprovalPair();
  queue.answer(download.id, "no", "person");
  assert.equal(download.status, "waiting");
  assert.equal(buildPendingRequestKindCrosswalk(download, queue), null);

  const reopened = makeSnapshotReader(queue.snapshot().requests);
  assert.equal(
    buildPendingRequestKindCrosswalk(download, reopened.reader),
    null,
  );
  const remaining = buildPendingRequestKindCrosswalk(load, queue);
  assert.equal(remaining.totalForItemVersion, 1);
  assert.deepEqual(remaining.distinctOperations, ["load"]);
});

test("direct details refresh the list from the same snapshot when the request is refused or missing", () => {
  const {
    queue,
    created: [download, load],
  } = makeApprovalPair();
  const before = queue.list();
  queue.answer(download.id, "no", "person");
  for (const snapshot of [queue.list(), queue.snapshot().requests]) {
    let reads = 0;
    const reader = { list: () => (++reads === 1 ? snapshot : before) };
    const view = pendingRequestDetailWithCrosswalkView(download, reader);
    assert.equal(reads, 1);
    assert.equal(view.title, "Pending requests");
    assert.match(view.announcement, /no longer waiting/i);
    assert.match(view.announcement, /1 unanswered request waiting/i);
    const html = renderNodes(view.body);
    assert.ok(!html.includes(download.id));
    assert.ok(html.includes(load.id));
    assert.deepEqual(accessibilityProblems(view), []);
  }
});

test("answered rows refresh an empty queue with a no-longer-waiting announcement", () => {
  for (const answer of ["no", "yes"]) {
    const {
      queue,
      created: [request],
    } = makeScorePair();
    queue.answer(request.id, answer, "person");
    const [answered] = queue.list();
    // The saved row is answered, while the current waiting snapshot is empty.
    let reads = 0;
    const reader = { list: () => (++reads === 1 ? [] : [answered]) };
    const view = pendingRequestDetailWithCrosswalkView(answered, reader);
    assert.equal(reads, 1);
    assert.equal(view.title, "Pending requests");
    assert.match(view.announcement, /no longer waiting/i);
    assert.doesNotMatch(view.announcement, /choose one unanswered request/i);
    assert.match(
      renderNodes(view.body),
      /There are no unanswered requests waiting for your review\./,
    );
    assert.deepEqual(accessibilityProblems(view), []);
  }
});

test("matching saved requests pick up the current reason and siblings together", () => {
  const {
    queue,
    created: [download, load],
  } = makeApprovalPair();
  const outdated = { ...download, reason: "Old reason" };
  let reads = 0;
  const reader = { list: () => (++reads === 1 ? queue.list() : []) };
  const crosswalk = buildPendingRequestKindCrosswalk(outdated, reader);
  assert.equal(reads, 1);
  assert.deepEqual(crosswalk.current, download);
  assert.ok(Object.isFrozen(crosswalk.current));
  assert.equal(crosswalk.totalForItemVersion, 2);
  assert.deepEqual(
    crosswalk.siblings.map((entry) => entry.id),
    [load.id],
  );

  reads = 0;
  const view = pendingRequestDetailWithCrosswalkView(
    outdated,
    reader,
    "Welcome back",
  );
  assert.equal(reads, 1);
  assert.match(view.announcement, /^Welcome back /);
  const html = renderNodes(view.body);
  assert.ok(html.includes(download.reason));
  assert.ok(html.includes(load.id));
  assert.ok(!html.includes(outdated.reason));
});

test("one selection uses one queue snapshot and the next selection sees new answers", () => {
  const {
    queue,
    created: [, sibling],
  } = makeApprovalPair();
  const [values] = listForms(queue);
  const before = queue.list();
  queue.answer(sibling.id, "no", "person");
  const after = queue.list();
  let reads = 0;
  const reader = { list: () => (++reads === 1 ? before : after) };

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
  const [openDownload] = listForms(firstQueue);
  const firstOpen = readPendingRequestCrosswalkSelection(
    openDownload,
    firstQueue,
  );
  assert.equal(firstOpen.status, "open");
  assert.equal(firstOpen.crosswalk.siblings.length, 1);

  const saved = firstQueue.snapshot();
  const reopenedQueue = createWaitingRequests({
    now: () => new Date("2026-12-31T12:00:00.000Z"),
    newId: newPendingRequestId,
    saved,
  });

  const secondOpen = readPendingRequestCrosswalkSelection(
    openDownload,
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

test("line breaks, tabs and information separators keep review values separate without changing request data", () => {
  const versions = "1\t2\u001c3\u001d4\u001e5\u001f6";
  const input = {
    kind: "approval",
    itemId: "skill:audit",
    itemName: "Audit\r\nHelper",
    version: "1.4.0",
    operation: "download",
    reason: "Review\r\nbefore downloading. Affected versions: " + versions,
  };
  const {
    queue,
    created: [current],
  } = makeQueue([
    input,
    {
      ...input,
      operation: "load",
      reason: "Review\nbefore loading. Affected versions: " + versions,
    },
  ]);
  const result = readPendingRequestCrosswalkSelection(
    { requestId: [current.id] },
    queue,
  );
  assert.equal(result.status, "open");
  const html = renderNodes(result.view.body);
  assert.match(
    html,
    /Review before downloading\. Affected versions: 1 2 3 4 5 6/,
  );
  assert.match(
    renderNodes([result.section]),
    /Review before loading\. Affected versions: 1 2 3 4 5 6/,
  );
  assert.match(result.view.announcement, /Audit Helper/);
  assert.doesNotMatch(html, /[\r\n\t\u001c-\u001f]/);
  assert.equal(result.crosswalk.current.reason, input.reason);
  assert.equal(
    result.crosswalk.siblings[0].reason,
    "Review\nbefore loading. Affected versions: " + versions,
  );
  const refreshed = readPendingRequestCrosswalkSelection({}, queue);
  const list = renderNodes(refreshed.view.body);
  assert.match(
    list,
    /Review before downloading\. Affected versions: 1 2 3 4 5 6/,
  );
  assert.match(list, /Review before loading\. Affected versions: 1 2 3 4 5 6/);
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

function submittedForms(...nodes) {
  return formsFromHtml(renderNodes(nodes));
}

// Model HTML input preprocessing and the entities emitted by renderNodes,
// then use the picker's FormData and URLSearchParams submission path.
function formsFromHtml(markup) {
  const html = markup.replace(/\r\n?/g, "\n").replace(/\0/g, "\uFFFD");
  const forms = [];
  for (const [form] of html.matchAll(/<form\b[^>]*>.*?<\/form>/gs)) {
    const data = new FormData();
    for (const [, name, value] of form.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      data.append(
        name,
        value
          .replaceAll("&quot;", '"')
          .replaceAll("&#39;", "'")
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&amp;", "&"),
      );
    }
    const body = new URLSearchParams(data).toString();
    const bytes = Buffer.byteLength(body);
    assert.ok(bytes <= 64 * 1024, `Picker form used ${bytes} bytes`);
    const values = Object.create(null);
    for (const [key, value] of new URLSearchParams(body)) {
      (values[key] ??= []).push(value);
    }
    forms.push(values);
  }
  return forms;
}

function inspectForms(section) {
  const forms = submittedForms(section);
  for (const values of forms) {
    assert.deepEqual(values.action, [OPEN_PENDING_REQUEST_ACTION]);
  }
  return forms;
}

test("open buttons with a missing or repeated request key refresh instead of relying on the ID", () => {
  const { queue } = makeApprovalPair();
  const [form] = listForms(queue);
  const { requestKey, ...idOnly } = form;
  for (const values of [
    idOnly,
    { ...form, requestKey: [requestKey?.[0], requestKey?.[0]] },
  ]) {
    const result = readPendingRequestCrosswalkSelection(values, queue);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
  }
});

// Older queues can use local counters that restart on every reopen.
function counterIds() {
  let seq = 0;
  return () => `req-${++seq}`;
}

const scoreInput = {
  kind: "score",
  itemId: "skill:audit",
  itemName: "Audit Helper",
  version: "1.4.0",
  operation: "load",
  reason: "Review score 80",
};

function makeScorePair(newId) {
  return makeQueue(
    [
      scoreInput,
      {
        ...scoreInput,
        kind: "approval",
        operation: "download",
        reason: "Review download",
      },
    ],
    { newId },
  );
}

function checkReusedScoreId(reissue, start) {
  const {
    queue,
    created: [score, download],
  } = makeScorePair(counterIds());
  const detail = pendingRequestDetailWithCrosswalkView(download, queue);
  const list = readPendingRequestCrosswalkSelection({}, queue).view;
  const oldForms = [detail, list].flatMap((view) => [
    formsFromHtml(renderPage(view))[0],
    formsFromHtml(renderUpdate(view).main)[0],
  ]);
  for (const form of oldForms) {
    const opened = readPendingRequestCrosswalkSelection(form, queue);
    assert.equal(opened.status, "open");
    assert.deepEqual(opened.crosswalk.current, score);
  }

  queue.answer(score.id, "no", "person");
  const { queue: restored } = makeQueue([], {
    saved: queue.snapshot(),
    start,
    newId: counterIds(),
  });
  assert.deepEqual(restored.list(), [download]);
  const replacement = restored.add({ ...scoreInput, ...reissue });
  assert.equal(replacement.id, score.id);
  assert.equal(replacement.askedAt, start ?? score.askedAt);
  const before = restored.snapshot();

  for (const form of oldForms) {
    let reads = 0;
    const stale = readPendingRequestCrosswalkSelection(form, {
      list: () => (++reads === 1 ? restored.list() : []),
    });
    assert.equal(reads, 1);
    assert.equal(stale.status, "refreshed");
    assert.equal(stale.reason, "stale-or-missing");
    assert.match(stale.view.announcement, /2 unanswered requests waiting/i);
    assert.deepEqual(accessibilityProblems(stale.view), []);
    const fresh = submittedForms(...stale.view.body).find(
      (values) => values.requestId?.[0] === replacement.id,
    );
    const reopened = readPendingRequestCrosswalkSelection(fresh, restored);
    assert.equal(reopened.status, "open");
    assert.deepEqual(reopened.crosswalk.current, replacement);
  }
  assert.equal(buildPendingRequestKindCrosswalk(score, restored), null);
  assert.equal(
    pendingRequestDetailWithCrosswalkView(score, restored).title,
    "Pending requests",
  );
  assert.deepEqual(restored.snapshot(), before);
}

test("old Inspect and list buttons cannot open an approval that reuses a refused score ID after restore", () => {
  checkReusedScoreId({ kind: "approval", reason: "Review load" });
});

test("saved requests and both buttons reject a later load score with the same ID after restore", () => {
  checkReusedScoreId({ reason: "Review score 95" }, "2026-12-31T11:00:00.000Z");
});

test("saved requests and both buttons reject a reissued load score even when the ID and clock repeat", () => {
  checkReusedScoreId({ reason: "Review score 95" });
});

test("an answered row from list() cannot reopen an identical legacy reissue", () => {
  for (const answer of ["no", "yes"]) {
    const {
      queue,
      created: [score],
    } = makeScorePair(counterIds());
    queue.answer(score.id, answer, "person");
    const [answered] = queue.list();
    assert.equal(answered.status, answer === "no" ? "refused" : "approved");
    assert.ok(answered.answeredAt);

    const {
      queue: reissued,
      created: [replacement],
    } = makeQueue([scoreInput], {
      saved: queue.snapshot(),
      newId: counterIds(),
    });
    assert.deepEqual(replacement, score);
    const { queue: reopened } = makeQueue([], { saved: reissued.snapshot() });

    for (const reader of [reissued, reopened]) {
      for (const saved of [
        answered,
        { ...answered, status: "waiting" },
        { ...answered, answeredAt: null },
      ]) {
        assert.equal(buildPendingRequestKindCrosswalk(saved, reader), null);
        const view = pendingRequestDetailWithCrosswalkView(saved, reader);
        assert.equal(view.title, "Pending requests");
        assert.match(view.announcement, /2 unanswered requests waiting/i);
        const [fresh] = submittedForms(...view.body);
        const result = readPendingRequestCrosswalkSelection(fresh, reader);
        assert.equal(result.status, "open");
        assert.deepEqual(result.crosswalk.current, replacement);
      }
    }
  }
});

test("a waiting label cannot override an answer timestamp in the current snapshot", () => {
  const {
    created: [score, download],
  } = makeScorePair(newPendingRequestId);
  const { reader } = makeSnapshotReader([
    { ...score, answeredAt: score.askedAt },
    download,
  ]);
  assert.equal(buildPendingRequestKindCrosswalk(score, reader), null);
  assert.equal(
    buildPendingRequestKindCrosswalk(download, reader).siblings.length,
    0,
  );
  const view = pendingRequestDetailWithCrosswalkView(score, reader);
  assert.equal(view.title, "Pending requests");
  assert.match(view.announcement, /1 unanswered request waiting/i);
  assert.ok(!renderNodes(view.body).includes(score.id));
});

test("legacy Inspect and list keys fit the picker form limit and distinguish the full original text", () => {
  const {
    created: [download, load],
  } = makeApprovalPair();
  const prefix = "Review ".repeat(10_000);
  const legacy = { ...load, id: "old-load", reason: prefix + "1\u001f2" };
  const { reader, set } = makeSnapshotReader([download, legacy]);
  const [inspect] = submittedForms(
    ...pendingRequestDetailWithCrosswalkView(download, reader).body,
  );
  const [, open] = listForms(reader);
  for (const form of [inspect, open]) {
    assert.equal(
      readPendingRequestCrosswalkSelection(form, reader).status,
      "open",
    );
  }
  for (const change of [
    { reason: prefix + "1 2" },
    { itemName: "Another name" },
  ]) {
    set([download, { ...legacy, ...change }]);
    assert.equal(buildPendingRequestKindCrosswalk(legacy, reader), null);
    for (const form of [inspect, open]) {
      assert.equal(
        readPendingRequestCrosswalkSelection(form, reader).status,
        "refreshed",
      );
    }
  }
});

test("question IDs survive edits and JSON reopen but change on identical reissue with the clock frozen", () => {
  const {
    queue,
    created: [score, download],
  } = makeScorePair(newPendingRequestId);
  const [inspect] = submittedForms(
    ...pendingRequestDetailWithCrosswalkView(download, queue).body,
  );
  const [open] = listForms(queue);
  const saved = JSON.parse(JSON.stringify(queue.snapshot()));
  saved.requests[0].reason = "Updated reason";
  const { queue: edited } = makeQueue([], { saved });
  const [current] = edited.list();
  assert.equal(current.id, score.id);
  assert.equal(current.reason, "Updated reason");
  assert.deepEqual(edited.add(scoreInput), current);
  assert.deepEqual(
    buildPendingRequestKindCrosswalk(score, edited).current,
    current,
  );
  for (const form of [inspect, open]) {
    const result = readPendingRequestCrosswalkSelection(form, edited);
    assert.equal(result.status, "open");
    assert.deepEqual(result.crosswalk.current, current);
  }

  assert.equal(edited.answer(score.id, "no", "person").status, "answered");
  const { queue: restored } = makeQueue([], {
    saved: JSON.parse(JSON.stringify(edited.snapshot())),
  });
  const replacement = restored.add(scoreInput);
  assert.equal(replacement.askedAt, score.askedAt);
  assert.deepEqual({ ...replacement, id: score.id }, score);
  assert.notEqual(replacement.id, score.id);
  assert.equal(buildPendingRequestKindCrosswalk(score, restored), null);
  assert.equal(
    pendingRequestDetailWithCrosswalkView(score, restored).title,
    "Pending requests",
  );
  for (const form of [inspect, open]) {
    // Even substituting the new ID must leave the old key stale.
    for (const values of [form, { ...form, requestId: [replacement.id] }]) {
      const stale = readPendingRequestCrosswalkSelection(values, restored);
      assert.equal(stale.status, "refreshed");
      assert.equal(stale.reason, "stale-or-missing");
    }
  }
  const [fresh] = listForms(restored);
  assert.deepEqual(
    readPendingRequestCrosswalkSelection(fresh, restored).crosswalk.current,
    replacement,
  );
});

test("saved requests and rendered forms require the exact item ID, version, operation, kind and askedAt", () => {
  const { created } = makeApprovalPair();
  const [download, load] = created.map((request) => ({
    ...request,
    itemId: "skill:re\u0301\r\n\0\ud800",
    version: 'v\r\n2"&<',
  }));
  const { reader, set } = makeSnapshotReader([download, load]);
  const detail = pendingRequestDetailWithCrosswalkView(download, reader);
  const list = readPendingRequestCrosswalkSelection({}, reader).view;
  const [inspect] = formsFromHtml(renderPage(detail).normalize("NFC"));
  const [, open] = formsFromHtml(renderUpdate(list).main.normalize("NFC"));
  set([download, { ...load, reason: "Current reason" }]);
  for (const values of [inspect, open]) {
    const result = readPendingRequestCrosswalkSelection(values, reader);
    assert.equal(result.status, "open");
    assert.equal(result.crosswalk.current.reason, "Current reason");
  }

  for (const change of [
    { itemId: load.itemId.normalize("NFC") },
    { version: load.version.replace("\r\n", "\n") },
    { operation: "download" },
    { kind: "flagged" },
    { askedAt: "2026-12-31T10:01:00.001Z" },
  ]) {
    set([{ ...load, ...change }]);
    assert.equal(buildPendingRequestKindCrosswalk(load, reader), null);
    const view = pendingRequestDetailWithCrosswalkView(load, reader);
    assert.equal(view.title, "Pending requests");
    for (const values of [inspect, open]) {
      const result = readPendingRequestCrosswalkSelection(values, reader);
      assert.equal(result.status, "refreshed");
      assert.equal(result.reason, "stale-or-missing");
      assert.deepEqual(result.view, view);
    }
  }
});

function reopenWithSimilarIds(approvalId = "req\r\n2", scoreId = "req\n2") {
  const {
    queue,
    created: [download, load],
  } = makeApprovalPair();
  const score = queue.add({ ...load, kind: "score", reason: "Review score" });
  return createWaitingRequests({
    now: () => new Date("2026-12-31T12:00:00.000Z"),
    newId: newPendingRequestId,
    saved: {
      format: 1,
      requests: [
        download,
        { ...load, id: approvalId },
        { ...score, id: scoreId },
      ],
    },
  });
}

test("Inspect and Open review fit the picker limit and reopen long IDs from one snapshot", () => {
  for (const id of [
    "a".repeat(65_450),
    "é".repeat(10_907),
    "score" + "\r".repeat(16_360),
  ]) {
    const queue = reopenWithSimilarIds("approval", id);
    const before = queue.snapshot();
    const [download, , score] = before.requests;
    const detail = pendingRequestDetailWithCrosswalkView(download, queue);
    const list = readPendingRequestCrosswalkSelection({}, queue).view;
    const [, inspect] = formsFromHtml(renderPage(detail));
    const [, , open] = formsFromHtml(renderUpdate(list).main);
    for (const form of [inspect, open]) {
      assert.deepEqual(form.action, [OPEN_PENDING_REQUEST_ACTION]);
      let reads = 0;
      const result = readPendingRequestCrosswalkSelection(form, {
        list: () => (++reads === 1 ? queue.list() : []),
      });
      assert.equal(reads, 1);
      assert.equal(result.status, "open");
      assert.deepEqual(result.crosswalk.current, score);
      assert.equal(result.crosswalk.totalForItemVersion, 3);
    }
    assert.deepEqual(queue.snapshot(), before);
  }
});

test("a compact selection refreshes for missing, changed or duplicate waiting matches", () => {
  const queue = reopenWithSimilarIds("approval", "a".repeat(65_450));
  const [download, , score] = queue.list();
  const [, , form] = listForms(queue);
  queue.answer(score.id, "no", "person");
  for (const snapshot of [
    queue.list(),
    [download, { ...score, reason: "Changed score" }],
    [download, score, { ...score }],
  ]) {
    let reads = 0;
    const result = readPendingRequestCrosswalkSelection(form, {
      list: () => (++reads === 1 ? snapshot : [score]),
    });
    assert.equal(reads, 1);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "stale-or-missing");
    assert.ok(renderNodes(result.view.body).includes(download.id));
  }
});

test("compact forms reject repeated references and mixed identity fields", () => {
  const queue = reopenWithSimilarIds("approval", "a".repeat(65_450));
  const [ordinary, , compact] = listForms(queue);
  const { requestRef } = compact;
  for (const values of [
    { ...compact, requestRef: [...requestRef, ...requestRef] },
    { ...compact, requestId: ordinary.requestId },
    { ...compact, requestIdJson: [JSON.stringify(ordinary.requestId[0])] },
    { ...compact, requestKey: ordinary.requestKey },
    { ...compact, ...ordinary },
    { ...compact, action: ["approve-now"] },
    { requestRef },
  ]) {
    const result = readPendingRequestCrosswalkSelection(values, queue);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
  }
});

test("Inspect opens the exact CRLF or LF sibling after rendering and snapshot reopen", () => {
  const reopened = reopenWithSimilarIds();
  const before = reopened.snapshot();
  const [download] = before.requests;
  const result = readPendingRequestCrosswalkSelection(
    { requestId: [download.id] },
    reopened,
  );
  assert.equal(result.status, "open");
  const forms = inspectForms(result.section);
  assert.equal(forms.length, 2);
  const labels = [
    ["load approval", "req\\r\\n2"],
    ["load score question", "req\\n2"],
  ];
  const rows = renderNodes([result.section]).match(/<li>.*?<\/li>/gs);
  assert.equal(rows.length, 2);
  for (const [index, expected] of before.requests.slice(1).entries()) {
    const [question, id] = labels[index];
    assert.ok(rows[index].includes(`<dt>Request ID</dt><dd>${id}</dd>`));
    assert.ok(rows[index].includes(`>Inspect ${question} (${id})</button>`));

    const opened = readPendingRequestCrosswalkSelection(forms[index], reopened);
    assert.equal(opened.status, "open");
    assert.deepEqual(opened.crosswalk.current, expected);
    const detail = renderNodes(opened.view.body).split("<section>")[0];
    assert.ok(detail.includes(`<dt>Request ID</dt><dd>${id}</dd>`));
    assert.ok(
      opened.view.announcement.startsWith(`Inspecting ${question} ${id} for `),
    );
  }
  assert.deepEqual(reopened.snapshot(), before);

  reopened.answer("req\r\n2", "no", "person");
  const stale = readPendingRequestCrosswalkSelection(forms[0], reopened);
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-or-missing");
});

test("stale, invalid and cancelled selections keep every remaining review form lossless", () => {
  const queue = reopenWithSimilarIds();
  const [download, approval, score] = queue.snapshot().requests;
  const current = readPendingRequestCrosswalkSelection(
    { requestId: [approval.id] },
    queue,
  );
  const [oldDownloadForm] = inspectForms(current.section);
  queue.answer(download.id, "no", "person");
  const before = queue.snapshot();

  for (const [values, status, reason] of [
    [oldDownloadForm, "refreshed", "stale-or-missing"],
    [{}, "refreshed", "invalid-selection"],
    [{ action: [CANCEL_PENDING_REQUESTS_ACTION] }, "cancelled", undefined],
  ]) {
    const result = readPendingRequestCrosswalkSelection(values, queue);
    assert.equal(result.status, status);
    assert.equal(result.reason, reason);
    assert.deepEqual(accessibilityProblems(result.view), []);
    const forms = submittedForms(...result.view.body);
    assert.deepEqual(forms.pop().action, [CANCEL_PENDING_REQUESTS_ACTION]);
    assert.equal(forms.length, 2);
    for (const [index, expected] of [approval, score].entries()) {
      assert.deepEqual(forms[index].action, [OPEN_PENDING_REQUEST_ACTION]);
      const opened = readPendingRequestCrosswalkSelection(forms[index], queue);
      assert.equal(opened.status, "open");
      assert.equal(opened.crosswalk.current.id, expected.id);
      assert.equal(opened.crosswalk.current.kind, expected.kind);
    }
  }
  assert.deepEqual(queue.snapshot(), before);
});

test("NFC normalization of Inspect and refreshed forms cannot redirect a score question to an approval", () => {
  const queue = reopenWithSimilarIds("req-r\u00e9", "req-re\u0301");
  const before = queue.snapshot();
  const [download, approval, score] = before.requests;
  const detail = pendingRequestDetailWithCrosswalkView(download, queue);
  const list = readPendingRequestCrosswalkSelection({}, queue).view;
  for (const [view, expected] of [
    [detail, [approval, score]],
    [list, before.requests],
  ]) {
    const forms = formsFromHtml(renderNodes(view.body).normalize("NFC"));
    for (const [index, request] of expected.entries()) {
      const opened = readPendingRequestCrosswalkSelection(forms[index], queue);
      assert.equal(opened.status, "open");
      assert.deepEqual(opened.crosswalk.current, request);
    }
  }
  assert.deepEqual(queue.snapshot(), before);
});

test("canonically equivalent identifiers stay distinct in normalized labels and announcements", () => {
  const ids = ["req-r\u00e9", "req-re\u0301"];
  const queue = createWaitingRequests({
    now: () => new Date("2026-12-31T10:00:00.000Z"),
    newId: () => ids.shift(),
  });
  const {
    created: [, load],
  } = makeApprovalPair();
  const composed = queue.add({ ...load, version: "r\u00e9" });
  const decomposed = queue.add({ ...load, version: "re\u0301" });
  const details = [composed, decomposed].map((request) => {
    const result = readPendingRequestCrosswalkSelection(
      { requestId: [request.id] },
      queue,
    );
    assert.equal(result.status, "open");
    assert.deepEqual(result.crosswalk.current, request);
    assert.equal(result.crosswalk.siblings.length, 0);
    return result.view;
  });
  const [first, second] = details.map((view) =>
    renderNodes(view.body).normalize("NFC"),
  );
  assert.notEqual(first, second);
  assert.notEqual(
    details[0].announcement.normalize("NFC"),
    details[1].announcement.normalize("NFC"),
  );
  assert.ok(first.includes("<dd>req-ré</dd>"));
  assert.ok(second.includes("<dd>req-re\\u0301</dd>"));
  assert.ok(second.includes("<dd>re\\u0301</dd>"));
  assert.ok(
    details[1].announcement.includes(
      "req-re\\u0301 for Audit Helper (re\\u0301)",
    ),
  );

  const list = readPendingRequestCrosswalkSelection({}, queue).view;
  const html = renderNodes(list.body).normalize("NFC");
  assert.ok(html.includes("<dd>req-re\\u0301</dd>"));
  assert.ok(html.includes("<dd>re\\u0301</dd>"));
  const forms = submittedForms(...list.body);
  for (const [index, request] of [decomposed, composed].entries()) {
    const opened = readPendingRequestCrosswalkSelection(forms[index], queue);
    assert.equal(opened.status, "open");
    assert.deepEqual(opened.crosswalk.current, request);
  }
});

test("right-to-left letters and digits stay in order in list rows, buttons, details and announcements", () => {
  const ids = ["r1\u05d0", "r\u05d01"];
  const queue = createWaitingRequests({
    now: () => new Date("2026-12-31T10:00:00.000Z"),
    newId: () => ids.shift(),
  });
  const {
    created: [, load],
  } = makeApprovalPair();
  const first = queue.add({ ...load, version: "v1\u05d0" });
  const second = queue.add({ ...load, version: "v\u05d01" });
  const list = readPendingRequestCrosswalkSelection({}, queue).view;
  const rows = renderNodes(list.body).match(/<section>.*?<\/section>/gs);
  assert.equal(rows.length, 2);
  for (const [row, request, version, id] of [
    [rows[0], first, "v1\\u05d0", "r1\\u05d0"],
    [rows[1], second, "v\\u05d01", "r\\u05d01"],
  ]) {
    assert.ok(row.includes(`Load approval: Audit Helper (${version}, ${id})`));
    assert.ok(
      row.includes(
        `Open review for load approval of Audit Helper ${version} (${id})`,
      ),
    );
    const [form] = formsFromHtml(row);
    const opened = readPendingRequestCrosswalkSelection(form, queue);
    assert.equal(opened.status, "open");
    assert.deepEqual(opened.crosswalk.current, request);
    assert.equal(opened.crosswalk.siblings.length, 0);
    for (const html of [row, renderNodes(opened.view.body)]) {
      assert.ok(html.includes(`<dt>Version</dt><dd>${version}</dd>`));
      assert.ok(html.includes(`<dt>Request ID</dt><dd>${id}</dd>`));
    }
    assert.ok(
      opened.view.announcement.includes(`${id} for Audit Helper (${version})`),
    );
  }
});

test("Inspect escapes every non-ASCII code unit in right-to-left identifiers while preserving the original sibling", () => {
  const { created } = makeApprovalPair();
  const [download, load] = created.map((request) => ({
    ...request,
    itemId: "skill:\u06271",
    version: "v1\ufb50",
  }));
  load.id = "ré\u{1e900}1";
  const { reader } = makeSnapshotReader([download, load]);
  const section = renderPendingRequestKindCrosswalkSection(
    buildPendingRequestKindCrosswalk(download, reader),
  );
  const html = renderNodes([section]);
  const id = "r\\u00e9\\ud83a\\udd001";
  assert.ok(html.includes("<dd>Audit Helper (skill:\\u06271)</dd>"));
  assert.ok(html.includes("<dd>v1\\ufb50</dd>"));
  assert.ok(html.includes(`<dd>${id}</dd>`));
  assert.ok(html.includes(`>Inspect load approval (${id})</button>`));
  const [form] = inspectForms(section);
  const opened = readPendingRequestCrosswalkSelection(form, reader);
  assert.equal(opened.status, "open");
  assert.deepEqual(opened.crosswalk.current, load);
});

test("escaped IDs distinguish invisible characters from literal escape sequences", () => {
  const {
    created: [download, load],
  } = makeApprovalPair();
  for (const id of [
    "req\0\t\u0085",
    "req\u061c\u200f\u202e\u2066\ufeff",
    "req\u2028\u2029\u200b",
    "req\r\n\u0301",
    "req\u200b\u0307",
    "req\u{e0001}",
    "req  2 ",
    "req-re\u0301",
    "req-\u{1f600}-re\u0301",
    "req\ud800",
    "req\\n2",
    "req\\u202e",
  ]) {
    const { reader } = makeSnapshotReader([download, { ...load, id }]);
    const section = renderPendingRequestKindCrosswalkSection(
      buildPendingRequestKindCrosswalk(download, reader),
    );
    const html = renderNodes([section]).normalize("NFC");
    assert.doesNotMatch(html, /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u);
    const [, label] = html.match(/<dt>Request ID<\/dt><dd>([^<]+)<\/dd>/u);
    assert.doesNotMatch(label, /\s/u);
    assert.equal(JSON.parse(`"${label}"`), id);
    assert.ok(html.includes(`>Inspect load approval (${label})</button>`));
    const [values] = inspectForms(section);
    const opened = readPendingRequestCrosswalkSelection(values, reader);
    assert.equal(opened.status, "open");
    assert.equal(opened.crosswalk.current.id, id);
    assert.ok(
      opened.view.announcement.startsWith(
        `Inspecting load approval ${label} for `,
      ),
    );
  }
});

test("item IDs and versions retain their exact identity throughout the crosswalk", () => {
  const { created } = makeApprovalPair();
  const requests = created.map((request) => ({
    ...request,
    itemId: "skill:audit\u202e",
    version: "1\n2",
  }));
  const { reader } = makeSnapshotReader(requests);
  const view = pendingRequestDetailWithCrosswalkView(requests[0], reader);
  const html = renderNodes(view.body);
  assert.equal(
    html.match(/<dd>Audit Helper \(skill:audit\\u202e\)<\/dd>/g)?.length,
    2,
  );
  assert.equal(html.match(/<dt>Version<\/dt><dd>1\\n2<\/dd>/g)?.length, 2);
  assert.match(html, /<h2>Pending request: Audit Helper \(1\\n2\)<\/h2>/);
  assert.equal(view.announcement.match(/Audit Helper \(1\\n2\)/g)?.length, 2);
});

test("Inspect preserves a lone sibling ID through HTML and form conversion", () => {
  const {
    created: [download, load],
  } = makeApprovalPair();
  const literalJson = JSON.stringify("req\r\n2");
  for (const id of [
    "req\r\n2",
    "req\r2",
    "req\u0000end",
    "req\ud800end",
    'req\r" & <item> + %',
    literalJson,
  ]) {
    const { reader } = makeSnapshotReader([download, { ...load, id }]);
    const section = renderPendingRequestKindCrosswalkSection(
      buildPendingRequestKindCrosswalk(download, reader),
    );
    const [values] = inspectForms(section);
    const opened = readPendingRequestCrosswalkSelection(values, reader);
    assert.equal(opened.status, "open");
    assert.equal(opened.crosswalk.current.id, id);
    if (id === literalJson) assert.deepEqual(values.requestId, [id]);
  }
});

test("invalid or ambiguous encoded selections refresh without opening a request", () => {
  const {
    queue,
    created: [download, load],
  } = makeApprovalPair();
  const encoded = JSON.stringify(load.id);
  for (const fields of [
    { requestIdJson: [encoded], requestId: [download.id] },
    { requestIdJson: [encoded, encoded] },
    { requestIdJson: ["invalid"] },
    { requestIdJson: ["42"] },
    { requestIdJson: [JSON.stringify([load.id])] },
    { requestIdJson: [encoded], action: ["approve-now"] },
  ]) {
    const result = readPendingRequestCrosswalkSelection(fields, queue);
    assert.equal(result.status, "refreshed");
    assert.equal(result.reason, "invalid-selection");
  }
});
