import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  createPendingSelectionReturn,
} from "../packages/picker/src/pending-selection-return.ts";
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
    reason: `Request ${id} needs review`,
    id,
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function makeSnapshotReader(initial) {
  let current = initial.map((entry) => ({ ...entry }));
  return {
    set(entries) {
      current = entries.map((entry) => ({ ...entry }));
    },
    snapshot() {
      return current.map((entry) => ({ ...entry }));
    },
    reader: {
      async list() {
        return current.map((entry) => ({ ...entry }));
      },
    },
  };
}

function requestIds(html) {
  return [...html.matchAll(/name="requestId" value="([^"]+)"/g)]
    .map(([, id]) => id)
    .sort();
}

async function openRequest(controller, id) {
  const result = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [id],
  });
  assert.equal(result.status, "detail");
  assert.equal(result.request.id, id);
  return result;
}

async function returnToList(controller) {
  const result = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(result.status, "list");
  return result;
}

test("detail return and queue delta track identical labels by request identity", async () => {
  const selected = request("selected");
  const unselectedNamesake = request("unselected");
  const laterArrival = request("later-arrival", {
    version: "1.3.0",
    askedAt: "2026-12-30T10:10:00.000Z",
  });
  const fixture = makeSnapshotReader([selected, unselectedNamesake]);
  const controller = createPendingSelectionReturn(fixture.reader);

  const initialList = await controller.open();
  assert.equal(initialList.status, "list");
  assert.deepEqual(requestIds(renderNodes(initialList.view.body)), [
    selected.id,
    unselectedNamesake.id,
  ]);

  const beforeFirstReturn = fixture.snapshot();
  const detail = await openRequest(controller, selected.id);
  assert.match(renderNodes(detail.view.body), /Request ID/);
  assert.equal(detail.request.status, "waiting");

  // A different request with the same visible item name leaves while detail is open.
  fixture.set([selected, laterArrival]);
  const firstReturn = await returnToList(controller);
  const firstReturnHtml = renderNodes(firstReturn.view.body);
  const firstSummary = summarizePendingQueueChanges(
    beforeFirstReturn,
    fixture.snapshot(),
  );
  assert.deepEqual(
    requestIds(firstReturnHtml),
    [laterArrival.id, selected.id].sort(),
  );
  assert.deepEqual(
    firstSummary.stillWaiting.map(({ id }) => id),
    [selected.id],
  );
  assert.deepEqual(
    firstSummary.newlyWaiting.map(({ id }) => id),
    [laterArrival.id],
  );
  assert.deepEqual(
    firstSummary.noLongerWaiting.map(({ request: entry, outcome }) => [
      entry.id,
      outcome,
    ]),
    [[unselectedNamesake.id, "disappeared"]],
  );
  const firstSummaryHtml = renderNodes(
    pendingQueueChangeSummaryView(firstSummary).body,
  );
  assert.deepEqual(
    requestIds(firstSummaryHtml),
    [laterArrival.id, selected.id].sort(),
  );
  assert.match(firstSummaryHtml, /no longer present; outcome unknown/);
  assert.doesNotMatch(firstSummaryHtml, /name="requestId" value="unselected"/);

  // The selected request then disappears. A later request reuses its item label,
  // but gets a distinct ID and is the only newly waiting entry.
  const beforeSecondReturn = fixture.snapshot();
  const secondDetail = await openRequest(controller, selected.id);
  assert.equal(secondDetail.request.id, selected.id);
  fixture.set([
    laterArrival,
    request("replacement", {
      version: "1.4.0",
      askedAt: "2026-12-30T10:20:00.000Z",
    }),
  ]);
  const replacement = fixture.snapshot()[1];
  const secondReturn = await returnToList(controller);
  const secondReturnHtml = renderNodes(secondReturn.view.body);
  const secondSummary = summarizePendingQueueChanges(
    beforeSecondReturn,
    fixture.snapshot(),
  );
  assert.deepEqual(
    requestIds(secondReturnHtml),
    [laterArrival.id, replacement.id].sort(),
  );
  assert.deepEqual(
    secondSummary.stillWaiting.map(({ id }) => id),
    [laterArrival.id],
  );
  assert.deepEqual(
    secondSummary.newlyWaiting.map(({ id }) => id),
    [replacement.id],
  );
  assert.deepEqual(
    secondSummary.noLongerWaiting.map(({ request: entry, outcome }) => [
      entry.id,
      outcome,
    ]),
    [[selected.id, "disappeared"]],
  );
  const secondSummaryHtml = renderNodes(
    pendingQueueChangeSummaryView(secondSummary).body,
  );
  assert.deepEqual(requestIds(secondSummaryHtml), [
    laterArrival.id,
    replacement.id,
  ]);
  assert.match(secondSummaryHtml, /no longer present; outcome unknown/);
  assert.doesNotMatch(secondSummaryHtml, /name="requestId" value="selected"/);

  // Opening and returning only read snapshots; every remaining request is waiting.
  assert.deepEqual(
    fixture
      .snapshot()
      .map(({ id, status, answeredAt }) => [id, status, answeredAt]),
    [
      [laterArrival.id, "waiting", null],
      [replacement.id, "waiting", null],
    ],
  );
});
