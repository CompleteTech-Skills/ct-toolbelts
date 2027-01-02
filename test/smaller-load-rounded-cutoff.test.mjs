import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";

// Measured resident space is 20_000 tokens and freeContext is 80_000 tokens,
// so the scoring denominator is 100_000 tokens instead of 80_000.
// With multiplier = 5 and count = 1 (resident) + chosen items:
//   score = (count + tokens / 200) / 2
// For 2 chosen items (count = 3):
//   tokens = 29_380 => rawScore = 74.95 (exact half-up tie, displayed as "75")
//   tokens = 29_379 => rawScore = 74.9475 (just below tie, displayed as "74.9")
// Without resident space in the denominator (capacity = 80_000), both subsets
// would score above 93 and never go ahead.
const context = {
  freeContext: 80_000,
  alreadyLoaded: [
    { kind: "skill", tokens: 20_000, loaded: true, resident: true },
  ],
};

const belt = {
  id: "belt:rounded-cutoff",
  name: "Rounded Cutoff Belt",
  version: "1.0.0",
};

const requested = [
  { id: "below", name: "Below Tool", kind: "tool", tokens: 3_379 },
  { id: "large", name: "Large Tool", kind: "tool", tokens: 7_500 },
  { id: "tie", name: "Tie Skill", kind: "skill", tokens: 3_380 },
  { id: "medium", name: "Medium Tool", kind: "tool", tokens: 6_000 },
];

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    newId: () => `wait-${++id}`,
  });
}

test("unattended retry flow enforces the half-up 75 display boundary with resident space", () => {
  const waitingRequests = makeQueue();

  // 1. Original full request scores above 75 and creates the waiting record.
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });

  assert.equal(full.plan.status, "waiting");
  assert.equal(full.plan.limit, 75);
  assert.equal(full.plan.score.contextCapacity, 100_000);
  assert.equal(full.plan.score.itemCount, 5);
  assert.equal(full.plan.score.tokensUsed, 40_259);
  assert.ok(
    full.plan.score.rawScore !== null &&
      Math.abs(full.plan.score.rawScore - 103.1475) < 1e-9,
  );
  assert.equal(full.plan.score.display, "103.1");
  assert.equal(full.plan.score.level, "strong-warning");
  assert.deepEqual(
    full.plan.bySize.map((item) => item.id),
    ["large", "medium", "tie", "below"],
  );
  assert.equal(full.whatWasLeftOut, "");

  assert.ok(full.waitingRequest !== null);
  const initialRequest = full.waitingRequest;
  assert.equal(initialRequest.kind, "score");
  assert.equal(initialRequest.itemId, belt.id);
  assert.equal(initialRequest.itemName, belt.name);
  assert.equal(initialRequest.version, belt.version);
  assert.equal(initialRequest.operation, "load");
  assert.equal(initialRequest.status, "waiting");
  assert.equal(initialRequest.answeredAt, null);
  assert.equal(initialRequest.reason, full.plan.agentMessage);

  // 2. Proper subset on the exact half-up rounding tie (74.95 -> "75") still waits.
  const onTie = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: initialRequest.id,
    chosenIds: ["tie", "medium"],
  });

  assert.equal(onTie.plan.status, "waiting");
  assert.equal(onTie.plan.limit, 75);
  assert.equal(onTie.plan.score.contextCapacity, 100_000);
  assert.equal(onTie.plan.score.itemCount, 3);
  assert.equal(onTie.plan.score.tokensUsed, 29_380);
  assert.equal(onTie.plan.score.rawScore, 74.95);
  assert.equal(onTie.plan.score.display, "75");
  assert.equal(onTie.plan.score.level, "strong-warning");
  assert.deepEqual(
    onTie.plan.bySize.map((item) => item.id),
    ["medium", "tie"],
  );
  assert.equal(onTie.whatWasLeftOut, "");
  assert.deepEqual(onTie.waitingRequest, initialRequest);
  assert.match(onTie.plan.agentMessage, /Load score is 75 \(limit 75\)\./);
  assert.match(onTie.plan.agentMessage, /Medium Tool \(6000 tokens\)/);
  assert.match(onTie.plan.agentMessage, /Tie Skill \(3380 tokens\)/);
  assert.match(onTie.plan.agentMessage, /still waits/i);

  // Initial request remains unanswered after the still-waiting retry.
  assert.deepEqual(waitingRequests.list(), [initialRequest]);

  // 3. Proper subset just below the half-up rounding tie (74.9475 -> "74.9") goes ahead.
  const justBelow = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: initialRequest.id,
    chosenIds: ["below", "medium"],
  });

  assert.equal(justBelow.plan.status, "go-ahead");
  assert.equal(justBelow.plan.score.contextCapacity, 100_000);
  assert.equal(justBelow.plan.score.itemCount, 3);
  assert.equal(justBelow.plan.score.tokensUsed, 29_379);
  assert.ok(
    justBelow.plan.score.rawScore !== null &&
      Math.abs(justBelow.plan.score.rawScore - 74.9475) < 1e-9 &&
      justBelow.plan.score.rawScore < 74.95,
  );
  assert.equal(justBelow.plan.score.display, "74.9");
  assert.equal(justBelow.plan.score.level, "slow-down");
  assert.deepEqual(
    justBelow.plan.items.map((item) => item.id),
    ["below", "medium"],
  );

  const expectedReason =
    "Left out because the full load scored 103.1 (limit 75).";
  assert.deepEqual(justBelow.plan.leftOut, [
    {
      id: "large",
      name: "Large Tool",
      tokens: 7_500,
      reason: expectedReason,
    },
    {
      id: "tie",
      name: "Tie Skill",
      tokens: 3_380,
      reason: expectedReason,
    },
  ]);

  assert.equal(
    justBelow.whatWasLeftOut,
    [
      "Items left out so the load could go ahead (score 74.9, limit 75):",
      `- Large Tool (7500 tokens): ${expectedReason}`,
      `- Tie Skill (3380 tokens): ${expectedReason}`,
      "You can still load them.",
    ].join("\n"),
  );
  assert.deepEqual(justBelow.waitingRequest, initialRequest);

  // 4. Initial request remains unanswered and can still be shown later.
  const stored = waitingRequests.list();
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0], initialRequest);
  assert.equal(stored[0].status, "waiting");
  assert.equal(stored[0].answeredAt, null);

  const snapshot = waitingRequests.snapshot();
  assert.equal(snapshot.format, 1);
  assert.deepEqual(snapshot.requests, [initialRequest]);

  const reopened = createWaitingRequests({
    now: () => new Date("2026-12-30T13:00:00.000Z"),
    newId: () => "wait-later",
    saved: snapshot,
  });
  assert.deepEqual(reopened.list(), [initialRequest]);
  assert.equal(
    agentWaitingMessage(reopened.list()[0]),
    "Rounded Cutoff Belt is waiting for the user. It was not loaded. Do not treat it as approved. You can carry on with other work.",
  );
});
