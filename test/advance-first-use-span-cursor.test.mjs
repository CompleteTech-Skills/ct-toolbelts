import test from "node:test";
import assert from "node:assert/strict";
import { queryFirstUseActivePeers } from "../packages/core/src/event-first-use-active-peers.ts";

const time = "2026-12-30T12:00:00.000Z";
const itemKey = (item) => `${item.kind}\0${item.id}`;

function replayFirstUses(events) {
  const active = new Map();
  const used = new Set();
  const output = [];

  for (
    let eventPosition = 0;
    eventPosition < events.length;
    eventPosition += 1
  ) {
    const event = events[eventPosition];
    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        active.set(key, {
          item: event.item,
          cause: event.cause,
          loadedAt: eventPosition,
          loadedRound: event.round,
        });
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      active.delete(key);
      used.delete(key);
    } else if (event.type === "use") {
      const targetKey = itemKey(event.item);
      if (!used.has(targetKey)) {
        const target = active.get(targetKey);
        assert.ok(target, "synthetic first use must target an active item");
        const peers = [...active.entries()]
          .filter(([key]) => key !== targetKey)
          .map(([key, peer]) => ({
            ...peer,
            carriedFromPreviousRound: peer.loadedRound < event.round,
            wasUsed: used.has(key),
          }));
        output.push({
          eventPosition,
          item: event.item,
          cause: target.cause,
          loadedAt: target.loadedAt,
          loadedRound: target.loadedRound,
          round: event.round,
          peersUsed: peers
            .filter((peer) => peer.wasUsed)
            .map(({ wasUsed, ...peer }) => peer),
          peersUnused: peers
            .filter((peer) => !peer.wasUsed)
            .map(({ wasUsed, ...peer }) => peer),
        });
      }
      used.add(targetKey);
    }
  }
  return output;
}

function event(type, round, fields = {}) {
  return { type, time, round, ...fields };
}

function load(item, round, cause) {
  return event("load", round, { item, cause });
}

function use(item, round) {
  return event("use", round, { item });
}

function unload(item, round) {
  return event("unload", round, { item });
}

test("cursor matches independent replay through reloads, empty rounds, and shared IDs", () => {
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  const belt = { kind: "belt", id: "peer" };
  const events = [
    load(skill, 1, "user"),
    load(tool, 1, "automatic"),
    load(belt, 1, "user"),
    use(tool, 1),
    unload(belt, 1),
    load(belt, 1, "automatic"),
    use(belt, 1),
    event("round-end", 1),
    event("round-end", 2),
    use(skill, 3),
    unload(tool, 3),
    load(tool, 3, "automatic"),
    use(tool, 3),
  ];

  assert.deepEqual(queryFirstUseActivePeers(events), replayFirstUses(events));
});

test("large narrow histories advance spans once without rescanning from the beginning", () => {
  const peer = { kind: "tool", id: "one-peer" };
  const events = [load(peer, 1, "automatic"), use(peer, 1)];
  const cycles = 1500;
  for (let index = 0; index < cycles; index += 1) {
    const target = { kind: "skill", id: `target-${index}` };
    const cause = index % 2 === 0 ? "user" : "automatic";
    events.push(load(target, 1, cause), use(target, 1), unload(target, 1));
  }
  events.push(event("round-end", 1));
  events.push(event("round-end", 2));
  const last = { kind: "belt", id: "open-round-target" };
  events.push(load(last, 3, "user"), use(last, 3));

  const expected = replayFirstUses(events);
  const originalFind = Array.prototype.find;
  let findPredicateCalls = 0;
  Array.prototype.find = function (predicate, thisArg) {
    return originalFind.call(this, (...args) => {
      findPredicateCalls += 1;
      return predicate.apply(thisArg, args);
    });
  };
  let actual;
  try {
    actual = queryFirstUseActivePeers(events);
  } finally {
    Array.prototype.find = originalFind;
  }

  assert.deepEqual(actual, expected);
  assert.equal(actual.length, cycles + 2);
  assert.equal(findPredicateCalls, 0);
});
