import test from "node:test";
import assert from "node:assert/strict";
import { projectEventRoundOrderLoss } from "../packages/core/src/event-round-order-loss.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = { kind: "skill", id: "same" };
const tool = { kind: "tool", id: "same" };
const event = (type, round, extra = {}) => ({ type, round, time, ...extra });

function reconcile(events) {
  const detail = projectEventRoundOrderLoss(events);
  const grouped = projectRoundActivity(events);
  assert.deepEqual(
    detail.map(({ round, completed, events: entries }) => ({
      round,
      completed,
      userLoads: entries
        .filter((entry) => entry.type === "load" && entry.cause === "user")
        .map((entry) => entry.item),
      automaticLoads: entries
        .filter((entry) => entry.type === "load" && entry.cause === "automatic")
        .map((entry) => entry.item),
      unloads: entries
        .filter((entry) => entry.type === "unload")
        .map((entry) => entry.item),
      firstUses: entries
        .filter((entry) => entry.type === "use")
        .map((entry) => entry.item),
    })),
    grouped,
  );
  return detail;
}

test("keeps unload and reload order when grouped activity is identical", () => {
  const a = [
    event("load", 1, { item: skill, cause: "user" }),
    event("unload", 1, { item: skill }),
    event("load", 1, { item: skill, cause: "automatic" }),
    event("use", 1, { item: skill }),
  ];
  const b = [
    event("load", 1, { item: skill, cause: "user" }),
    event("load", 1, { item: skill, cause: "automatic" }),
    event("unload", 1, { item: skill }),
    event("use", 1, { item: skill }),
  ];
  assert.deepEqual(projectRoundActivity(a), projectRoundActivity(b));
  const detailA = reconcile(a);
  const detailB = reconcile(b);
  assert.deepEqual(
    detailA[0].events.map(({ position, type }) => [position, type]),
    [
      [0, "load"],
      [1, "unload"],
      [2, "load"],
      [3, "use"],
    ],
  );
  assert.deepEqual(
    detailB[0].events.map(({ position, type }) => [position, type]),
    [
      [0, "load"],
      [1, "load"],
      [2, "unload"],
      [3, "use"],
    ],
  );
  assert.equal(detailA[0].events[2].cause, "automatic");
  assert.notDeepEqual(detailA, detailB);
});

test("retains repeated refs, automatic loads, kind identity, completion and an open tail", () => {
  const events = [
    event("load", 1, { item: skill, cause: "automatic" }),
    event("load", 1, { item: tool, cause: "user" }),
    event("use", 1, { item: skill }),
    event("use", 1, { item: tool }),
    event("load", 1, { item: skill, cause: "automatic" }),
    event("round-end", 1),
    event("round-end", 2),
    event("load", 3, { item: tool, cause: "automatic" }),
  ];
  const detail = reconcile(events);
  assert.deepEqual(
    detail.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assert.deepEqual(detail[0].events.map(({ item }) => item).filter(Boolean), [
    skill,
    tool,
    skill,
    tool,
    skill,
  ]);
  assert.deepEqual(
    detail[0].events.map(({ position }) => position),
    [0, 1, 2, 3, 4, 5],
  );
  assert.equal(detail[0].events[0].item.kind, "skill");
  assert.equal(detail[0].events[1].item.kind, "tool");
  assert.deepEqual(detail[2].events, [
    { position: 7, type: "load", item: tool, cause: "automatic" },
  ]);
});

test("keeps an empty finished round and does not invent prior activity", () => {
  const detail = reconcile([event("round-end", 1)]);
  assert.deepEqual(detail, [
    { round: 1, completed: true, events: [{ position: 0, type: "round-end" }] },
    { round: 2, completed: false, events: [] },
  ]);
  assert.deepEqual(reconcile([]), [{ round: 1, completed: false, events: [] }]);
});
