import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { readPendingRequestSelection } from "../packages/picker/src/pending-request-review.ts";
import { summarizePendingRequestWaits } from "../packages/picker/src/pending-request-wait-duration.ts";

function request(id, operation, askedAt, overrides = {}) {
  return {
    kind: "approval",
    itemId: `skill:${id}`,
    itemName: id,
    version: "1.0.0",
    operation,
    reason: "Needs review",
    id,
    askedAt,
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

test("reports elapsed waits across midnight and a long absence, preserving timestamps", () => {
  const summary = summarizePendingRequestWaits(
    [
      request("overnight", "download", "2026-12-30T23:30:00.000Z"),
      request("long", "load", "2026-12-01T00:00:00.000Z"),
    ],
    "2026-12-31T01:00:00.000Z",
  );

  assert.deepEqual(
    summary.requests.map(({ id, askedAt, elapsedMs, timeStatus }) => [
      id,
      askedAt,
      elapsedMs,
      timeStatus,
    ]),
    [
      ["overnight", "2026-12-30T23:30:00.000Z", 5_400_000, "available"],
      ["long", "2026-12-01T00:00:00.000Z", 2_595_600_000, "available"],
    ],
  );
  assert.equal(summary.oldestByOperation.download.requestId, "overnight");
  assert.equal(summary.oldestByOperation.load.requestId, "long");
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.requests), true);
});

test("compares offset timestamps by instant and resolves simultaneous requests deterministically", () => {
  const summary = summarizePendingRequestWaits(
    [
      request("z-download", "download", "2026-12-31T01:00:00+01:00"),
      request("a-download", "download", "2026-12-31T00:00:00Z", {
        version: "2.0.0",
      }),
      request("load", "load", "2026-12-31T00:00:00Z"),
    ],
    "2026-12-31T02:00:00Z",
  );

  assert.equal(summary.oldestByOperation.download.requestId, "a-download");
  assert.equal(
    summary.oldestByOperation.download.askedAt,
    "2026-12-31T00:00:00Z",
  );
  assert.equal(summary.oldestByOperation.download.elapsedMs, 7_200_000);
  assert.equal(summary.oldestByOperation.load.requestId, "load");
  assert.equal(summary.requests[0].askedAt, "2026-12-31T01:00:00+01:00");
});

test("marks future and unavailable times without negative durations", () => {
  const summary = summarizePendingRequestWaits(
    [
      request("future", "download", "2027-01-01T00:00:00Z"),
      request("unknown", "load", "not-a-time"),
    ],
    "2026-12-31T23:00:00Z",
  );

  assert.deepEqual(
    summary.requests.map(({ id, elapsedMs, timeStatus }) => [
      id,
      elapsedMs,
      timeStatus,
    ]),
    [
      ["future", null, "future"],
      ["unknown", null, "unavailable"],
    ],
  );
  assert.equal(summary.oldestByOperation.download, null);
  assert.equal(summary.oldestByOperation.load, null);
});

test("ignores answered older requests and keeps navigation on the original waiting request", () => {
  let now = new Date("2026-12-31T12:00:00Z");
  const queue = createWaitingRequests({
    now: () => now,
    newId: (() => {
      let id = 0;
      return () => `request-${++id}`;
    })(),
  });
  const older = queue.add({
    kind: "approval",
    itemId: "skill:older",
    itemName: "Older",
    version: "1.0.0",
    operation: "download",
    reason: "Needs review",
  });
  now = new Date("2026-12-31T12:01:00Z");
  const current = queue.add({
    kind: "approval",
    itemId: "skill:current",
    itemName: "Current",
    version: "2.0.0",
    operation: "download",
    reason: "Needs review",
  });
  now = new Date("2026-12-31T12:02:00Z");
  assert.deepEqual(queue.answer(older.id, "yes", "person"), {
    status: "answered",
  });

  const before = queue.list();
  const summary = summarizePendingRequestWaits(
    queue.list(),
    "2026-12-31T12:10:00Z",
  );
  assert.equal(summary.oldestByOperation.download.requestId, current.id);
  assert.equal(summary.requests.length, 1);
  const selection = readPendingRequestSelection(
    { action: ["open-pending-request"], requestId: [current.id] },
    queue,
  );
  assert.equal(selection.status, "open");
  assert.equal(selection.request.id, current.id);
  assert.deepEqual(queue.list(), before);
});

test("returns an empty summary for an empty queue", () => {
  assert.deepEqual(summarizePendingRequestWaits([], "2026-12-31T00:00:00Z"), {
    referenceAt: "2026-12-31T00:00:00Z",
    requests: [],
    oldestByOperation: { download: null, load: null },
  });
});
