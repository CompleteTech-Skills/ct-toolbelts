import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";

const belt = {
  id: "belt:resident-overlap",
  name: "Resident Overlap",
  version: "1.0.0",
};
const requested = [
  { id: "large", name: "Large Tool", kind: "tool", tokens: 29_800 },
  { id: "kept", name: "Kept Skill", kind: "skill", tokens: 8_400 },
  { id: "omitted-small", name: "Omitted Skill", kind: "skill", tokens: 2_000 },
];
const residentItem = {
  kind: "tool",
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

test("rechecks the same smaller subset as resident context changes", () => {
  const waitingRequests = makeQueue();
  const initialContext = {
    totalContext: 100_000,
    alreadyLoaded: [residentItem],
  };
  const initial = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
  });

  assert.equal(initial.plan.status, "waiting");
  assert.ok(initial.plan.score.rawScore >= 75);
  assert.equal(initial.waitingRequest.status, "waiting");
  assert.equal(initial.waitingRequest.answeredAt, null);

  const pendingRequestId = initial.waitingRequest.id;
  const retry = (context) =>
    planWaitingLoadRetry({
      requested,
      context,
      belt,
      waitingRequests,
      pendingRequestId,
      chosenIds: ["kept"],
    });
  const assertRetryState = (result, status, capacity) => {
    assert.equal(result.plan.status, status);
    assert.equal(result.plan.score.contextCapacity, capacity);
    assert.deepEqual(
      result.plan.status === "waiting"
        ? result.plan.bySize.map(({ id, tokens }) => [id, tokens])
        : result.plan.items.map(({ id, tokens }) => [id, tokens]),
      [["kept", 8_400]],
    );
    assert.deepEqual(
      waitingRequests.list().map(({ id, status, answeredAt }) => ({
        id,
        status,
        answeredAt,
      })),
      [{ id: pendingRequestId, status: "waiting", answeredAt: null }],
    );
    assert.equal(result.waitingRequest.id, pendingRequestId);
  };

  const first = retry(initialContext);
  assertRetryState(first, "go-ahead", 100_000);
  assert.deepEqual(
    first.plan.leftOut.map(({ id, name, tokens }) => [id, name, tokens]),
    [
      ["large", "Large Tool", 29_800],
      ["omitted-small", "Omitted Skill", 2_000],
    ],
  );

  // The same resident measurement expressed through free space has identical capacity.
  const equivalentCapacity = retry({
    freeContext: 79_000,
    residentTokens: 21_000,
    residentCount: 1,
    alreadyLoaded: [],
  });
  assertRetryState(equivalentCapacity, "go-ahead", 100_000);
  assert.deepEqual(
    equivalentCapacity.plan.leftOut.map(({ id }) => id),
    ["large", "omitted-small"],
  );

  // Free space alone falls while the measured resident tokens stay fixed.
  const lessFreeSpace = retry({
    freeContext: 75_000,
    residentTokens: 20_000,
    residentCount: 1,
    alreadyLoaded: [],
  });
  assertRetryState(lessFreeSpace, "waiting", 95_000);
  assert.ok(lessFreeSpace.plan.score.rawScore >= 75);

  // Resident tokens alone rise while free space stays fixed.
  const moreResidentTokens = retry({
    freeContext: 80_000,
    residentTokens: 25_000,
    residentCount: 1,
    alreadyLoaded: [],
  });
  assertRetryState(moreResidentTokens, "waiting", 105_000);
  assert.ok(moreResidentTokens.plan.score.rawScore >= 75);
});
