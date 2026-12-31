import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  pendingQueueChangeSummaryView,
  summarizePendingQueueChanges,
} from "../packages/picker/src/pending-queue-change-summary.ts";

function request(id, overrides = {}) {
  return {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "load",
    reason: "Needs a decision",
    id,
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

test("compares arrivals, continuing entries and departures by ID regardless of order", () => {
  const alpha = request("alpha");
  const beta = request("beta", {
    itemName: "Other Skill",
    operation: "download",
  });
  const gone = request("gone", { itemName: "Gone Skill", version: "3.0.0" });
  const refused = request("refused", { itemName: "Refused Skill" });
  const approved = request("approved", { itemName: "Approved Skill" });
  const reissued = request("new-id", {
    itemName: "Gone Skill",
    version: "3.0.0",
  });
  const summary = summarizePendingQueueChanges(
    [alpha, beta, gone, refused, approved],
    [
      reissued,
      { ...refused, status: "refused", answeredAt: "2026-12-30T10:01:00.000Z" },
      beta,
      {
        ...approved,
        status: "approved",
        answeredAt: "2026-12-30T10:02:00.000Z",
      },
      alpha,
    ],
  );

  assert.deepEqual(
    summary.newlyWaiting.map((entry) => entry.id),
    ["new-id"],
  );
  assert.deepEqual(
    summary.stillWaiting.map((entry) => entry.id),
    ["beta", "alpha"],
  );
  assert.deepEqual(
    summary.noLongerWaiting.map(({ request: entry, outcome }) => [
      entry.id,
      outcome,
    ]),
    [
      ["gone", "disappeared"],
      ["refused", "refused"],
      ["approved", "approved"],
    ],
  );

  const html = renderNodes(pendingQueueChangeSummaryView(summary).body);
  assert.match(html, /Newly waiting \(1\)/);
  assert.match(html, /Still waiting \(2\)/);
  assert.match(html, /No longer waiting \(3\)/);
  assert.match(html, /refusal recorded/);
  assert.match(html, /approval recorded/);
  assert.match(html, /outcome unknown/);
  assert.match(
    html,
    /Approval · load · Writer Skill \(skill:writer\) · 1\.2\.0/,
  );
  assert.match(html, /value="open-pending-request"/);
  assert.match(html, /name="requestId" value="new-id"/);
  assert.match(html, /name="requestId" value="beta"/);
  assert.match(html, /name="requestId" value="alpha"/);
  assert.doesNotMatch(html, /name="requestId" value="gone"/);
});

test("simultaneous arrivals and departures and empty snapshots have clear counts", () => {
  const before = [request("left-1"), request("left-2")];
  const current = [request("arrival-1"), request("arrival-2")];
  const changed = summarizePendingQueueChanges(before, current);
  assert.deepEqual(
    changed.newlyWaiting.map((entry) => entry.id),
    ["arrival-1", "arrival-2"],
  );
  assert.deepEqual(changed.stillWaiting, []);
  assert.deepEqual(
    changed.noLongerWaiting.map(({ outcome }) => outcome),
    ["disappeared", "disappeared"],
  );

  const emptyBefore = summarizePendingQueueChanges([], []);
  assert.deepEqual(emptyBefore, {
    newlyWaiting: [],
    stillWaiting: [],
    noLongerWaiting: [],
  });
  const emptied = summarizePendingQueueChanges(before, []);
  assert.equal(emptied.noLongerWaiting.length, 2);
  assert.equal(
    summarizePendingQueueChanges([], current).newlyWaiting.length,
    2,
  );
});

test("non-waiting entries are not reported as current pending requests", () => {
  const summary = summarizePendingQueueChanges(
    [],
    [request("already-refused", { status: "refused" })],
  );
  assert.deepEqual(summary.newlyWaiting, []);
  assert.deepEqual(summary.stillWaiting, []);
  assert.deepEqual(summary.noLongerWaiting, []);
});

test("rejects malformed snapshots and ambiguous duplicate IDs", () => {
  assert.throws(() => summarizePendingQueueChanges(null, []), TypeError);
  assert.throws(() => summarizePendingQueueChanges([{}], []), TypeError);
  assert.throws(
    () => summarizePendingQueueChanges([], [request("same"), request("same")]),
    /duplicate request IDs/,
  );
});
