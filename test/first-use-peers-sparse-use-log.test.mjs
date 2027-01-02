import assert from "node:assert/strict";
import test from "node:test";
import { queryFirstUseActivePeers } from "../packages/core/src/event-first-use-active-peers.ts";
import { projectRoundOverlapHistory } from "../packages/core/src/event-round-overlap-history.ts";

const time = "2026-12-30T12:00:00.000Z";
const load = (item, round, cause = "user") => ({
  type: "load",
  item,
  cause,
  round,
  time,
});
const use = (item, round) => ({ type: "use", item, round, time });
const unload = (item, round) => ({ type: "unload", item, round, time });
const end = (round) => ({ type: "round-end", round, time });

const skill = { kind: "skill", id: "shared" };
const tool = { kind: "tool", id: "shared" };
const belt = { kind: "belt", id: "peer" };

// On small logs, look up each use in the public spans. The original load
// position identifies a lifetime even after a removal and reload.
function peersFromSpans(events) {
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
      item: event.item,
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

test("every prefix agrees with spans through redundant loads, idle rounds and an open round", () => {
  const events = [
    load(skill, 1),
    load(tool, 1, "automatic"),
    load(belt, 1),
    use(tool, 1),
    load(tool, 1),
    use(tool, 1),
    end(1),
    end(2),
    end(3),
    load(skill, 4, "automatic"),
    use(skill, 4),
    use(belt, 4),
    unload(skill, 4),
    unload(skill, 4),
    load(skill, 4, "automatic"),
    end(4),
    use(tool, 5),
    unload(tool, 5),
    load(tool, 5, "automatic"),
    use(tool, 5),
    use(skill, 5),
  ];
  for (let length = 0; length <= events.length; length++) {
    const prefix = events.slice(0, length);
    assert.deepEqual(queryFirstUseActivePeers(prefix), peersFromSpans(prefix));
  }
});

function readOnce(record) {
  const seen = new Set();
  return new Proxy(record, {
    get(target, key) {
      if (key !== "length") {
        assert.ok(!seen.has(key), `read ${String(key)} twice`);
        seen.add(key);
      }
      const value = target[key];
      return value && typeof value === "object" ? readOnce(value) : value;
    },
  });
}

test("both projections read each event and its fields once and keep frozen copies", () => {
  const events = [
    load(tool, 1, "automatic"),
    load(skill, 1),
    end(1),
    use(skill, 2),
    unload(skill, 2),
  ];
  const expected = peersFromSpans(events);
  assert.deepEqual(
    projectRoundOverlapHistory(readOnce(events)),
    projectRoundOverlapHistory(events),
  );
  const rows = queryFirstUseActivePeers(readOnce(events));
  assert.deepEqual(rows, expected);
  const [row] = rows;
  const [peer] = row.peersUnused;
  for (const value of [
    rows,
    row,
    row.item,
    row.peersUsed,
    row.peersUnused,
    peer,
    peer.item,
  ]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.notEqual(row.item, skill);
  assert.notEqual(peer.item, tool);
});

test("a bad event after a first use rejects the whole log in both projections", () => {
  const prefix = [load(skill, 1), use(skill, 1), end(1), unload(skill, 2)];
  for (const bad of [
    use(skill, 2),
    end(3),
    load(tool, 2, "unknown"),
    load({ ...tool, id: "" }, 2),
    { ...end(2), time: "invalid" },
    { ...end(2), extra: true },
    null,
  ]) {
    for (const project of [
      queryFirstUseActivePeers,
      projectRoundOverlapHistory,
    ]) {
      assert.throws(() => project([...prefix, bad]), {
        name: "TypeError",
        message: "Invalid session event",
      });
    }
  }
});

function queryWithinBudget(events, expectedPeers) {
  // Count Map iteration work, including intermediate snapshots. Stop early
  // on regression so a quadratic span history cannot exhaust the test heap.
  const iterator = Object.getPrototypeOf(new Map().values());
  const next = iterator.next;
  let visits = 0;
  let rows;
  try {
    iterator.next = function () {
      const step = next.call(this);
      if (!step.done && ++visits > events.length + expectedPeers) {
        assert.fail("active entries visited exceed events plus returned peers");
      }
      return step;
    };
    rows = queryFirstUseActivePeers(events);
  } finally {
    iterator.next = next;
  }

  assert.equal(
    visits,
    expectedPeers + rows.length,
    "one visit per peer and target",
  );
  return rows;
}

test("thousands of loads before a single use need work bounded by events plus peers", () => {
  const items = Array.from({ length: 8192 }, (_, index) => ({
    kind: "tool",
    id: `tool-${index}`,
  }));
  const events = items.map((item) => load(item, 1));
  events.push(end(1), end(2));
  const firstUse = events.length;
  events.push(use(items[0], 3));
  for (const item of items) events.push(unload(item, 3));

  const expectedPeers = items.length - 1;
  const rows = queryWithinBudget(events, expectedPeers);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eventPosition, firstUse);
  assert.deepEqual(rows[0].peersUsed, []);
  assert.equal(rows[0].peersUnused.length, expectedPeers);
  for (const [index, peer] of rows[0].peersUnused.entries()) {
    assert.deepEqual(peer.item, items[index + 1]);
    assert.equal(peer.loadedAt, index + 1);
    assert.equal(peer.carriedFromPreviousRound, true);
  }

  // Duplicate uses must not trigger more scans while the inventory is wide.
  const repeated = events.slice(0, firstUse + 1);
  for (let i = 0; i < 32; i++) repeated.push(use(items[0], 3));
  assert.deepEqual(queryWithinBudget(repeated, expectedPeers), rows);
});
