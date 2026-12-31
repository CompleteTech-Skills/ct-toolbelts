import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { summarizeRetryOmissionChronology } from "../packages/picker/src/retry-omission-chronology.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };

function makeQueue(prefix = "req") {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `${prefix}-${++id}`,
  });
}

function startWaiting(requested, belt, queue) {
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
  });
  assert.equal(full.plan.status, "waiting");
  assert.equal(full.waitingRequest.status, "waiting");
  return full;
}

function retry(requested, belt, queue, pendingRequest, chosenIds) {
  return planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
    pendingRequestId: pendingRequest.id,
    chosenIds,
  });
}

test("summarizes repeated overlapping subsets without double counting", () => {
  const queue = makeQueue("overlap");
  const belt = { id: "belt:overlap", name: "Overlap Belt", version: "1.0.0" };
  const requested = [
    { id: "heavy", name: "Heavy Tool", kind: "tool", tokens: 29_800 },
    { id: "alpha", name: "Alpha Skill", kind: "skill", tokens: 4_000 },
    { id: "shared", name: "Shared Tool", kind: "tool", tokens: 3_000 },
    { id: "beta", name: "Beta Skill", kind: "skill", tokens: 2_000 },
  ];

  const initial = startWaiting(requested, belt, queue);
  const first = retry(requested, belt, queue, initial.waitingRequest, [
    "alpha",
    "shared",
  ]);
  assert.equal(first.plan.status, "go-ahead");

  const second = retry(requested, belt, queue, initial.waitingRequest, [
    "shared",
    "beta",
  ]);
  assert.equal(second.plan.status, "go-ahead");

  const proposedOnly = retry(requested, belt, queue, initial.waitingRequest, [
    "beta",
  ]);
  assert.equal(proposedOnly.plan.status, "go-ahead");

  const summary = summarizeRetryOmissionChronology([
    {
      belt,
      originalRequested: requested,
      originalWaitingRequest: initial.waitingRequest,
      attempts: [
        {
          attemptId: "try-1",
          at: "2026-12-30T10:01:00.000Z",
          result: first,
          evidence: { status: "loaded", loadedIds: ["alpha", "shared"] },
        },
        {
          attemptId: "try-2",
          at: "2026-12-30T10:02:00.000Z",
          result: second,
          evidence: { status: "loaded", loadedIds: ["shared", "beta"] },
        },
        {
          attemptId: "try-3",
          at: "2026-12-30T10:03:00.000Z",
          result: proposedOnly,
        },
      ],
    },
  ]);

  assert.equal(summary.histories.length, 1);
  const [history] = summary.histories;
  assert.equal(history.originalWaitingRequestStillWaiting, true);
  assert.equal(history.completionAttemptCount, 2);
  assert.equal(history.allOriginalItemsLoaded, false);

  assert.deepEqual(
    history.attempts.map((a) => ({
      attemptId: a.attemptId,
      outcome: a.outcome,
      countedAsCompletion: a.countedAsCompletion,
      newlyLoadedIds: a.newlyLoadedIds,
      alreadyLoadedIds: a.alreadyLoadedIds,
    })),
    [
      {
        attemptId: "try-1",
        outcome: "loaded",
        countedAsCompletion: true,
        newlyLoadedIds: ["alpha", "shared"],
        alreadyLoadedIds: [],
      },
      {
        attemptId: "try-2",
        outcome: "loaded",
        countedAsCompletion: true,
        newlyLoadedIds: ["beta"],
        alreadyLoadedIds: ["shared"],
      },
      {
        attemptId: "try-3",
        outcome: "proposed-only",
        countedAsCompletion: false,
        newlyLoadedIds: [],
        alreadyLoadedIds: [],
      },
    ],
  );

  assert.deepEqual(
    history.loadedItems.map((i) => ({
      id: i.id,
      firstLoadedAttemptId: i.firstLoadedAttemptId,
      loadedInAttemptIds: i.loadedInAttemptIds,
    })),
    [
      {
        id: "alpha",
        firstLoadedAttemptId: "try-1",
        loadedInAttemptIds: ["try-1"],
      },
      {
        id: "shared",
        firstLoadedAttemptId: "try-1",
        loadedInAttemptIds: ["try-1", "try-2"],
      },
      {
        id: "beta",
        firstLoadedAttemptId: "try-2",
        loadedInAttemptIds: ["try-2"],
      },
    ],
  );

  assert.deepEqual(
    history.remainingOmitted.map((i) => i.id),
    ["heavy"],
  );
  assert.equal(history.remainingOmitted[0].lastStatus, "left-out");
  assert.match(history.remainingOmitted[0].reasons[0], /full load scored/);

  // Original waiting queue entry must remain untouched.
  assert.equal(queue.list()[0].status, "waiting");
  assert.equal(queue.list()[0].answeredAt, null);
});

test("attempt still above warning threshold is never counted as completion", () => {
  const queue = makeQueue("threshold");
  const belt = {
    id: "belt:threshold",
    name: "Threshold Belt",
    version: "1.0.0",
  };
  const requested = [
    { id: "huge-a", name: "Huge A", kind: "tool", tokens: 29_800 },
    { id: "huge-b", name: "Huge B", kind: "tool", tokens: 100 },
    { id: "tiny", name: "Tiny", kind: "skill", tokens: 100 },
  ];

  const initial = startWaiting(requested, belt, queue);
  const stillHigh = retry(requested, belt, queue, initial.waitingRequest, [
    "huge-a",
  ]);
  assert.equal(stillHigh.plan.status, "waiting");
  assert.equal(stillHigh.plan.score.display, "75");

  const summary = summarizeRetryOmissionChronology([
    {
      belt,
      originalRequested: requested,
      originalWaitingRequest: initial.waitingRequest,
      attempts: [
        {
          attemptId: "still-75",
          result: stillHigh,
          // Even if caller supplies erroneous loaded evidence, it must be ignored.
          evidence: { status: "loaded", loadedIds: ["huge-a"] },
        },
      ],
    },
  ]);

  const [history] = summary.histories;
  assert.equal(history.completionAttemptCount, 0);
  assert.equal(history.loadedItems.length, 0);
  assert.equal(history.remainingOmitted.length, 3);
  assert.equal(history.attempts[0].outcome, "still-waiting");
  assert.equal(history.attempts[0].countedAsCompletion, false);
  assert.equal(history.attempts[0].scoreDisplay, "75");
  assert.equal(history.attempts[0].anomalies.length, 1);

  const hugeA = history.remainingOmitted.find((i) => i.id === "huge-a");
  assert.equal(hugeA.lastStatus, "still-waiting");
  assert.match(hugeA.reasons[0], /scored 75 \(limit 75\)/);
  assert.equal(queue.list()[0].status, "waiting");
});

test("successful smaller load followed by a failed one preserves prior success", () => {
  const queue = makeQueue("seq");
  const belt = { id: "belt:seq", name: "Sequence Belt", version: "1.0.0" };
  const requested = [
    { id: "small", name: "Small Skill", kind: "skill", tokens: 1_000 },
    { id: "medium", name: "Medium Tool", kind: "tool", tokens: 4_000 },
    { id: "large", name: "Large Tool", kind: "tool", tokens: 29_800 },
  ];

  const initial = startWaiting(requested, belt, queue);
  const ok = retry(requested, belt, queue, initial.waitingRequest, ["small"]);
  const fail = retry(requested, belt, queue, initial.waitingRequest, [
    "medium",
  ]);
  assert.equal(ok.plan.status, "go-ahead");
  assert.equal(fail.plan.status, "go-ahead");

  const summary = summarizeRetryOmissionChronology([
    {
      belt,
      originalRequested: requested,
      originalWaitingRequest: initial.waitingRequest,
      attempts: [
        {
          attemptId: "ok-1",
          result: ok,
          evidence: { status: "loaded", loadedIds: ["small"] },
        },
        {
          attemptId: "fail-2",
          result: fail,
          evidence: {
            status: "failed",
            reason: "tool server timed out",
            loadedIds: ["medium"],
          },
        },
      ],
    },
  ]);

  const [history] = summary.histories;
  assert.equal(history.completionAttemptCount, 1);
  assert.deepEqual(
    history.loadedItems.map((i) => i.id),
    ["small"],
  );
  assert.deepEqual(
    history.remainingOmitted.map((i) => i.id),
    ["large", "medium"],
  );
  assert.equal(history.attempts[1].outcome, "failed");
  assert.equal(history.attempts[1].countedAsCompletion, false);
  assert.equal(history.attempts[1].anomalies.length, 1);

  const medium = history.remainingOmitted.find((i) => i.id === "medium");
  assert.equal(medium.lastStatus, "failed");
  assert.ok(medium.reasons.some((r) => r.includes("tool server timed out")));
});

test("distinct items with identical names are tracked independently by id", () => {
  const queue = makeQueue("dupes");
  const belt = { id: "belt:dupes", name: "Duplicate Names", version: "1.0.0" };
  const requested = [
    { id: "search-local", name: "Search", kind: "tool", tokens: 29_800 },
    { id: "search-remote", name: "Search", kind: "tool", tokens: 500 },
  ];

  const initial = startWaiting(requested, belt, queue);
  const smaller = retry(requested, belt, queue, initial.waitingRequest, [
    "search-remote",
  ]);
  assert.equal(smaller.plan.status, "go-ahead");

  const summary = summarizeRetryOmissionChronology([
    {
      belt,
      originalRequested: requested,
      originalWaitingRequest: initial.waitingRequest,
      attempts: [
        {
          attemptId: "only-remote",
          result: smaller,
          evidence: { status: "loaded", loadedIds: ["search-remote"] },
        },
      ],
    },
  ]);

  const [history] = summary.histories;
  assert.equal(history.allOriginalItemsLoaded, false);
  assert.deepEqual(
    history.loadedItems.map((i) => ({
      id: i.id,
      name: i.name,
      duplicateName: i.duplicateName,
    })),
    [{ id: "search-remote", name: "Search", duplicateName: true }],
  );
  assert.deepEqual(
    history.remainingOmitted.map((i) => ({
      id: i.id,
      name: i.name,
      duplicateName: i.duplicateName,
    })),
    [{ id: "search-local", name: "Search", duplicateName: true }],
  );
  assert.match(history.message, /Search \[id: search-remote\]/);
  assert.match(history.message, /Search \[id: search-local\]/);
});

test("separates histories for different belt versions and ignores cross-version retries", () => {
  const queue = makeQueue("ver");
  const v1 = { id: "belt:shared", name: "Shared Belt", version: "1.0.0" };
  const v2 = { id: "belt:shared", name: "Shared Belt", version: "2.0.0" };
  const requestedV1 = [
    { id: "big", name: "Big V1", kind: "tool", tokens: 29_800 },
    { id: "small", name: "Small V1", kind: "skill", tokens: 500 },
  ];
  const requestedV2 = [
    { id: "big", name: "Big V2", kind: "tool", tokens: 29_800 },
    { id: "small", name: "Small V2", kind: "skill", tokens: 600 },
  ];

  const initV1 = startWaiting(requestedV1, v1, queue);
  const initV2 = startWaiting(requestedV2, v2, queue);

  const okV1 = retry(requestedV1, v1, queue, initV1.waitingRequest, ["small"]);
  const okV2 = retry(requestedV2, v2, queue, initV2.waitingRequest, ["small"]);
  const refusedCrossVersion = retry(
    requestedV2,
    v2,
    queue,
    initV1.waitingRequest,
    ["small"],
  );
  assert.equal(refusedCrossVersion.plan.status, "refused");

  const summary = summarizeRetryOmissionChronology([
    {
      belt: v2,
      originalRequested: requestedV2,
      originalWaitingRequest: initV2.waitingRequest,
      attempts: [
        {
          attemptId: "v2-cross-from-v1",
          result: okV1,
          evidence: { status: "loaded", loadedIds: ["small"] },
        },
        {
          attemptId: "v2-refused",
          result: refusedCrossVersion,
          evidence: { status: "loaded", loadedIds: ["small"] },
        },
        {
          attemptId: "v2-not-attempted",
          result: okV2,
          evidence: { status: "not-attempted", reason: "agent stopped early" },
        },
      ],
    },
    {
      belt: v1,
      originalRequested: requestedV1,
      originalWaitingRequest: initV1.waitingRequest,
      attempts: [
        {
          attemptId: "v1-ok",
          result: okV1,
          evidence: { status: "loaded", loadedIds: ["small"] },
        },
      ],
    },
  ]);

  assert.equal(summary.histories.length, 2);
  // Sorted by belt.id then belt.version
  const [h1, h2] = summary.histories;
  assert.equal(h1.belt.version, "1.0.0");
  assert.equal(h2.belt.version, "2.0.0");

  assert.equal(h1.completionAttemptCount, 1);
  assert.deepEqual(
    h1.loadedItems.map((i) => i.id),
    ["small"],
  );

  assert.equal(h2.completionAttemptCount, 0);
  assert.equal(h2.loadedItems.length, 0);
  assert.equal(h2.remainingOmitted.length, 2);
  assert.deepEqual(
    h2.attempts.map((a) => a.outcome),
    ["mismatched-request", "refused", "proposed-only"],
  );
  assert.equal(h2.attempts[0].countedAsCompletion, false);
  assert.equal(h2.attempts[1].countedAsCompletion, false);
  assert.equal(h2.attempts[2].countedAsCompletion, false);

  // Both original waiting requests remain untouched.
  assert.equal(queue.list().length, 2);
  assert.ok(
    queue.list().every((r) => r.status === "waiting" && r.answeredAt === null),
  );
});

test("ignores empty, duplicate, and unproposed loadedIds in evidence", () => {
  const queue = makeQueue("ev");
  const belt = { id: "belt:ev", name: "Evidence Belt", version: "1.0.0" };
  const requested = [
    { id: "big", name: "Big Tool", kind: "tool", tokens: 29_800 },
    { id: "small-a", name: "Small A", kind: "skill", tokens: 500 },
    { id: "small-b", name: "Small B", kind: "skill", tokens: 500 },
  ];

  const initial = startWaiting(requested, belt, queue);
  const subset = retry(requested, belt, queue, initial.waitingRequest, [
    "small-a",
    "small-b",
  ]);
  assert.equal(subset.plan.status, "go-ahead");

  const summary = summarizeRetryOmissionChronology([
    {
      belt,
      originalRequested: requested,
      originalWaitingRequest: initial.waitingRequest,
      attempts: [
        {
          attemptId: "empty-ev",
          result: subset,
          evidence: { status: "loaded", loadedIds: [] },
        },
        {
          attemptId: "partial-ev",
          result: subset,
          evidence: {
            status: "loaded",
            loadedIds: ["small-a", "small-a", "big", "ghost"],
          },
        },
      ],
    },
  ]);

  const [history] = summary.histories;
  assert.equal(history.attempts[0].outcome, "no-items-loaded");
  assert.equal(history.attempts[0].countedAsCompletion, false);

  assert.equal(history.attempts[1].outcome, "partially-loaded");
  assert.equal(history.attempts[1].countedAsCompletion, true);
  assert.deepEqual(history.attempts[1].confirmedLoadedIds, ["small-a"]);
  assert.equal(history.attempts[1].anomalies.length, 3);

  assert.deepEqual(
    history.loadedItems.map((i) => i.id),
    ["small-a"],
  );
  assert.deepEqual(
    history.remainingOmitted.map((i) => i.id),
    ["big", "small-b"],
  );
});
