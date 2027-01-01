import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { smallerLoadRetryComparison } from "../packages/picker/src/smaller-load-retry-comparison.ts";

const belt = { id: "belt:limits", name: "Limits Belt", version: "2.0.0" };

function makeWaitingRequests() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    newId: () => `req-${++id}`,
  });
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

test("keeps default limit 75 for plans without configured settings", () => {
  const waitingRequests = makeWaitingRequests();
  const context = { totalContext: 100_000, alreadyLoaded: [] };
  const requested = [
    { id: "big-a", name: "Shared tool", kind: "tool", tokens: 29_800 },
    { id: "big-b", name: "Shared tool", kind: "tool", tokens: 100 },
    { id: "tiny", name: "Tiny skill", kind: "skill", tokens: 100 },
  ];

  const original = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.limit, 75);

  const retry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["tiny"],
  });
  assert.equal(retry.plan.status, "go-ahead");

  const view = compare(original, retry);
  assert.ok(view);
  const html = renderNodes([view]);
  assert.match(html, /Original score: 76\.5 \(limit 75\)\./);
  assert.match(
    html,
    /Proposed subset score: 0\.8\. This is a proposal only; this view does not mean it loaded\./,
  );
  assert.match(html, /Shared tool \[big-a\] — 29800 tokens:.*\(limit 75\)\./);
  assert.match(html, /Shared tool \[big-b\] — 100 tokens:.*\(limit 75\)\./);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
});

test("shows configured limit below 75 for go-ahead and still-waiting retries", () => {
  const waitingRequests = makeWaitingRequests();
  const settings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 5,
  };
  const context = { totalContext: 100_000, alreadyLoaded: [], settings };
  const requested = [
    { id: "heavy-1", name: "Shared tool", kind: "tool", tokens: 23_800 },
    { id: "heavy-2", name: "Shared tool", kind: "tool", tokens: 1_000 },
    { id: "light", name: "Light skill", kind: "skill", tokens: 100 },
  ];

  const original = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.limit, 60);

  const smallerRetry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["light"],
  });
  assert.equal(smallerRetry.plan.status, "go-ahead");

  const smallerHtml = renderNodes([compare(original, smallerRetry)]);
  assert.match(smallerHtml, /Original score: 63\.8 \(limit 60\)\./);
  assert.match(
    smallerHtml,
    /Proposed subset score: 0\.8\. This is a proposal only; this view does not mean it loaded\./,
  );
  assert.match(
    smallerHtml,
    /Shared tool \[heavy-1\] — 23800 tokens: Left out because the full load scored 63\.8 \(limit 60\)\./,
  );
  assert.match(
    smallerHtml,
    /Shared tool \[heavy-2\] — 1000 tokens: Left out because the full load scored 63\.8 \(limit 60\)\./,
  );
  assert.doesNotMatch(smallerHtml, /\(limit 75\)/);

  const waitingRetry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["heavy-1"],
  });
  assert.equal(waitingRetry.plan.status, "waiting");
  assert.equal(waitingRetry.plan.limit, 60);

  const waitingHtml = renderNodes([compare(original, waitingRetry)]);
  assert.match(waitingHtml, /Original score: 63\.8 \(limit 60\)\./);
  assert.match(
    waitingHtml,
    /Proposed subset still waits at score 60 \(limit 60\)\./,
  );
  assert.match(
    waitingHtml,
    /Shared tool \[heavy-2\] — 1000 tokens: Not included in the proposed retry; this subset still waits\./,
  );
  assert.doesNotMatch(
    waitingHtml,
    /proposal only; this view does not mean it loaded/,
  );
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
});

test("shows configured limit above 75 when a subset between 75 and the limit goes ahead", () => {
  const waitingRequests = makeWaitingRequests();
  const settings = {
    warning: 25,
    slowDown: 50,
    strongWarning: 90,
    multiplier: 5,
  };
  const context = { totalContext: 100_000, alreadyLoaded: [], settings };
  const requested = [
    { id: "main", name: "Main tool", kind: "tool", tokens: 31_800 },
    { id: "extra", name: "Extra skill", kind: "skill", tokens: 4_800 },
  ];

  const original = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.limit, 90);
  assert.equal(original.plan.score.display, "92.5");

  const retry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["main"],
  });
  assert.equal(retry.plan.status, "go-ahead");
  assert.equal(retry.plan.score.display, "80");

  const html = renderNodes([compare(original, retry)]);
  assert.match(html, /Original score: 92\.5 \(limit 90\)\./);
  assert.match(
    html,
    /Proposed subset score: 80\. This is a proposal only; this view does not mean it loaded\./,
  );
  assert.match(
    html,
    /Extra skill \[extra\] — 4800 tokens: Left out because the full load scored 92\.5 \(limit 90\)\./,
  );
  assert.doesNotMatch(html, /\(limit 75\)/);
  assert.equal(waitingRequests.list()[0].status, "waiting");
});

test("handles a fractional limit reached by rounding", () => {
  const waitingRequests = makeWaitingRequests();
  const settings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60.5,
    multiplier: 5,
  };
  const context = { totalContext: 100_000, alreadyLoaded: [], settings };
  const requested = [
    { id: "edge-a", name: "Edge tool", kind: "tool", tokens: 23_980 },
    { id: "edge-b", name: "Edge tool", kind: "tool", tokens: 100 },
    { id: "small", name: "Small skill", kind: "skill", tokens: 100 },
  ];

  const original = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.limit, 60.5);

  const roundedWait = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["edge-a"],
  });
  assert.equal(roundedWait.plan.status, "waiting");
  assert.equal(roundedWait.plan.limit, 60.5);
  assert.equal(roundedWait.plan.score.display, "60.5");

  const waitingHtml = renderNodes([compare(original, roundedWait)]);
  assert.match(waitingHtml, /Original score: 62 \(limit 60\.5\)\./);
  assert.match(
    waitingHtml,
    /Proposed subset still waits at score 60\.5 \(limit 60\.5\)\./,
  );
  assert.match(waitingHtml, /Edge tool \[edge-b\] — 100 tokens:/);
  assert.match(waitingHtml, /Small skill \[small\] — 100 tokens:/);

  const underLimit = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(underLimit.plan.status, "go-ahead");

  const underHtml = renderNodes([compare(original, underLimit)]);
  assert.match(
    underHtml,
    /Edge tool \[edge-a\] — 23980 tokens: Left out because the full load scored 62 \(limit 60\.5\)\./,
  );
  assert.match(
    underHtml,
    /Edge tool \[edge-b\] — 100 tokens: Left out because the full load scored 62 \(limit 60\.5\)\./,
  );
  assert.equal(waitingRequests.list()[0].status, "waiting");
});

test("distinguishes the retry limit when a still-waiting retry reports a different limit", () => {
  const waitingRequests = makeWaitingRequests();
  const originalSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 5,
  };
  const retrySettings = {
    warning: 25,
    slowDown: 50,
    strongWarning: 80,
    multiplier: 5,
  };
  const requested = [
    { id: "big", name: "Big tool", kind: "tool", tokens: 32_000 },
    { id: "small", name: "Small skill", kind: "skill", tokens: 100 },
  ];

  const original = planWaitingLoadRetry({
    requested,
    context: {
      totalContext: 100_000,
      alreadyLoaded: [],
      settings: originalSettings,
    },
    belt,
    waitingRequests,
  });
  assert.equal(original.plan.status, "waiting");
  assert.equal(original.plan.limit, 60);

  const retry = planWaitingLoadRetry({
    requested,
    context: {
      totalContext: 100_000,
      alreadyLoaded: [],
      settings: retrySettings,
    },
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["big"],
  });
  assert.equal(retry.plan.status, "waiting");
  assert.equal(retry.plan.limit, 80);

  const html = renderNodes([compare(original, retry)]);
  assert.match(html, /Original score: 81\.3 \(limit 60\)\./);
  assert.match(
    html,
    /Proposed subset still waits at score 80\.5 \(retry limit 80, different from original limit 60\)\./,
  );
  assert.equal(waitingRequests.list()[0].status, "waiting");
});

test("returns null for refusals, unrelated versions, mismatched items, capacity, or invalid limits", () => {
  const waitingRequests = makeWaitingRequests();
  const settings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 5,
  };
  const context = { totalContext: 100_000, alreadyLoaded: [], settings };
  const requested = [
    { id: "big", name: "Big tool", kind: "tool", tokens: 24_000 },
    { id: "small", name: "Small skill", kind: "skill", tokens: 100 },
  ];

  const original = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  const refused = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: [],
  });
  assert.equal(refused.plan.status, "refused");
  assert.equal(compare(original, refused), null);

  const retry = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: original.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(retry.plan.status, "go-ahead");

  assert.equal(
    compare(original, retry, { ...original.waitingRequest, id: "other" }),
    null,
  );
  assert.equal(
    compare(original, retry, original.waitingRequest, {
      ...belt,
      version: "2.0.1",
    }),
    null,
  );
  assert.equal(
    compare(original, retry, {
      ...original.waitingRequest,
      answeredAt: "2026-12-30T12:05:00.000Z",
    }),
    null,
  );
  assert.equal(
    smallerLoadRetryComparison({
      originalPlan: original.plan,
      originalWaitingRequest: original.waitingRequest,
      retryResult: {
        ...retry,
        plan: {
          ...retry.plan,
          score: { ...retry.plan.score, contextCapacity: 200_000 },
        },
      },
      belt,
    }),
    null,
  );
  assert.equal(
    smallerLoadRetryComparison({
      originalPlan: original.plan,
      originalWaitingRequest: original.waitingRequest,
      retryResult: {
        ...retry,
        plan: {
          ...retry.plan,
          items: [{ ...requested[1], tokens: 101 }],
        },
      },
      belt,
    }),
    null,
  );
  assert.equal(
    smallerLoadRetryComparison({
      originalPlan: original.plan,
      originalWaitingRequest: original.waitingRequest,
      retryResult: {
        ...retry,
        plan: {
          ...retry.plan,
          items: [{ ...requested[1], kind: "tool" }],
        },
      },
      belt,
    }),
    null,
  );
  assert.equal(
    smallerLoadRetryComparison({
      originalPlan: original.plan,
      originalWaitingRequest: original.waitingRequest,
      retryResult: {
        ...retry,
        plan: {
          ...retry.plan,
          items: [{ ...requested[1], name: "Renamed" }],
        },
      },
      belt,
    }),
    null,
  );
  assert.equal(
    smallerLoadRetryComparison({
      originalPlan: { ...original.plan, limit: 0 },
      originalWaitingRequest: original.waitingRequest,
      retryResult: retry,
      belt,
    }),
    null,
  );
  assert.equal(
    smallerLoadRetryComparison({
      originalPlan: { ...original.plan, limit: Number.NaN },
      originalWaitingRequest: original.waitingRequest,
      retryResult: retry,
      belt,
    }),
    null,
  );
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);
});
