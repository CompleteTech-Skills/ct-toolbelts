import assert from "node:assert/strict";
import test from "node:test";
import {
  planUnattendedLoad,
  whatWasLeftOut,
} from "../packages/core/src/smaller-load.ts";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { waitingOmissionsBySize } from "../packages/picker/src/waiting-omissions-by-size.ts";

const belt = { id: "belt:expanding", name: "Expanding Belt", version: "1.0.0" };
const requested = [
  { id: "small-b", name: "Shared", kind: "skill", tokens: 4_000 },
  { id: "large-tool", name: "Shared", kind: "tool", tokens: 14_000 },
  { id: "medium-tool", name: "Medium Tool", kind: "tool", tokens: 10_000 },
  { id: "small-a", name: "Shared", kind: "skill", tokens: 4_000 },
];

function itemLines(message) {
  return message.split("\n").filter((line) => line.startsWith("- "));
}

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-31T12:00:00.000Z"),
    newId: () => `req-${++id}`,
  });
}

function assertStillWaiting(waitingRequests, expectedRequest) {
  assert.deepEqual(waitingRequests.list(), [expectedRequest]);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
}

test("same subset passes before selected skill expands, waits afterwards, and a different subset fits", () => {
  const waitingRequests = makeQueue();
  const beforeExpansion = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 6_000, loaded: true }],
  };
  const afterExpansion = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 12_000, loaded: true }],
  };

  const original = planWaitingLoadRetry({
    requested,
    context: beforeExpansion,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.score.display, "97.5");
  assert.equal(original.plan.limit, 75);
  assert.equal(original.waitingRequest.kind, "score");
  assert.equal(original.waitingRequest.itemId, belt.id);
  assert.equal(original.waitingRequest.version, belt.version);
  assert.equal(original.waitingRequest.operation, "load");
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const proposedSubset = ["large-tool", "small-a"];
  const beforeDirect = planUnattendedLoad(
    requested,
    beforeExpansion,
    proposedSubset,
  );
  const beforeRetry = planWaitingLoadRetry({
    requested,
    context: beforeExpansion,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: proposedSubset,
  });
  assert.equal(beforeDirect.status, "go-ahead");
  assert.equal(beforeDirect.score.display, "61.5");
  assert.deepEqual(beforeRetry.plan, beforeDirect);
  assert.deepEqual(
    beforeDirect.leftOut.map((item) => item.id),
    ["medium-tool", "small-b"],
  );
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const afterDirect = planUnattendedLoad(
    requested,
    afterExpansion,
    proposedSubset,
  );
  const afterRetry = planWaitingLoadRetry({
    requested,
    context: afterExpansion,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: proposedSubset,
  });
  assert.equal(afterDirect.status, "waiting");
  assert.equal(afterDirect.score.display, "76.5");
  assert.equal(afterDirect.score.level, "strong-warning");
  assert.equal(afterDirect.limit, 75);
  assert.deepEqual(
    afterDirect.bySize.map((item) => item.id),
    ["large-tool", "small-a"],
  );
  assert.match(afterDirect.agentMessage, /Load score is 76\.5 \(limit 75\)/);
  assert.deepEqual(itemLines(afterDirect.agentMessage), [
    "- Shared [large-tool] (14000 tokens)",
    "- Shared [small-a] (4000 tokens)",
  ]);
  assert.deepEqual(afterRetry.plan, afterDirect);
  assert.equal(afterRetry.whatWasLeftOut, "");
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const fittingSubset = ["medium-tool", "small-a"];
  const fittedRetry = planWaitingLoadRetry({
    requested,
    context: afterExpansion,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: fittingSubset,
  });
  assert.equal(fittedRetry.plan.status, "go-ahead");
  assert.equal(fittedRetry.plan.score.display, "66.5");
  assert.deepEqual(
    fittedRetry.plan.items.map((item) => item.id),
    ["medium-tool", "small-a"],
  );
  assert.deepEqual(
    fittedRetry.plan.leftOut.map(
      ({ id, name, tokens, ambiguousName, requiredByWarning, reason }) => ({
        id,
        name,
        tokens,
        ambiguousName,
        requiredByWarning,
        reason,
      }),
    ),
    [
      {
        id: "large-tool",
        name: "Shared",
        tokens: 14_000,
        ambiguousName: true,
        requiredByWarning: true,
        reason: "Left out because the full load scored 112.5 (limit 75).",
      },
      {
        id: "small-b",
        name: "Shared",
        tokens: 4_000,
        ambiguousName: true,
        requiredByWarning: true,
        reason: "Left out because the full load scored 112.5 (limit 75).",
      },
    ],
  );
  assert.match(fittedRetry.whatWasLeftOut, /score 66\.5, limit 75/);
  assert.deepEqual(itemLines(fittedRetry.whatWasLeftOut), [
    "- Shared [large-tool] (14000 tokens): Left out because the full load scored 112.5 (limit 75).",
    "- Shared [small-b] (4000 tokens): Left out because the full load scored 112.5 (limit 75).",
  ]);
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const returningSummary = waitingOmissionsBySize({
    request: original.waitingRequest,
    currentSnapshot: waitingRequests.snapshot(),
    originalPlan: original.plan,
    requested,
    smallerPlan: fittedRetry.plan,
  });
  assert.ok(returningSummary !== null);
  assert.match(returningSummary, /original score 97\.5, limit 75/);
  assert.match(returningSummary, /smaller load went ahead with score 66\.5\./);
  assert.match(returningSummary, /request is still waiting/);
  assert.deepEqual(itemLines(returningSummary), [
    "- Shared [large-tool] — 14000 tokens",
    "- Shared [small-b] — 4000 tokens",
  ]);
  assert.match(returningSummary, /Estimated omitted size: 18000 tokens/);

  // Agent cannot confirm the waiting request; person still can.
  assert.equal(
    waitingRequests.answer(original.waitingRequest.id, "yes", "agent").status,
    "refused",
  );
  assertStillWaiting(waitingRequests, original.waitingRequest);

  assert.equal(
    waitingRequests.answer(original.waitingRequest.id, "yes", "person").status,
    "answered",
  );
  assert.equal(waitingRequests.list()[0].status, "approved");
  assert.equal(
    waitingRequests.take(original.waitingRequest.id, {
      kind: "score",
      itemId: belt.id,
      version: belt.version,
      operation: "load",
    }),
    true,
  );
  assert.equal(
    waitingRequests.take(original.waitingRequest.id, {
      kind: "score",
      itemId: belt.id,
      version: belt.version,
      operation: "load",
    }),
    false,
  );
});

test("resident skill expanding after freeContext measurement flips subset from go-ahead to waiting", () => {
  const waitingRequests = makeQueue();
  const initialMeasured = {
    freeContext: 94_000,
    alreadyLoaded: [
      {
        kind: "skill",
        tokens: 6_000,
        loaded: true,
        resident: true,
        residentTokens: 6_000,
      },
    ],
  };
  const expandedAfterMeasurement = {
    freeContext: 94_000,
    alreadyLoaded: [
      {
        kind: "skill",
        tokens: 12_000,
        loaded: true,
        resident: true,
        residentTokens: 6_000,
      },
    ],
  };

  const original = planWaitingLoadRetry({
    requested,
    context: initialMeasured,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.score.contextCapacity, 100_000);
  assertStillWaiting(waitingRequests, original.waitingRequest);

  const before = planWaitingLoadRetry({
    requested,
    context: initialMeasured,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["large-tool", "small-a"],
  });
  assert.equal(before.plan.status, "go-ahead");
  assert.equal(before.plan.score.display, "61.5");

  const after = planWaitingLoadRetry({
    requested,
    context: expandedAfterMeasurement,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["large-tool", "small-a"],
  });
  assert.equal(after.plan.status, "waiting");
  assert.equal(after.plan.score.contextCapacity, 100_000);
  assert.equal(after.plan.score.display, "76.5");
  assert.deepEqual(
    after.plan.bySize.map((item) => item.id),
    ["large-tool", "small-a"],
  );

  const smaller = planWaitingLoadRetry({
    requested,
    context: expandedAfterMeasurement,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small-a", "small-b"],
  });
  assert.equal(smaller.plan.status, "go-ahead");
  assert.equal(smaller.plan.score.display, "51.5");
  assert.deepEqual(
    smaller.plan.leftOut.map((item) => item.id),
    ["large-tool", "medium-tool"],
  );
  assertStillWaiting(waitingRequests, original.waitingRequest);
});

test("small expansion crossing the half-up 74.95 boundary displays 75 and waits", () => {
  const items = [
    { id: "target", name: "Target Tool", kind: "tool", tokens: 20_000 },
    { id: "fallback", name: "Fallback Skill", kind: "skill", tokens: 1_000 },
  ];
  const before = planUnattendedLoad(
    items,
    {
      totalContext: 100_000,
      alreadyLoaded: [{ kind: "skill", tokens: 9_560, loaded: true }],
    },
    ["target"],
  );
  assert.equal(before.status, "go-ahead");
  assert.equal(before.score.display, "74.9");
  assert.equal(before.score.level, "slow-down");

  const after = planUnattendedLoad(
    items,
    {
      totalContext: 100_000,
      alreadyLoaded: [{ kind: "skill", tokens: 9_580, loaded: true }],
    },
    ["target"],
  );
  assert.equal(after.status, "waiting");
  assert.equal(after.score.rawScore, 74.95);
  assert.equal(after.score.display, "75");
  assert.equal(after.score.level, "strong-warning");

  const fallback = planUnattendedLoad(
    items,
    {
      totalContext: 100_000,
      alreadyLoaded: [{ kind: "skill", tokens: 9_580, loaded: true }],
    },
    ["fallback"],
  );
  assert.equal(fallback.status, "go-ahead");
  assert.equal(fallback.score.display, "27.5");
  assert.deepEqual(
    fallback.leftOut.map((item) => item.id),
    ["target"],
  );
});

test("tied omitted identities are ordered by id and disambiguated for the returning person", () => {
  const tiedRequested = [
    { id: "keep", name: "Keep", kind: "skill", tokens: 2_000 },
    { id: "drop-b", name: "Shared", kind: "tool", tokens: 12_000 },
    { id: "drop-a", name: "Shared", kind: "tool", tokens: 12_000 },
  ];
  const expandedContext = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 10_000, loaded: true }],
  };
  const plan = planUnattendedLoad(tiedRequested, expandedContext, ["keep"]);
  assert.equal(plan.status, "go-ahead");
  assert.deepEqual(
    plan.leftOut.map((item) => item.id),
    ["drop-a", "drop-b"],
  );
  const summary = whatWasLeftOut(plan.score, plan.leftOut);
  assert.deepEqual(itemLines(summary), [
    "- Shared [drop-a] (12000 tokens): Left out because the full load scored 92 (limit 75).",
    "- Shared [drop-b] (12000 tokens): Left out because the full load scored 92 (limit 75).",
  ]);
});

test("refused retries leave the waiting request intact with no automatic confirmation", () => {
  const waitingRequests = makeQueue();
  const initialContext = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 6_000, loaded: true }],
  };
  const original = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");

  const empty = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: [],
  });
  const duplicate = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small-a", "small-a"],
  });
  const unknown = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["does-not-exist"],
  });
  const missingPending = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt,
    waitingRequests,
    chosenIds: ["small-a"],
  });
  const wrongVersion = planWaitingLoadRetry({
    requested,
    context: initialContext,
    belt: { ...belt, version: "1.0.1" },
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small-a"],
  });

  for (const result of [empty, duplicate, unknown]) {
    assert.equal(result.plan.status, "refused");
    assert.deepEqual(result.waitingRequest, original.waitingRequest);
    assert.equal(result.whatWasLeftOut, "");
  }
  for (const result of [missingPending, wrongVersion]) {
    assert.equal(result.plan.status, "refused");
    assert.equal(result.waitingRequest, null);
    assert.equal(result.whatWasLeftOut, "");
  }
  assertStillWaiting(waitingRequests, original.waitingRequest);
});
