import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";

const belt = { id: "belt:daily", name: "Daily Belt", version: "1.2.3" };
const requested = [
  { id: "large", name: "Large Tool", kind: "tool", tokens: 40_000 },
  { id: "boundary", name: "Boundary Skill", kind: "skill", tokens: 9_580 },
  { id: "small", name: "Small Tool", kind: "tool", tokens: 1_000 },
];
const resident = {
  kind: "skill",
  tokens: 20_000,
  loaded: true,
  resident: true,
};

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `request-${++id}`,
  });
}

function assertStillWaiting(waitingRequests, originalRequest) {
  assert.deepEqual(waitingRequests.list(), [originalRequest]);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
}

test("retries the same pending request against smaller measured free space", () => {
  const waitingRequests = makeQueue();
  const initialContext = {
    totalContext: 200_000,
    alreadyLoaded: [resident],
  };
  const original = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
  });

  assert.equal(original.plan.status, "waiting");
  assert.equal(original.waitingRequest.status, "waiting");
  assert.equal(original.waitingRequest.answeredAt, null);
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const initiallySmaller = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["boundary", "small"],
  });
  assert.equal(initiallySmaller.plan.status, "go-ahead");
  assert.equal(initiallySmaller.plan.score.display, "39.7");
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const reducedFreeSpace = {
    freeContext: 80_000,
    alreadyLoaded: [resident],
  };
  const changedMeasurement = planWaitingLoadRetry({
    requested,
    context: reducedFreeSpace,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["boundary", "small"],
  });
  assert.equal(changedMeasurement.plan.status, "waiting");
  assert.equal(changedMeasurement.plan.score.contextCapacity, 100_000);
  assert.equal(changedMeasurement.plan.score.display, "78");
  assert.deepEqual(
    changedMeasurement.plan.bySize.map((item) => item.id),
    ["boundary", "small"],
  );
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const halfUpBoundary = planWaitingLoadRetry({
    requested,
    context: reducedFreeSpace,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["boundary"],
  });
  assert.equal(halfUpBoundary.plan.status, "waiting");
  assert.equal(halfUpBoundary.plan.score.rawScore, 74.95);
  assert.equal(halfUpBoundary.plan.score.display, "75");
  assert.equal(halfUpBoundary.plan.score.level, "strong-warning");
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const zeroFreeSpace = planWaitingLoadRetry({
    requested,
    context: { freeContext: 0, alreadyLoaded: [] },
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(zeroFreeSpace.plan.status, "waiting");
  assert.equal(zeroFreeSpace.plan.score.contextCapacity, 0);
  assert.equal(zeroFreeSpace.plan.score.display, "unknown");
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const smallerRetry = planWaitingLoadRetry({
    requested,
    context: reducedFreeSpace,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(smallerRetry.plan.status, "go-ahead");
  assert.equal(smallerRetry.plan.score.display, "53.5");
  assert.deepEqual(
    smallerRetry.plan.items.map((item) => item.id),
    ["small"],
  );
  assert.deepEqual(
    smallerRetry.plan.leftOut.map(
      ({ id, name, tokens, requiredByWarning, reason }) => ({
        id,
        name,
        tokens,
        requiredByWarning,
        reason,
      }),
    ),
    [
      {
        id: "large",
        name: "Large Tool",
        tokens: 40_000,
        requiredByWarning: true,
        reason: "Left out because the full load scored 178.5 (limit 75).",
      },
      {
        id: "boundary",
        name: "Boundary Skill",
        tokens: 9_580,
        requiredByWarning: true,
        reason: "Left out because the full load scored 178.5 (limit 75).",
      },
    ],
  );
  assert.match(smallerRetry.whatWasLeftOut, /Large Tool/);
  assert.match(smallerRetry.whatWasLeftOut, /Boundary Skill/);
  assertStillWaiting(waitingRequests, original.waitingRequest);
});
