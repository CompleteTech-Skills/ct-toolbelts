import test from "node:test";
import assert from "node:assert/strict";
import { createWaitingOperationPairs } from "../packages/picker/src/waiting-operation-pairs.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const itemId = "skill:writer";
const rows = [
  {
    kind: "approval",
    itemId,
    itemName: "Writer",
    version: "1.0.0",
    operation: "download",
    reason: "Download was refused",
    id: "download-refused",
    askedAt: "2026-12-01T10:00:00.000Z",
    status: "refused",
    answeredAt: "2026-12-01T10:05:00.000Z",
  },
  {
    kind: "approval",
    itemId,
    itemName: "Writer",
    version: "1.0.0",
    operation: "load",
    reason: "Needs a person before loading",
    id: "load-waiting",
    askedAt: "2026-12-02T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  },
  {
    kind: "approval",
    itemId,
    itemName: "Writer",
    version: "2.0.0",
    operation: "download",
    reason: "Check new version",
    id: "download-v2",
    askedAt: "2026-12-03T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  },
  {
    kind: "approval",
    itemId,
    itemName: "Writer",
    version: "1.0.0",
    operation: "load",
    reason: "Repeated load question",
    id: "load-repeated",
    askedAt: "2026-12-04T10:00:00.000Z",
    status: "refused",
    answeredAt: "2026-12-04T10:03:00.000Z",
  },
  {
    kind: "approval",
    itemId: "skill:writer-copy",
    itemName: "Writer",
    version: "1.0.0",
    operation: "load",
    reason: "Same name, different item",
    id: "other-item",
    askedAt: "2026-12-05T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  },
];

test("pairs exact item versions and retains repeated operation entries", async () => {
  const reader = { list: async () => rows };
  const controller = createWaitingOperationPairs(reader);
  const result = await controller.open(itemId);
  assert.equal(result.status, "ready");
  assert.deepEqual(
    result.pairs.map(({ version, downloads, loads }) => [
      version,
      downloads.map(({ id }) => id),
      loads.map(({ id }) => id),
    ]),
    [
      ["1.0.0", ["download-refused"], ["load-waiting", "load-repeated"]],
      ["2.0.0", ["download-v2"], []],
    ],
  );
  assert.deepEqual(
    result.pairs[0].loads.map(({ reason, status }) => [reason, status]),
    [
      ["Needs a person before loading", "waiting"],
      ["Repeated load question", "refused"],
    ],
  );
  const rendered = renderNodes(result.view.body);
  assert.match(rendered, /Refused/);
  assert.match(rendered, /Waiting/);
  assert.match(rendered, /No recorded load question/);
  assert.match(
    rendered,
    /does not mean that operation was approved or refused/,
  );
  assert.match(rendered, /download-refused/);
  assert.match(rendered, /load-waiting/);
  assert.match(rendered, /load-repeated/);
  const otherItem = await controller.open("skill:writer-copy");
  assert.equal(otherItem.pairs.length, 1);
  assert.equal(otherItem.pairs[0].itemName, "Writer");
  assert.equal(otherItem.pairs[0].itemId, "skill:writer-copy");
  assert.equal((rendered.match(/Version/g) ?? []).length, 1);
});

test("opens the selected waiting row and refreshes when selection disappears", async () => {
  let current = [...rows];
  const controller = createWaitingOperationPairs({ list: async () => current });
  await controller.open(itemId);

  const detail = await controller.select({
    action: ["open-pending-request"],
    requestId: ["load-waiting"],
  });
  assert.equal(detail.status, "open");
  assert.equal(detail.request.id, "load-waiting");

  current = current.filter(({ id }) => id !== "load-waiting");
  const refreshed = await controller.select({
    action: ["open-pending-request"],
    requestId: ["load-waiting"],
  });
  assert.equal(refreshed.status, "ready");
  assert.deepEqual(
    refreshed.pairs[0].loads.map(({ id }) => id),
    ["load-repeated"],
  );
});
