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

const belt = { id: "belt:atlas", name: "Atlas", version: "2.0.0" };
const previous = { ...belt, version: "1.0.0" };
const context = { totalContext: 100_000, alreadyLoaded: [] };
const map = { id: "map", name: "Map", kind: "tool", tokens: 28_000 };
const routes = { id: "routes", name: "Routes", kind: "skill", tokens: 1_580 };
const trails = { id: "trails", name: "Trails", kind: "skill", tokens: 1_579 };
const key = { id: "key", name: "Map key", kind: "tool", tokens: 841 };
const requested = [key, trails, map, routes];
const askedAt = "2026-12-29T10:00:00.000Z";

function reopen(queue, time) {
  return createWaitingRequests({
    saved: JSON.parse(JSON.stringify(queue.snapshot())),
    now: () => new Date(time),
    newId: () => assert.fail("A retry must reuse the original request"),
  });
}

function setup(t) {
  let nextId = 0;
  const queue = createWaitingRequests({
    now: () => new Date(askedAt),
    newId: () => `request-${++nextId}`,
  });
  const older = planWaitingLoadRetry({
    belt: previous,
    requested: [map, trails, key],
    context,
    waitingRequests: queue,
  });
  assert.equal(older.plan.status, "waiting");
  const full = planWaitingLoadRetry({
    belt,
    requested,
    context,
    waitingRequests: queue,
  });
  assert.equal(full.plan.status, "waiting");
  assert.equal(full.plan.score.display, "82");
  assert.equal(full.plan.score.level, "strong-warning");
  assert.equal(full.plan.limit, 75);
  assert.deepEqual(full.plan.bySize, [map, routes, trails, key]);
  assert.match(full.plan.agentMessage, /Load score is 82 \(limit 75\)/);
  assert.match(full.plan.agentMessage, /Do not confirm it for the user/);
  assert.deepEqual(full.plan.agentMessage.split(/\r?\n/).slice(-4), [
    "- Map (28000 tokens)",
    "- Routes (1580 tokens)",
    "- Trails (1579 tokens)",
    "- Map key (841 tokens)",
  ]);

  const target = {
    itemId: belt.id,
    itemName: belt.name,
    version: belt.version,
  };
  const approval = queue.add({
    ...target,
    kind: "approval",
    operation: "load",
    reason: "Review this version before loading.",
  });
  const download = queue.add({
    ...target,
    kind: "score",
    operation: "download",
    reason: "Check the download size.",
  });
  const original = full.waitingRequest;
  assert.deepEqual(original, {
    ...target,
    kind: "score",
    operation: "load",
    reason: full.plan.agentMessage,
    id: "request-2",
    askedAt,
    status: "waiting",
    answeredAt: null,
  });
  const expected = [older.waitingRequest, original, approval, download];
  assert.equal(older.waitingRequest.version, previous.version);
  assert.equal(new Set(expected.map((request) => request.id)).size, 4);
  const reopened = reopen(queue, "2026-12-30T10:00:00.000Z");
  const answer = t.mock.method(reopened, "answer");
  const take = t.mock.method(reopened, "take");

  function assertUnchanged() {
    assert.equal(answer.mock.callCount(), 0);
    assert.equal(take.mock.callCount(), 0);
    assert.deepEqual(reopened.list(), expected);
    assert.deepEqual(reopened.snapshot(), { format: 1, requests: expected });
  }
  assertUnchanged();
  return {
    reopened,
    original,
    expected,
    mismatches: [older.waitingRequest, approval, download],
    assertUnchanged,
    retry(pendingRequestId, chosenIds) {
      return planWaitingLoadRetry({
        belt,
        requested,
        context,
        waitingRequests: reopened,
        pendingRequestId,
        chosenIds,
      });
    },
  };
}

test("a reopened retry refuses a stale version, a load approval and a download score", (t) => {
  const { mismatches, retry, assertUnchanged } = setup(t);
  for (const request of mismatches) {
    const result = retry(request.id, ["map", "trails"]);
    assert.equal(result.plan.status, "refused", request.id);
    assert.match(result.plan.reason, /pending score request does not match/);
    assert.equal(result.waitingRequest, null);
    assert.equal(result.whatWasLeftOut, "");
    assertUnchanged();
  }
});

test("a smaller plan after reopening leaves both versions waiting through a second reopen", (t) => {
  const { reopened, original, expected, retry, assertUnchanged } = setup(t);

  // With two items, 29,580 tokens score exactly 74.95. One token less rounds down.
  const boundary = retry(original.id, ["map", "routes"]);
  assert.equal(boundary.plan.status, "waiting");
  assert.equal(boundary.plan.score.rawScore, 74.95);
  assert.equal(boundary.plan.score.display, "75");
  assert.equal(boundary.plan.score.level, "strong-warning");
  assert.equal(boundary.plan.limit, 75);
  assert.deepEqual(boundary.plan.bySize, [map, routes]);
  assert.deepEqual(boundary.waitingRequest, original);
  assert.equal(boundary.whatWasLeftOut, "");
  assertUnchanged();

  const smaller = retry(original.id, ["map", "trails"]);
  assert.equal(smaller.plan.status, "go-ahead");
  assert.equal(smaller.plan.score.rawScore, 74.9475);
  assert.equal(smaller.plan.score.display, "74.9");
  assert.equal(smaller.plan.score.level, "slow-down");
  assert.deepEqual(smaller.plan.items, [map, trails]);
  assert.deepEqual(smaller.waitingRequest, original);
  const reason = "Left out because the full load scored 82 (limit 75).";
  assert.deepEqual(
    smaller.plan.leftOut,
    [routes, key].map(({ id, name, tokens }) => ({
      id,
      name,
      tokens,
      reason,
      requiredByWarning: true,
      ambiguousName: false,
    })),
  );
  assert.deepEqual(smaller.whatWasLeftOut.split(/\r?\n/), [
    "Items left out so the load could go ahead (score 74.9, limit 75):",
    `- Routes (1580 tokens): ${reason}`,
    `- Map key (841 tokens): ${reason}`,
    "You can still load them.",
  ]);
  assertUnchanged();

  const { body } = pendingRequestReviewView(reopened);
  assert.match(renderNodes(body), /Unanswered requests: 4/);
  const row = body.find(
    (node) =>
      node.tag === "section" &&
      renderNodes([node]).includes("Load score question: Atlas (2.0.0)"),
  );
  assert.ok(row);
  assert.match(renderNodes([row]), /Load score is 82 \(limit 75\)/);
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
  assertUnchanged();

  const again = reopen(reopened, "2026-12-31T10:00:00.000Z");
  assert.deepEqual(listPendingRequests(again), expected);
  for (const request of again.list()) {
    assert.equal(request.status, "waiting");
    assert.equal(request.answeredAt, null);
    assert.equal(request.askedAt, askedAt);
  }
  assert.deepEqual(again.snapshot(), { format: 1, requests: expected });
});
