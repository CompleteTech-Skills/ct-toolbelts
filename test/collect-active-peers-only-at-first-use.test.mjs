import assert from "node:assert/strict";
import test from "node:test";
import { queryFirstUseActivePeers } from "../packages/core/src/event-first-use-active-peers.ts";
import { projectRoundOverlapHistory } from "../packages/core/src/event-round-overlap-history.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = { kind: "skill", id: "shared" };
const tool = { kind: "tool", id: "shared" };
const belt = { kind: "belt", id: "shared" };

const load = (item, round = 1, cause = "user") => ({
  type: "load",
  item,
  cause,
  time,
  round,
});
const use = (item, round = 1) => ({ type: "use", item, time, round });
const unload = (item, round = 1) => ({ type: "unload", item, time, round });
const end = (round) => ({ type: "round-end", time, round });

// For small logs, look up the covering span and identify lifetimes by load position.
function fromHistory(events) {
  const { rounds, openRound } = projectRoundOverlapHistory(events);
  const spans = rounds
    .flatMap((round) => round.spans)
    .concat(openRound?.spans ?? []);
  const used = new Set();
  const rows = [];
  for (const [eventPosition, event] of events.entries()) {
    if (event.type !== "use") continue;
    const { active } = spans.find(
      (span) =>
        span.startPosition <= eventPosition && eventPosition < span.endPosition,
    );
    const target = active.find(
      ({ item }) => item.kind === event.item.kind && item.id === event.item.id,
    );
    if (used.has(target.loadedAt)) continue;
    const peers = active.filter((peer) => peer !== target);
    rows.push({
      eventPosition,
      item: target.item,
      cause: target.cause,
      loadedAt: target.loadedAt,
      loadedRound: target.loadedRound,
      round: event.round,
      peersUsed: peers.filter((peer) => used.has(peer.loadedAt)),
      peersUnused: peers.filter((peer) => !used.has(peer.loadedAt)),
    });
    used.add(target.loadedAt);
  }
  return rows;
}

test("matches the full projection across redundant loads, empty rounds and reloads", () => {
  const events = [
    load(skill),
    load(tool, 1, "automatic"),
    load(belt),
    load(skill, 1, "automatic"),
    use(tool),
    load(tool),
    use(tool),
    end(1),
    end(2),
    use(skill, 3),
    unload(tool, 3),
    unload(tool, 3),
    load(tool, 3),
    use(belt, 3),
    use(tool, 3),
    end(3),
    unload(skill, 4),
    load(skill, 4, "automatic"),
    use(skill, 4),
  ];
  // Include closed and open rounds, including prefixes with no uses.
  for (let length = 0; length <= events.length; length++) {
    const prefix = events.slice(0, length);
    assert.deepEqual(queryFirstUseActivePeers(prefix), fromHistory(prefix));
  }
  const rows = queryFirstUseActivePeers(events);
  assert.deepEqual(
    rows.map((row) => [row.eventPosition, row.loadedAt, row.cause]),
    [
      [4, 1, "automatic"],
      [9, 0, "user"],
      [13, 2, "user"],
      [14, 12, "user"],
      [18, 17, "automatic"],
    ],
  );
  assert.equal(rows[1].peersUsed[0].carriedFromPreviousRound, true);
  assert.equal(rows[2].peersUnused[0].carriedFromPreviousRound, false);
  assert.deepEqual(
    rows[4].peersUsed.map((peer) => peer.loadedAt),
    [2, 12],
  );
});

test("both projections reject malformed records and invalid sequences, even after a first use", () => {
  const invalid = [
    null,
    Array(1),
    [use(skill)],
    [load(tool), use(skill)],
    [load(skill), use(skill), unload(skill), use(skill)],
    [load(skill), use(skill), end(1), use(skill, 3)],
    [end(1), end(1)],
    [load(skill), load(skill, 1, "unknown")],
    [{ ...load(tool), time: "invalid" }],
    [load({ ...skill, id: "two words" })],
    [load({ ...skill, extra: true })],
    [load(skill), use(skill), { ...use(skill), text: "extra" }],
  ];
  for (const events of invalid) {
    for (const project of [
      queryFirstUseActivePeers,
      projectRoundOverlapHistory,
    ]) {
      assert.throws(() => project(events), {
        name: "TypeError",
        message: "Invalid session event",
      });
    }
  }
});

function readOnce(value) {
  if (typeof value !== "object") return value;
  const copy = Array.isArray(value) ? [] : {};
  for (const [key, field] of Object.entries(value)) {
    const nested = readOnce(field);
    let read = false;
    Object.defineProperty(copy, key, {
      enumerable: true,
      get() {
        assert.equal(read, false, `read ${key} twice`);
        read = true;
        return nested;
      },
    });
  }
  return copy;
}

test("each traversal reads each position and metadata field only once", () => {
  const events = [
    load(skill),
    load(tool, 1, "automatic"),
    end(1),
    use(tool, 2),
    unload(skill, 2),
  ];
  for (const project of [
    queryFirstUseActivePeers,
    projectRoundOverlapHistory,
  ]) {
    assert.deepEqual(project(readOnce(events)), project(events));
  }
});

function assertFrozen(value) {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value));
  for (const field of Object.values(value)) assertFrozen(field);
}

test("targets and peers remain frozen and detached from caller-owned metadata", () => {
  const events = structuredClone([
    load(skill),
    load(tool),
    load(belt),
    use(skill),
    use(tool),
  ]);
  const original = structuredClone(events);
  const rows = queryFirstUseActivePeers(events);
  assert.deepEqual(events, original);
  assertFrozen(rows);
  for (const event of events) event.item.id = "changed";
  events[0].cause = "automatic";
  events.length = 0;
  assert.deepEqual(rows, fromHistory(original));
});

// Bound frozen overlap entries so a regression fails before allocating a quadratic history.
function queryWithPeerLimit(events, limit) {
  const freeze = Object.freeze;
  let entries = 0;
  Object.freeze = (value) => {
    if (Object.hasOwn(value, "carriedFromPreviousRound") && ++entries > limit) {
      assert.fail("created extra overlap entries");
    }
    return freeze(value);
  };
  try {
    return queryFirstUseActivePeers(events);
  } finally {
    Object.freeze = freeze;
  }
}

test("a long load-only log needs no overlap entries", () => {
  const events = Array.from({ length: 10_000 }, (_, i) =>
    load({ kind: "tool", id: `item-${i}` }),
  );
  assert.deepEqual(queryWithPeerLimit(events, 0), []);
});

test("one late first use collects a single ordered set of carried peers", () => {
  const loads = Array.from({ length: 10_000 }, (_, i) =>
    load({ kind: "tool", id: `item-${i}` }),
  );
  const target = loads[5000].item;
  const events = [...loads, end(1), end(2), use(target, 3)];
  const rows = queryWithPeerLimit(events, loads.length);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.eventPosition, loads.length + 2);
  assert.equal(row.loadedAt, 5000);
  assert.deepEqual(row.peersUsed, []);
  assert.deepEqual(
    row.peersUnused.map((peer) => peer.loadedAt),
    loads.map((_, i) => i).filter((i) => i !== row.loadedAt),
  );
  assert.ok(row.peersUnused.every((peer) => peer.carriedFromPreviousRound));
});

test("repeated uses of the same load skip peer collection", () => {
  const events = [
    load(skill),
    load(tool),
    use(tool),
    end(1),
    load(tool, 2, "automatic"),
    use(tool, 2),
    use(tool, 2),
  ];
  assert.deepEqual(queryWithPeerLimit(events, 2), fromHistory(events));
});
