import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import {
  listPendingRequests,
  OPEN_PENDING_REQUEST_ACTION,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const belt = { id: "belt:shared", name: "Shared Belt", version: "1.0.0" };
const requested = [
  { id: "item-a", name: "Shared", kind: "tool", tokens: 29_400 },
  { id: "item-b", name: "Shared", kind: "skill", tokens: 29_400 },
  { id: "item-zero", name: "Shared", kind: "tool", tokens: 0 },
];
const context = {
  totalContext: 100_000,
  alreadyLoaded: [{ kind: "skill", tokens: 100, loaded: true }],
};
const askedAt = "2026-12-30T10:00:00.000Z";

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date(askedAt),
    newId: () => `request-${++id}`,
  });
}

function reopen(queue) {
  return createWaitingRequests({
    saved: JSON.parse(JSON.stringify(queue.snapshot())),
    now: () => new Date("2026-12-31T10:00:00.000Z"),
    newId: () => assert.fail("Retry and reopen must preserve the request"),
  });
}

test("equal-token proposals differ by item count and preserve the unanswered request", (t) => {
  const queue = makeQueue();
  const originalPlan = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
  });

  assert.equal(originalPlan.plan.status, "waiting");
  assert.equal(originalPlan.plan.score.display, "149.3");
  assert.equal(originalPlan.plan.score.level, "strong-warning");
  assert.equal(originalPlan.plan.limit, 75);
  assert.deepEqual(originalPlan.plan.bySize, requested);
  assert.deepEqual(originalPlan.plan.agentMessage.split(/\r?\n/), [
    "Load score is 149.3 (limit 75).",
    "The full load still waits for the user. Do not confirm it for the user.",
    "A smaller choice under 75 goes ahead.",
    "Items by size:",
    "- Shared [item-a] (29400 tokens)",
    "- Shared [item-b] (29400 tokens)",
    "- Shared [item-zero] (0 tokens)",
  ]);
  const original = originalPlan.waitingRequest;
  assert.deepEqual(original, {
    kind: "score",
    itemId: belt.id,
    itemName: belt.name,
    version: belt.version,
    operation: "load",
    reason: originalPlan.plan.agentMessage,
    id: "request-1",
    askedAt,
    status: "waiting",
    answeredAt: null,
  });

  const reopened = reopen(queue);
  const answer = t.mock.method(reopened, "answer");
  const take = t.mock.method(reopened, "take");
  const unchanged = () => {
    assert.equal(answer.mock.callCount(), 0);
    assert.equal(take.mock.callCount(), 0);
    assert.deepEqual(reopened.list(), [original]);
    assert.deepEqual(reopened.snapshot(), { format: 1, requests: [original] });
  };
  unchanged();

  // Both proposals select 29,400 tokens. The retained 100-token resident is
  // present in both. The extra zero-token item changes only the count term.
  const acceptable = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: reopened,
    pendingRequestId: original.id,
    chosenIds: ["item-a"],
  });
  const largerCount = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: reopened,
    pendingRequestId: original.id,
    chosenIds: ["item-b", "item-zero"],
  });

  assert.equal(acceptable.plan.status, "go-ahead");
  assert.equal(acceptable.plan.score.itemCount, 2);
  assert.equal(acceptable.plan.score.tokensUsed, 29_500);
  assert.equal(acceptable.plan.score.rawScore, 74.75);
  assert.equal(acceptable.plan.score.display, "74.8");
  assert.equal(acceptable.plan.score.level, "slow-down");
  assert.deepEqual(
    acceptable.plan.items.map(({ id }) => id),
    ["item-a"],
  );
  const reason = "Left out because the full load scored 149.3 (limit 75).";
  assert.deepEqual(acceptable.plan.leftOut, [
    {
      id: "item-b",
      name: "Shared",
      tokens: 29_400,
      reason,
      ambiguousName: true,
      requiredByWarning: true,
    },
    {
      id: "item-zero",
      name: "Shared",
      tokens: 0,
      reason,
      ambiguousName: true,
      requiredByWarning: true,
    },
  ]);
  assert.deepEqual(acceptable.whatWasLeftOut.split(/\r?\n/), [
    "Items left out so the load could go ahead (score 74.8, limit 75):",
    `- Shared [item-b] (29400 tokens): ${reason}`,
    `- Shared [item-zero] (0 tokens): ${reason}`,
    "You can still load them.",
  ]);
  assert.deepEqual(acceptable.waitingRequest, original);

  assert.equal(largerCount.plan.status, "waiting");
  assert.equal(largerCount.plan.score.itemCount, 3);
  assert.equal(largerCount.plan.score.tokensUsed, 29_500);
  assert.equal(largerCount.plan.score.rawScore, 75.25);
  assert.equal(largerCount.plan.score.display, "75.3");
  assert.equal(largerCount.plan.score.level, "strong-warning");
  assert.deepEqual(
    largerCount.plan.bySize.map(({ id }) => id),
    ["item-b", "item-zero"],
  );
  assert.deepEqual(largerCount.waitingRequest, original);
  assert.equal(largerCount.whatWasLeftOut, "");
  unchanged();

  const view = pendingRequestReviewView(reopened);
  assert.match(renderNodes(view.body), /Unanswered requests: 1/);
  assert.match(renderNodes(view.body), /Load score question: Shared Belt/);
  const row = view.body.find(
    (node) =>
      node.tag === "section" && renderNodes([node]).includes(original.id),
  );
  assert.ok(row);
  const form = row.children.find((node) => node.tag === "form");
  const values = Object.fromEntries(
    form.children
      .filter((node) => node.tag === "input")
      .map(({ attrs }) => [attrs.name, [attrs.value]]),
  );
  assert.deepEqual(values, {
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [original.id],
  });
  assert.deepEqual(readPendingRequestSelection(values, reopened), {
    status: "open",
    request: original,
  });
  assert.deepEqual(listPendingRequests(reopened), [original]);
  unchanged();
});
