import assert from "node:assert/strict";
import test from "node:test";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";

const request = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "load",
  reason: "Loading this version needs approval",
};

const unrelatedRequest = {
  kind: "approval",
  itemId: "skill:editor",
  itemName: "Editor Skill",
  version: "3.4.0",
  operation: "download",
  reason: "The editor needs approval before download",
};

function makeStore({ saved, ids, dates }) {
  return createWaitingRequests({
    ...(saved === undefined ? {} : { saved }),
    newId: () => {
      const id = ids.shift();
      assert.ok(id, "test should provide each deterministic request ID");
      return id;
    },
    now: () => {
      const date = dates.shift();
      assert.ok(date, "test should provide each deterministic date");
      return new Date(date);
    },
  });
}

function snapshotReader(snapshot) {
  return { list: () => snapshot.requests };
}

function select(id) {
  return {
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [id],
  };
}

test("declined requests reissue with fresh IDs across reopen and snapshot restoration", () => {
  const ids = [
    "writer-old",
    "editor-unrelated",
    "writer-reissued",
    "writer-reissued-again",
  ];
  const dates = [
    "2026-12-30T10:00:00.000Z",
    "2026-12-30T10:01:00.000Z",
    "2026-12-30T10:03:00.000Z",
    "2026-12-30T10:03:00.000Z",
    "2026-12-30T10:04:00.000Z",
    "2026-12-30T10:05:00.000Z",
  ];
  const first = makeStore({ ids, dates });
  const declined = first.add(request);
  const unrelated = first.add(unrelatedRequest);
  const oldViewSnapshot = first.snapshot();
  assert.ok(oldViewSnapshot.requests.some(({ id }) => id === declined.id));

  assert.equal(first.answer(declined.id, "no", "person").status, "answered");
  const firstReissue = first.add(request);
  assert.notEqual(firstReissue.id, declined.id);
  assert.equal(firstReissue.id, "writer-reissued");
  assert.equal(firstReissue.askedAt, "2026-12-30T10:03:00.000Z");

  const staleOldSelection = readPendingRequestSelection(
    select(declined.id),
    snapshotReader(first.snapshot()),
  );
  assert.equal(staleOldSelection.status, "refreshed");
  assert.equal(staleOldSelection.reason, "stale-or-missing");
  const refreshedRows = listPendingRequests(snapshotReader(first.snapshot()));
  assert.deepEqual(
    refreshedRows.map(({ id }) => id),
    [unrelated.id, firstReissue.id],
  );
  assert.ok(
    staleOldSelection.view.body.some((node) =>
      JSON.stringify(node).includes(firstReissue.id),
    ),
  );
  assert.equal(
    readPendingRequestSelection(
      select(firstReissue.id),
      snapshotReader(first.snapshot()),
    ).request.id,
    firstReissue.id,
  );

  const cancelled = readPendingRequestSelection(
    { action: [CANCEL_PENDING_REQUESTS_ACTION] },
    snapshotReader(first.snapshot()),
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(cancelled.message, /without answering/i);
  assert.deepEqual(
    first.list().map(({ id, status }) => [id, status]),
    [
      [declined.id, "refused"],
      [unrelated.id, "waiting"],
      [firstReissue.id, "waiting"],
    ],
  );

  // Reopening from a snapshot preserves the unrelated request and the current request.
  const restored = makeStore({ saved: first.snapshot(), ids, dates });
  assert.deepEqual(
    listPendingRequests(snapshotReader(restored.snapshot())).map(
      ({ id }) => id,
    ),
    [unrelated.id, firstReissue.id],
  );
  assert.equal(
    restored.answer(firstReissue.id, "no", "person").status,
    "answered",
  );

  // A second restoration keeps the unrelated row while the same request is asked again.
  const restoredAfterDecline = makeStore({
    saved: restored.snapshot(),
    ids,
    dates,
  });
  const secondReissue = restoredAfterDecline.add(request);
  assert.equal(secondReissue.id, "writer-reissued-again");
  assert.notEqual(secondReissue.id, firstReissue.id);
  assert.equal(secondReissue.askedAt, "2026-12-30T10:05:00.000Z");

  const staleRestoredSelection = readPendingRequestSelection(
    select(firstReissue.id),
    snapshotReader(restoredAfterDecline.snapshot()),
  );
  assert.equal(staleRestoredSelection.status, "refreshed");
  assert.equal(staleRestoredSelection.reason, "stale-or-missing");
  assert.deepEqual(
    listPendingRequests(snapshotReader(restoredAfterDecline.snapshot())).map(
      ({ id }) => id,
    ),
    [unrelated.id, secondReissue.id],
  );

  const explicitlySelected = readPendingRequestSelection(
    select(secondReissue.id),
    snapshotReader(restoredAfterDecline.snapshot()),
  );
  assert.equal(explicitlySelected.status, "open");
  assert.equal(explicitlySelected.request.id, secondReissue.id);
  assert.match(
    agentWaitingMessage(explicitlySelected.request),
    /Writer Skill \(version .*\) is waiting for the user/,
  );
  assert.match(agentWaitingMessage(explicitlySelected.request), /not loaded/i);

  // Snapshots expose waiting rows only; declines remain synthetic in-memory answers.
  assert.deepEqual(
    restoredAfterDecline
      .snapshot()
      .requests.map(({ id, status, answeredAt }) => [id, status, answeredAt]),
    [
      [unrelated.id, "waiting", null],
      [secondReissue.id, "waiting", null],
    ],
  );
});
