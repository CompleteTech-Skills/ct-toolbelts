import assert from "node:assert/strict";
import test from "node:test";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";

function traversal(history, requested) {
  let round = 1;
  let current = [];
  for (const event of history) {
    if (round === requested) current.push(event);
    if (event.type === "round-end") {
      if (round === requested) return { status: "completed", events: current };
      round++;
      current = [];
    }
  }
  return round === requested
    ? { status: "unfinished", events: current }
    : { status: "missing" };
}

test("round seeking matches traversal across empty rounds and appended completion", () => {
  const history = [];
  const time = "2026-12-30T12:00:00.000Z";
  const add = (event) =>
    history.push({ ...event, time, round: historyRound(history) });
  const historyRound = (events) =>
    events.reduce(
      (round, event) => round + (event.type === "round-end" ? 1 : 0),
      1,
    );

  for (let round = 1; round <= 40; round++) {
    if (round === 3) {
      add({
        type: "load",
        cause: "automatic",
        item: { kind: "skill", id: "shared" },
      });
      add({ type: "use", item: { kind: "skill", id: "shared" } });
      add({
        type: "load",
        cause: "user",
        item: { kind: "tool", id: "shared" },
      });
      add({ type: "unload", item: { kind: "tool", id: "shared" } });
      add({
        type: "load",
        cause: "automatic",
        item: { kind: "belt", id: "shared" },
      });
    }
    if (round < 40) add({ type: "round-end" });
  }

  const seek = createEventLogRoundSeek(history);
  for (let round = 1; round <= 42; round++) {
    assert.deepEqual(
      seek.getRound(round),
      traversal(history, round),
      `round ${round}`,
    );
  }
  assert.deepEqual(seek.getRound(0), { status: "missing" });
  assert.deepEqual(seek.getRound(1.5), { status: "missing" });

  const before = seek.getRound(40);
  assert.equal(before.status, "unfinished");
  assert.deepEqual(before.events, []);
  seek.append({ type: "round-end", time, round: 40 });
  history.push({ type: "round-end", time, round: 40 });
  for (let round = 1; round <= 42; round++) {
    assert.deepEqual(
      seek.getRound(round),
      traversal(history, round),
      `after append round ${round}`,
    );
  }
});

test("round seek snapshots input and returns independent data", () => {
  const item = { kind: "skill", id: "mutable" };
  const input = [
    {
      type: "load",
      item,
      cause: "user",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T12:00:00.000Z", round: 1 },
  ];
  const seek = createEventLogRoundSeek(input);
  item.id = "changed";
  input[0].cause = "automatic";

  const result = seek.getRound(1);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.events[0], {
    type: "load",
    item: { kind: "skill", id: "mutable" },
    cause: "user",
    time: "2026-12-30T12:00:00.000Z",
    round: 1,
  });
  assert.throws(() => result.events.push({}), TypeError);
  assert.throws(() => {
    result.events[0].item.id = "changed";
  }, TypeError);
  assert.equal(seek.getRound(1).events[0].item.id, "mutable");
});
