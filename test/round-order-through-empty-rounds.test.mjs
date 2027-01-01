import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { projectEventRoundOrderLoss } from "../packages/core/src/event-round-order-loss.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const skill = Object.freeze({ kind: "skill", id: "shared-id" });
const tool = Object.freeze({ kind: "tool", id: "shared-id" });

function createMemoryEventFiles() {
  const dirs = new Set();
  const data = new Map();
  const locks = new Map();
  return {
    async mkdir(path) {
      dirs.add(path);
    },
    async read(path) {
      return data.get(path) ?? null;
    },
    async append(path, text) {
      data.set(path, (data.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = data.get(path);
      if (current === undefined) throw new Error("Missing file");
      const bytes = Buffer.from(current, "utf8").subarray(0, byteLength);
      data.set(path, bytes.toString("utf8"));
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolveLock) => {
        release = resolveLock;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function createFakeClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

function assertNoConversationFields(events) {
  for (const event of events) {
    const allowed =
      event.type === "round-end"
        ? ["type", "time", "round"]
        : event.type === "load"
          ? ["type", "item", "cause", "time", "round"]
          : ["type", "item", "time", "round"];
    assert.deepEqual(Object.keys(event).sort(), allowed.sort());
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

function assertOrderMatchesStoredAndGrouped(events) {
  const ordered = projectEventRoundOrderLoss(events);
  const grouped = projectRoundActivity(events);

  // Ordered projection flattens back to the exact stored sequence and positions.
  const flattened = ordered.flatMap((round) =>
    round.events.map((entry) => ({ round: round.round, ...entry })),
  );
  assert.equal(flattened.length, events.length);
  flattened.forEach((entry, index) => {
    const stored = events[index];
    assert.equal(entry.position, index);
    assert.equal(entry.round, stored.round);
    assert.equal(entry.type, stored.type);
    if (stored.type === "load") {
      assert.deepEqual(entry.item, stored.item);
      assert.equal(entry.cause, stored.cause);
    } else if (stored.type === "unload" || stored.type === "use") {
      assert.deepEqual(entry.item, stored.item);
    }
  });

  // Ordered projection collapses to the exact grouped round view.
  assert.deepEqual(
    ordered.map(({ round, completed, events: entries }) => ({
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

  return { ordered, grouped };
}

test("preserves event order across empty rounds when grouped totals match", async () => {
  const root = resolve("synthetic-round-order-empty-rounds");
  const files = createMemoryEventFiles();
  const nowA = createFakeClock();
  const nowB = createFakeClock();

  const reopenA = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-session-a",
      files,
      now: nowA,
    });
  const reopenB = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-session-b",
      files,
      now: nowB,
    });

  // Round definitions: rounds 2, 3, and 5 are empty completed rounds separating
  // identical-looking groups in rounds 1, 4, and 6.
  const roundsA = [
    // Round 1: mix user and automatic loads while reusing ID across skill and tool.
    [
      { type: "load", item: skill, cause: "user" },
      { type: "load", item: tool, cause: "automatic" },
    ],
    // Round 2: empty
    [],
    // Round 3: empty
    [],
    // Round 4: first use before unload for both kinds.
    [
      { type: "use", item: skill },
      { type: "unload", item: skill },
      { type: "use", item: tool },
      { type: "unload", item: tool },
      { type: "load", item: skill, cause: "automatic" },
      { type: "load", item: tool, cause: "user" },
    ],
    // Round 5: empty
    [],
    // Round 6: repeat-use attempt (ignored), then unload and reload with swapped causes.
    [
      { type: "use", item: skill },
      { type: "unload", item: skill },
      { type: "load", item: skill, cause: "user" },
      { type: "unload", item: tool },
      { type: "load", item: tool, cause: "automatic" },
    ],
  ];

  const roundsB = [
    // Round 1: identical to session A.
    [
      { type: "load", item: skill, cause: "user" },
      { type: "load", item: tool, cause: "automatic" },
    ],
    // Round 2: empty
    [],
    // Round 3: empty
    [],
    // Round 4: unload and reload before first use, same grouped totals as session A.
    [
      { type: "unload", item: skill },
      { type: "load", item: skill, cause: "automatic" },
      { type: "use", item: skill },
      { type: "unload", item: tool },
      { type: "load", item: tool, cause: "user" },
      { type: "use", item: tool },
    ],
    // Round 5: empty
    [],
    // Round 6: identical to session A.
    [
      { type: "use", item: skill },
      { type: "unload", item: skill },
      { type: "load", item: skill, cause: "user" },
      { type: "unload", item: tool },
      { type: "load", item: tool, cause: "automatic" },
    ],
  ];

  let sessionA = await reopenA();
  let sessionB = await reopenB();

  // Record and verify each round boundary by reopening both logs.
  for (let index = 0; index < roundsA.length; index++) {
    const roundNumber = index + 1;
    for (const input of roundsA[index]) {
      const result = await sessionA.record(input);
      if (roundNumber === 6 && input.type === "use") {
        assert.equal(result, null);
      }
    }
    await sessionA.record({ type: "round-end" });

    for (const input of roundsB[index]) {
      const result = await sessionB.record(input);
      if (roundNumber === 6 && input.type === "use") {
        assert.equal(result, null);
      }
    }
    await sessionB.record({ type: "round-end" });

    // Reopen at every round boundary and compare ordered vs stored vs grouped.
    sessionA = await reopenA();
    sessionB = await reopenB();

    const eventsA = structuredClone(sessionA.list());
    const eventsB = structuredClone(sessionB.list());
    assertNoConversationFields(eventsA);
    assertNoConversationFields(eventsB);

    const viewA = assertOrderMatchesStoredAndGrouped(eventsA);
    const viewB = assertOrderMatchesStoredAndGrouped(eventsB);

    // Grouped views remain identical across every boundary.
    assert.deepEqual(viewA.grouped, viewB.grouped);

    // Empty rounds remain identifiable as completed round-end-only entries.
    for (const emptyRound of [2, 3, 5]) {
      if (roundNumber >= emptyRound) {
        const entryA = viewA.ordered.find((r) => r.round === emptyRound);
        const entryB = viewB.ordered.find((r) => r.round === emptyRound);
        assert.equal(entryA.completed, true);
        assert.equal(entryB.completed, true);
        assert.equal(entryA.events.length, 1);
        assert.equal(entryB.events.length, 1);
        assert.equal(entryA.events[0].type, "round-end");
        assert.equal(entryB.events[0].type, "round-end");
      }
    }

    // Open tail round exists with no events yet.
    const tailA = viewA.ordered.at(-1);
    const tailB = viewB.ordered.at(-1);
    assert.deepEqual(tailA, {
      round: roundNumber + 1,
      completed: false,
      events: [],
    });
    assert.deepEqual(tailB, {
      round: roundNumber + 1,
      completed: false,
      events: [],
    });

    // No first use migrates to another round.
    const useRoundsA = viewA.ordered
      .filter((r) => r.events.some((e) => e.type === "use"))
      .map((r) => r.round);
    const useRoundsB = viewB.ordered
      .filter((r) => r.events.some((e) => e.type === "use"))
      .map((r) => r.round);
    const expectedUseRounds = roundNumber >= 4 ? [4] : [];
    assert.deepEqual(useRoundsA, expectedUseRounds);
    assert.deepEqual(useRoundsB, expectedUseRounds);
  }

  const finalA = assertOrderMatchesStoredAndGrouped(sessionA.list());
  const finalB = assertOrderMatchesStoredAndGrouped(sessionB.list());

  // Grouped totals are identical, while ordered projections differ in round 4.
  assert.deepEqual(finalA.grouped, finalB.grouped);
  assert.notDeepEqual(finalA.ordered, finalB.ordered);
  assert.deepEqual(finalA.ordered[0], finalB.ordered[0]);
  assert.deepEqual(finalA.ordered[1], finalB.ordered[1]);
  assert.deepEqual(finalA.ordered[2], finalB.ordered[2]);
  assert.notDeepEqual(finalA.ordered[3], finalB.ordered[3]);
  assert.deepEqual(finalA.ordered[4], finalB.ordered[4]);
  assert.deepEqual(finalA.ordered[5], finalB.ordered[5]);
  assert.deepEqual(finalA.ordered[6], finalB.ordered[6]);

  assert.deepEqual(
    finalA.ordered[3].events.map(({ type, item, cause }) =>
      cause
        ? [type, item.kind, item.id, cause]
        : item
          ? [type, item.kind, item.id]
          : [type],
    ),
    [
      ["use", "skill", "shared-id"],
      ["unload", "skill", "shared-id"],
      ["use", "tool", "shared-id"],
      ["unload", "tool", "shared-id"],
      ["load", "skill", "shared-id", "automatic"],
      ["load", "tool", "shared-id", "user"],
      ["round-end"],
    ],
  );
  assert.deepEqual(
    finalB.ordered[3].events.map(({ type, item, cause }) =>
      cause
        ? [type, item.kind, item.id, cause]
        : item
          ? [type, item.kind, item.id]
          : [type],
    ),
    [
      ["unload", "skill", "shared-id"],
      ["load", "skill", "shared-id", "automatic"],
      ["use", "skill", "shared-id"],
      ["unload", "tool", "shared-id"],
      ["load", "tool", "shared-id", "user"],
      ["use", "tool", "shared-id"],
      ["round-end"],
    ],
  );
});

test("refused use of an unloaded item leaves no event side effect", async () => {
  const root = resolve("synthetic-round-order-refused-use");
  const files = createMemoryEventFiles();
  const session = await openSessionEvents({
    root,
    sessionId: "synthetic-refused-use",
    files,
    now: createFakeClock(),
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "unload", item: skill });
  const before = structuredClone(session.list());

  await assert.rejects(
    () => session.record({ type: "use", item: skill }),
    /Cannot use an item that is not loaded/,
  );

  assert.deepEqual(session.list(), before);
  assertOrderMatchesStoredAndGrouped(session.list());
});
