import test from "node:test";
import assert from "node:assert/strict";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  OPEN_PENDING_REQUEST_ACTION,
  createReopenedPendingNavigation,
} from "../packages/picker/src/reopened-pending-navigation.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
  };
}

function makeIds() {
  let count = 0;
  return () => `request-${++count}`;
}

function makeQueue() {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const common = {
    itemId: "belt:helper",
    itemName: "Helper Belt",
    version: "1.2.0",
    operation: "load",
  };
  const approval = queue.add({
    ...common,
    kind: "approval",
    reason: "Loading this belt version needs approval",
  });
  const duplicateApproval = queue.add({
    ...common,
    kind: "approval",
    reason: "A repeated approval request",
  });
  const sameKindDifferentItem = queue.add({
    ...common,
    itemId: "belt:helper-copy",
    kind: "approval",
    reason: "Loading this matching belt needs approval",
  });
  const score = queue.add({
    ...common,
    kind: "score",
    reason: "The load score needs confirmation",
  });

  assert.equal(duplicateApproval.id, approval.id);
  assert.equal(queue.list().length, 3);
  return { queue, approval, score, sameKindDifferentItem };
}

function makeNavigation(queue) {
  return createReopenedPendingNavigation({ list: async () => queue.list() });
}

async function openById(nav, requestId) {
  const selection = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [requestId],
  });
  assert.equal(selection.status, "open");
  assert.equal(selection.request.id, requestId);
  return selection.request;
}

async function declineAndRestore(queue, requestId) {
  const nav = makeNavigation(queue);
  const selected = await openById(nav, requestId);
  assert.deepEqual(queue.answer(selected.id, "no", "person"), {
    status: "answered",
  });

  const saved = JSON.parse(JSON.stringify(queue.snapshot()));
  return createWaitingRequests({
    now: makeClock("2026-12-30T11:00:00.000Z").now,
    newId: makeIds(),
    saved,
  });
}

test("same-version approval and score waits stay independent through review and restore", async () => {
  const firstOrder = makeQueue();
  const approvalWaiting = await declineAndRestore(
    firstOrder.queue,
    firstOrder.score.id,
  );
  const approvalNav = makeNavigation(approvalWaiting);
  const approvalOpen = await approvalNav.open();
  assert.equal(approvalOpen.status, "ready");
  const approval = await openById(approvalNav, firstOrder.approval.id);
  assert.equal(approval.kind, "approval");
  assert.equal(approval.status, "waiting");
  assert.equal(approval.answeredAt, null);
  assert.equal(
    approvalWaiting.list().some((r) => r.id === firstOrder.score.id),
    false,
  );
  assert.match(
    agentWaitingMessage(approval),
    /Helper Belt \(version .*\) is waiting for the user/,
  );
  assert.match(agentWaitingMessage(approval), /It was not loaded/);

  const reverseOrder = makeQueue();
  const scoreWaiting = await declineAndRestore(
    reverseOrder.queue,
    reverseOrder.approval.id,
  );
  const scoreNav = makeNavigation(scoreWaiting);
  const scoreOpen = await scoreNav.open();
  assert.equal(scoreOpen.status, "ready");
  const score = await openById(scoreNav, reverseOrder.score.id);
  assert.equal(score.kind, "score");
  assert.equal(score.status, "waiting");
  assert.equal(score.answeredAt, null);
  assert.equal(
    scoreWaiting.list().some((r) => r.id === reverseOrder.approval.id),
    false,
  );
  assert.match(
    agentWaitingMessage(score),
    /Helper Belt \(version .*\) is waiting for the user/,
  );
  assert.match(agentWaitingMessage(score), /It was not loaded/);

  const collisionQueue = makeQueue();
  const sameTimeIds = [
    collisionQueue.approval.id,
    collisionQueue.score.id,
    collisionQueue.sameKindDifferentItem.id,
  ];
  assert.equal(new Set(sameTimeIds).size, sameTimeIds.length);
  const collisionView = await makeNavigation(collisionQueue.queue).open();
  assert.equal(collisionView.status, "ready");
  const markup = renderNodes(collisionView.view.body);
  assert.match(markup, /Score question/);
  assert.match(markup, /Approval/);
  assert.match(markup, /Loading this belt version needs approval/);
  assert.match(markup, /The load score needs confirmation/);
  assert.ok(markup.includes(collisionQueue.approval.id));
  assert.ok(markup.includes(collisionQueue.score.id));
  assert.ok(markup.includes(collisionQueue.sameKindDifferentItem.id));
});
