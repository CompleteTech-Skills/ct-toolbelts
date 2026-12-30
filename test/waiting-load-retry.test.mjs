import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };
const belt = { id: "belt:daily", name: "Daily Belt", version: "1.2.3" };
const requested = [
  { id: "large-a", name: "Large A", kind: "tool", tokens: 29_800 },
  { id: "large-b", name: "Large B", kind: "tool", tokens: 100 },
  { id: "small", name: "Small", kind: "skill", tokens: 100 },
];

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `request-${++id}`,
  });
}

test("waits for the exact belt version and lets a smaller retry go ahead", () => {
  const waitingRequests = makeQueue();
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });

  assert.equal(full.plan.status, "waiting");
  assert.equal(full.plan.score.level, "strong-warning");
  assert.equal(full.waitingRequest.kind, "score");
  assert.equal(full.waitingRequest.itemId, belt.id);
  assert.equal(full.waitingRequest.version, belt.version);
  assert.equal(full.waitingRequest.status, "waiting");
  assert.equal(full.waitingRequest.answeredAt, null);
  assert.deepEqual(
    full.plan.bySize.map((item) => item.id),
    ["large-a", "large-b", "small"],
  );
  assert.match(full.plan.agentMessage, /still waits/);

  const stillLarge = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["large-a"],
  });
  assert.equal(stillLarge.plan.status, "waiting");
  assert.equal(stillLarge.plan.score.display, "75");
  assert.equal(stillLarge.plan.score.level, "strong-warning");
  assert.equal(waitingRequests.list()[0].status, "waiting");

  const smaller = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(smaller.plan.status, "go-ahead");
  assert.equal(smaller.plan.items[0].id, "small");
  assert.deepEqual(
    smaller.plan.leftOut.map((item) => item.id),
    ["large-a", "large-b"],
  );
  assert.match(smaller.whatWasLeftOut, /Large A/);
  assert.match(smaller.whatWasLeftOut, /Large B/);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
});

test("refuses duplicate choices and a changed belt version without answering", () => {
  const waitingRequests = makeQueue();
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  const duplicate = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["small", "small"],
  });
  assert.equal(duplicate.plan.status, "refused");

  const changedVersion = planWaitingLoadRetry({
    requested,
    context,
    belt: { ...belt, version: "1.2.4" },
    waitingRequests,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(changedVersion.plan.status, "refused");
  assert.equal(waitingRequests.list().length, 1);
  assert.equal(waitingRequests.list()[0].version, belt.version);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
});
