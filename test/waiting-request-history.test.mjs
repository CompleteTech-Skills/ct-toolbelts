import test from "node:test";
import assert from "node:assert/strict";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createWaitingRequestHistory } from "../packages/picker/src/waiting-request-history.ts";

test("history preserves repeated requests, timestamp ties, and live refusals", async () => {
  let now = new Date("2026-12-30T10:00:00.000Z");
  let nextId = 0;
  const queue = createWaitingRequests({
    now: () => new Date(now),
    newId: () => `request-${++nextId}`,
  });
  const base = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    operation: "load",
    version: "1.0.0",
    reason: "Needs approval before loading",
  };
  const first = queue.add(base);
  const otherVersion = queue.add({
    ...base,
    version: "2.0.0",
    operation: "download",
    reason: "New version download",
  });
  assert.equal(first.askedAt, otherVersion.askedAt);
  assert.deepEqual(queue.answer(first.id, "no", "person"), {
    status: "answered",
  });
  now = new Date("2036-12-30T10:00:00.000Z");
  const repeated = queue.add({ ...base, reason: "Asked again after refusal" });

  const history = createWaitingRequestHistory({
    list: async () => queue.list(),
  });
  const opened = await history.open(base.itemId);
  assert.equal(opened.status, "ready");
  assert.deepEqual(
    opened.requests.map((request) => request.id),
    [first.id, otherVersion.id, repeated.id],
  );
  assert.deepEqual(
    opened.requests.map((request) => request.status),
    ["refused", "waiting", "waiting"],
  );
  assert.match(renderNodes(opened.view.body), /Resolved: refused/);
  assert.match(renderNodes(opened.view.body), /Pending/);
  assert.match(
    renderNodes(opened.view.body),
    /Elapsed time does not answer a request/,
  );

  const tieHistory = opened.requests.slice(0, 2);
  assert.deepEqual(
    tieHistory.map((request) => request.id),
    [first.id, otherVersion.id],
  );
  assert.deepEqual(queue.answer(otherVersion.id, "no", "person"), {
    status: "answered",
  });
  const refreshed = await history.select({
    action: ["open-pending-request"],
    requestId: [otherVersion.id],
  });
  assert.equal(refreshed.status, "ready");
  assert.equal(
    refreshed.requests.find((request) => request.id === otherVersion.id).status,
    "refused",
  );
  assert.equal(
    refreshed.requests.find((request) => request.id === repeated.id).status,
    "waiting",
  );

  const exact = await history.select({
    action: ["open-pending-request"],
    requestId: [repeated.id],
  });
  assert.equal(exact.status, "open");
  assert.equal(exact.request.id, repeated.id);
  assert.equal(exact.request.version, "1.0.0");
});
