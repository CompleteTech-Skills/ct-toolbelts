import test from "node:test";
import assert from "node:assert/strict";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";
import { createReopenedPendingNavigation } from "../packages/picker/src/reopened-pending-navigation.ts";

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

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function collectElements(nodes, tag, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === tag) out.push(node);
    collectElements(node.children, tag, out);
  }
  return out;
}

function extractEntries(view) {
  return collectElements(view.body, "section").map((section) => {
    const heading = collectElements(section.children, "h3")[0];
    const button = collectElements(section.children, "button")[0];
    const inputs = collectElements(section.children, "input");
    const requestIdInput = inputs.find(
      (input) => input.attrs.name === "requestId",
    );
    const terms = collectElements(section.children, "dt").map(textOf);
    const definitions = collectElements(section.children, "dd").map(textOf);
    const details = Object.fromEntries(
      terms.map((term, index) => [term, definitions[index]]),
    );
    return {
      heading: textOf(heading),
      button: textOf(button),
      requestId: requestIdInput?.attrs.value,
      details,
    };
  });
}

function makeSavedQueue() {
  const clock = makeClock("2026-12-30T10:00:00.000Z");
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });

  // Same belt version with both a score question and a load approval (identical timestamp)
  const scoreReq = queue.add({
    kind: "score",
    itemId: "belt:helper",
    itemName: "Helper Belt",
    version: "1.2.0",
    operation: "load",
    reason: "Load score is lower than normal",
  });
  const loadApprovalReq = queue.add({
    kind: "approval",
    itemId: "belt:helper",
    itemName: "Helper Belt",
    version: "1.2.0",
    operation: "load",
    reason: "Loading this belt version needs approval",
  });
  const flaggedReq = queue.add({
    kind: "flagged",
    itemId: "belt:helper",
    itemName: "Helper Belt",
    version: "1.2.0",
    operation: "download",
    reason: "Item was flagged during review",
  });

  // Two distinct items sharing the same display name, version, kind, and operation
  const sharedAlpha = queue.add({
    kind: "approval",
    itemId: "belt:alpha",
    itemName: "Shared Belt",
    version: "2.0.0",
    operation: "load",
    reason: "Alpha item needs load approval",
  });
  const sharedBeta = queue.add({
    kind: "approval",
    itemId: "belt:beta",
    itemName: "Shared Belt",
    version: "2.0.0",
    operation: "load",
    reason: "Beta item needs load approval",
  });

  const saved = JSON.parse(JSON.stringify(queue.snapshot()));
  return {
    saved,
    scoreReq,
    loadApprovalReq,
    flaggedReq,
    sharedAlpha,
    sharedBeta,
  };
}

test("distinguishes score question, load approval, and flagged item for the same belt version", () => {
  const { saved, scoreReq, loadApprovalReq, flaggedReq } = makeSavedQueue();
  const clock = makeClock("2026-12-30T11:00:00.000Z");
  const restored = createWaitingRequests({
    now: clock.now,
    newId: makeIds("later"),
    saved,
  });

  const view = pendingRequestReviewView(restored);
  assert.deepEqual(accessibilityProblems(view), []);

  const entries = extractEntries(view);
  const byId = new Map(entries.map((entry) => [entry.requestId, entry]));

  const score = byId.get(scoreReq.id);
  const approval = byId.get(loadApprovalReq.id);
  const flagged = byId.get(flaggedReq.id);

  assert.ok(score && approval && flagged);
  assert.equal(score.details["Request type"], "Score question");
  assert.equal(approval.details["Request type"], "Approval");
  assert.equal(flagged.details["Request type"], "Flagged item");

  assert.notEqual(score.heading, approval.heading);
  assert.notEqual(score.button, approval.button);
  assert.match(score.button, /load score question/i);
  assert.match(approval.button, /load approval/i);
  assert.match(flagged.button, /download flagged item/i);

  // Every heading and open button across the entire queue is distinct
  assert.equal(
    new Set(entries.map((entry) => entry.heading)).size,
    entries.length,
  );
  assert.equal(
    new Set(entries.map((entry) => entry.button)).size,
    entries.length,
  );
});

test("disambiguates items sharing a display name using existing item IDs", () => {
  const { saved, sharedAlpha, sharedBeta, scoreReq } = makeSavedQueue();
  const clock = makeClock("2026-12-30T11:00:00.000Z");
  const restored = createWaitingRequests({
    now: clock.now,
    newId: makeIds("later"),
    saved,
  });

  const view = pendingRequestReviewView(restored);
  assert.deepEqual(accessibilityProblems(view), []);

  const entries = extractEntries(view);
  const byId = new Map(entries.map((entry) => [entry.requestId, entry]));

  const alpha = byId.get(sharedAlpha.id);
  const beta = byId.get(sharedBeta.id);
  const helperScore = byId.get(scoreReq.id);

  assert.ok(alpha && beta && helperScore);
  assert.notEqual(alpha.heading, beta.heading);
  assert.notEqual(alpha.button, beta.button);
  assert.match(alpha.heading, /belt:alpha/);
  assert.match(beta.heading, /belt:beta/);
  assert.match(alpha.button, /belt:alpha/);
  assert.match(beta.button, /belt:beta/);

  // Non-colliding item stays concise without redundant itemId in the button label
  assert.doesNotMatch(helperScore.button, /belt:helper/);
});

test("falls back to request ID when cleaned item IDs still collide", () => {
  const sameTime = "2026-12-30T10:00:00.000Z";
  const entries = [
    {
      kind: "approval",
      itemId: "belt:dup",
      itemName: "Dup Belt",
      version: "1.0.0",
      operation: "load",
      reason: "First entry",
      id: "req-a",
      askedAt: sameTime,
      status: "waiting",
      answeredAt: null,
    },
    {
      kind: "approval",
      itemId: "belt:dup\u200e",
      itemName: "Dup Belt",
      version: "1.0.0",
      operation: "load",
      reason: "Second entry",
      id: "req-b",
      askedAt: sameTime,
      status: "waiting",
      answeredAt: null,
    },
  ];
  const reader = { list: () => entries };
  const view = pendingRequestReviewView(reader);
  assert.deepEqual(accessibilityProblems(view), []);

  const rendered = extractEntries(view);
  assert.equal(rendered.length, 2);
  assert.notEqual(rendered[0].heading, rendered[1].heading);
  assert.notEqual(rendered[0].button, rendered[1].button);
  assert.match(rendered[0].button, /req-a/);
  assert.match(rendered[1].button, /req-b/);
});

test("escapes hostile text in disambiguated headings and button labels", () => {
  const sameTime = "2026-12-30T10:00:00.000Z";
  const reader = {
    list: () => [
      {
        kind: "score",
        itemId: "belt:<img src=x onerror=alert(1)>",
        itemName: "<script>bad</script>\u202e",
        version: "1.0.0",
        operation: "load",
        reason: "Check score",
        id: "req-1",
        askedAt: sameTime,
        status: "waiting",
        answeredAt: null,
      },
      {
        kind: "score",
        itemId: "belt:safe",
        itemName: "<script>bad</script>\u202e",
        version: "1.0.0",
        operation: "load",
        reason: "Check score",
        id: "req-2",
        askedAt: sameTime,
        status: "waiting",
        answeredAt: null,
      },
    ],
  };

  const view = pendingRequestReviewView(reader);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>|<img/i);
  assert.doesNotMatch(html, /\u202e/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("read-only navigation handles identical timestamps, changed ordering, cancellation, and disappearing requests without changing state", async () => {
  const {
    saved,
    scoreReq,
    loadApprovalReq,
    flaggedReq,
    sharedAlpha,
    sharedBeta,
  } = makeSavedQueue();
  const initialSnapshot = structuredClone(saved);
  let currentEntries = saved.requests.map((entry) => ({ ...entry }));

  const nav = createReopenedPendingNavigation({
    async list() {
      return currentEntries.map((entry) => ({ ...entry }));
    },
  });

  // 1. Initial open with identical timestamps orders deterministically by ID
  const firstOpen = await nav.open();
  assert.equal(firstOpen.status, "ready");
  assert.deepEqual(accessibilityProblems(firstOpen.view), []);
  const firstIds = extractEntries(firstOpen.view).map(
    (entry) => entry.requestId,
  );
  assert.deepEqual(firstIds, [
    scoreReq.id,
    loadApprovalReq.id,
    flaggedReq.id,
    sharedAlpha.id,
    sharedBeta.id,
  ]);

  // 2. Changed source ordering still renders deterministically in the same order
  currentEntries = [...currentEntries].reverse();
  const reorderedOpen = await nav.open();
  assert.equal(reorderedOpen.status, "ready");
  assert.deepEqual(
    extractEntries(reorderedOpen.view).map((entry) => entry.requestId),
    firstIds,
  );

  // 3. Selecting each ID opens the exact expected question
  const expectedById = new Map([
    [scoreReq.id, { kind: "score", itemId: "belt:helper", operation: "load" }],
    [
      loadApprovalReq.id,
      { kind: "approval", itemId: "belt:helper", operation: "load" },
    ],
    [
      flaggedReq.id,
      { kind: "flagged", itemId: "belt:helper", operation: "download" },
    ],
    [
      sharedAlpha.id,
      { kind: "approval", itemId: "belt:alpha", operation: "load" },
    ],
    [
      sharedBeta.id,
      { kind: "approval", itemId: "belt:beta", operation: "load" },
    ],
  ]);

  for (const [requestId, expected] of expectedById) {
    const selection = await nav.select({
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [requestId],
    });
    assert.equal(selection.status, "open");
    assert.equal(selection.request.id, requestId);
    assert.equal(selection.request.kind, expected.kind);
    assert.equal(selection.request.itemId, expected.itemId);
    assert.equal(selection.request.operation, expected.operation);
    assert.equal(selection.request.status, "waiting");
    assert.equal(selection.request.answeredAt, null);
  }

  // 4. Cancelled review leaves every request waiting and unmodified
  const cancelled = await nav.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelled.view), []);
  assert.equal(extractEntries(cancelled.view).length, 5);
  assert.deepEqual(
    [...currentEntries].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    ),
    initialSnapshot.requests,
  );

  // 5. Request disappears before selection -> refreshes list and keeps others intact
  currentEntries = currentEntries.filter((entry) => entry.id !== scoreReq.id);
  const disappeared = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [scoreReq.id],
  });
  assert.equal(disappeared.status, "refreshed");
  assert.equal(disappeared.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(disappeared.view), []);
  const remainingIds = extractEntries(disappeared.view).map(
    (entry) => entry.requestId,
  );
  assert.deepEqual(remainingIds, [
    loadApprovalReq.id,
    flaggedReq.id,
    sharedAlpha.id,
    sharedBeta.id,
  ]);

  // Selecting the load approval for the same belt version still opens the approval
  const stillOpen = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [loadApprovalReq.id],
  });
  assert.equal(stillOpen.status, "open");
  assert.equal(stillOpen.request.id, loadApprovalReq.id);
  assert.equal(stillOpen.request.kind, "approval");

  // Direct read-only helper also keeps the queue unchanged
  const clock = makeClock("2026-12-30T12:00:00.000Z");
  const restored = createWaitingRequests({
    now: clock.now,
    newId: makeIds("verify"),
    saved: initialSnapshot,
  });
  const beforeList = restored.list();
  pendingRequestReviewView(restored);
  assert.equal(
    readPendingRequestSelection(
      { action: [OPEN_PENDING_REQUEST_ACTION], requestId: [sharedBeta.id] },
      restored,
    ).status,
    "open",
  );
  assert.deepEqual(listPendingRequests(restored), beforeList);
  assert.deepEqual(restored.snapshot(), initialSnapshot);
});
