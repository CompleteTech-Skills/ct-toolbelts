import assert from "node:assert/strict";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";

const time = "2026-12-30T12:00:00.000Z";

function event(type, round, item, cause) {
  if (type === "round-end") return { type, time, round };
  return {
    type,
    item: { kind: item.kind, id: item.id },
    ...(type === "load" ? { cause } : {}),
    time,
    round,
  };
}

function scan(history, item, fromRound, direction, filter) {
  const groups = new Map();
  for (const entry of history) {
    const round = groups.get(entry.round) ?? { events: [], completed: false };
    if (entry.type === "round-end") round.completed = true;
    else if (entry.item.kind === item.kind && entry.item.id === item.id) {
      const selected =
        !filter ||
        (filter.action === "load" &&
          entry.type === "load" &&
          (!filter.cause || entry.cause === filter.cause)) ||
        (filter.action === "first-use" && entry.type === "use") ||
        (filter.action === "unload" && entry.type === "unload");
      if (selected) round.events.push(entry);
    }
    groups.set(entry.round, round);
  }
  const rounds = [...groups.keys()].sort((a, b) => a - b);
  if (direction === "previous") rounds.reverse();
  for (const candidate of rounds) {
    if (
      direction === "previous" ? candidate >= fromRound : candidate <= fromRound
    )
      continue;
    const found = groups.get(candidate);
    if (found.events.length)
      return {
        status: found.completed ? "completed" : "unfinished",
        round: candidate,
        events: found.events,
      };
  }
  return { status: "missing" };
}

test("indexed item round seeks match a scan through appends and reopened history", () => {
  const target = { kind: "skill", id: "same" };
  const history = [
    event("round-end", 1),
    event("load", 2, target, "user"),
    event("use", 2, target),
    event("unload", 2, target),
    event("load", 2, { kind: "tool", id: "same" }, "automatic"),
    event("round-end", 2),
    event("load", 3, target, "automatic"),
    event("use", 3, target),
    event("load", 3, target, "user"),
    event("unload", 3, target),
    event("round-end", 3),
    event("load", 4, target, "automatic"),
  ];
  let seek = createEventItemRoundSeek(history);
  const filters = [
    undefined,
    { action: "load" },
    { action: "load", cause: "automatic" },
    { action: "first-use" },
    { action: "unload" },
  ];

  for (const filter of filters) {
    for (const direction of ["previous", "next"]) {
      for (let round = 0; round <= 5; round++) {
        assert.deepEqual(
          seek[direction](target, round, filter),
          scan(history, target, round, direction, filter),
          `${direction} from ${round} with ${JSON.stringify(filter)}`,
        );
      }
    }
  }

  const snapshot = seek.previous(target, 5);
  assert.deepEqual(snapshot, {
    status: "unfinished",
    round: 4,
    events: [history.at(-1)],
  });
  for (const appended of [
    event("use", 4, target),
    event("unload", 4, target),
    event("round-end", 4),
  ]) {
    seek.append(appended);
    history.push(appended);
    for (const filter of filters) {
      for (const direction of ["previous", "next"]) {
        for (let round = 0; round <= 5; round++) {
          assert.deepEqual(
            seek[direction](target, round, filter),
            scan(history, target, round, direction, filter),
          );
        }
      }
    }
  }

  seek = createEventItemRoundSeek(history);
  for (const filter of filters) {
    for (const direction of ["previous", "next"]) {
      for (let round = 0; round <= 5; round++) {
        assert.deepEqual(
          seek[direction](target, round, filter),
          scan(history, target, round, direction, filter),
        );
      }
    }
  }
});

test("round matches preserve event order and snapshots are read-only", () => {
  const item = { kind: "tool", id: "ordered" };
  const history = [
    event("load", 1, item, "user"),
    event("use", 1, item),
    event("unload", 1, item),
  ];
  const seek = createEventItemRoundSeek(history);
  const result = seek.next(item, 0);
  assert.deepEqual(
    result.events.map(({ type }) => type),
    ["load", "use", "unload"],
  );
  assert.throws(() => result.events.push({}), TypeError);
  assert.throws(() => {
    result.events[0].item.id = "changed";
  }, TypeError);
  assert.deepEqual(seek.next({ kind: "belt", id: "ordered" }, 0), {
    status: "missing",
  });
});
