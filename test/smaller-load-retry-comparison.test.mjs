import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { smallerLoadRetryComparison } from "../packages/picker/src/smaller-load-retry-comparison.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };
const belt = { id: "belt:daily", name: "Daily Belt", version: "1.2.3" };
const requested = [
  { id: "large-a", name: "Shared name", kind: "tool", tokens: 29_800 },
  { id: "large-b", name: "Shared name", kind: "tool", tokens: 100 },
  { id: "small", name: "Small", kind: "skill", tokens: 100 },
];

function fixture() {
  let id = 0;
  const waitingRequests = createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `request-${++id}`,
  });
  const original = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  return { waitingRequests, original };
}

function compare(
  original,
  retry,
  request = original.waitingRequest,
  selectedBelt = belt,
) {
  return smallerLoadRetryComparison({
    originalPlan: original.plan,
    originalWaitingRequest: request,
    retryResult: retry,
    belt: selectedBelt,
  });
}

test("shows exact omitted IDs, reasons, sizes, and a proposed smaller load", () => {
  const { waitingRequests, original } = fixture();
  const retry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small"],
  });
  const view = compare(original, retry);
  assert.ok(view);
  const html = renderNodes([view]);
  assert.match(html, /Original score: 76\.5/);
  assert.match(html, /Proposed subset score: [\d.]+/);
  assert.match(html, /proposal only; this view does not mean it loaded/);
  assert.match(html, /Shared name \[large-a\]/);
  assert.match(html, /Shared name \[large-b\]/);
  assert.match(html, /29800 tokens/);
  assert.match(html, /100 tokens/);
  assert.match(html, /full load scored 76\.5/);
  assert.match(html, /original request is still waiting/);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
});

test("distinguishes a proposed subset that still waits at rounded score 75", () => {
  const { original, waitingRequests } = fixture();
  const retry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["large-a"],
  });
  assert.equal(retry.plan.status, "waiting");
  assert.equal(retry.plan.score.display, "75");
  const html = renderNodes([compare(original, retry)]);
  assert.match(html, /Proposed subset still waits/);
  assert.match(html, /still waits at score 75/);
  assert.match(html, /Shared name \[large-b\]/);
  assert.match(html, /Not included in the proposed retry/);
  assert.doesNotMatch(html, /proposal only; this view does not mean it loaded/);
});

test("returns no comparison for an unrelated request or belt version", () => {
  const { original, waitingRequests } = fixture();
  const retry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small"],
  });
  const unrelated = { ...original.waitingRequest, id: "other-request" };
  assert.equal(compare(original, retry, unrelated), null);
  assert.equal(
    compare(original, retry, original.waitingRequest, {
      ...belt,
      version: "1.2.4",
    }),
    null,
  );
});
