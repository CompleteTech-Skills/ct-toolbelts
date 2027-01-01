import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createMemoryBackedFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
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

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

function independentCarryoverTrace(events) {
  const active = new Map();
  const lifetimes = [];
  let completedRounds = 0;

  for (const event of events) {
    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        const lifetime = {
          item: event.item,
          cause: event.cause,
          loadedRound: event.round,
          usedRound: null,
        };
        active.set(key, lifetime);
        lifetimes.push(lifetime);
      }
    } else if (event.type === "use") {
      const lifetime = active.get(itemKey(event.item));
      assert.ok(
        lifetime,
        `use without active lifetime for ${event.item.kind}:${event.item.id}`,
      );
      if (lifetime.usedRound === null) {
        lifetime.usedRound = event.round;
      }
    } else if (event.type === "unload") {
      active.delete(itemKey(event.item));
    } else if (event.type === "round-end") {
      completedRounds = event.round;
    }
  }

  return lifetimes.filter(
    (lifetime) =>
      lifetime.usedRound !== null &&
      lifetime.loadedRound < lifetime.usedRound &&
      lifetime.usedRound <= completedRounds,
  );
}

function assertCarryoverMatchesOpeningState(events, carryover) {
  for (const entry of carryover) {
    assert.deepEqual(Object.keys(entry).sort(), [
      "cause",
      "item",
      "loadedRound",
      "usedRound",
    ]);
    const state = replayRoundOpeningState(events, entry.usedRound);
    assert.equal(state.completed, true);
    const openingEntry = state.opening.find(
      (candidate) => itemKey(candidate.item) === itemKey(entry.item),
    );
    assert.ok(
      openingEntry,
      `missing opening entry in round ${entry.usedRound} for ${entry.item.kind}:${entry.item.id}`,
    );
    assert.equal(openingEntry.cause, entry.cause);
    assert.equal(events[openingEntry.eventPosition].round, entry.loadedRound);
    assert.equal(events[openingEntry.eventPosition].type, "load");
    assert.equal(events[openingEntry.eventPosition].cause, entry.cause);
  }
}

test("reconciles carryover uses with round opening lifetimes across reload and unfinished tail", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "carryover-opening-lifetimes-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createMemoryBackedFiles();
  let tick = 0;
  const openStore = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-carryover-lifetimes",
      files,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });

  const skill = { kind: "skill", id: "shared-id" };
  const tool = { kind: "tool", id: "shared-id" };
  const tailBelt = { kind: "belt", id: "tail-belt" };

  let session = await openStore();
  const completedOpeningSnapshots = new Map();
  const completedCarryoverSnapshots = new Map();

  const checkBoundary = async (round) => {
    session = await openStore();
    const events = structuredClone(session.list());
    const expectedCarryover = independentCarryoverTrace(events);
    const actualCarryover = summarizeRoundUseCarryover(events);

    assert.deepEqual(actualCarryover, expectedCarryover);
    assert.deepEqual(summarizeRoundUseCarryover(events), actualCarryover);
    assertCarryoverMatchesOpeningState(events, actualCarryover);

    const state = replayRoundOpeningState(events, round);
    assert.equal(state.completed, true);
    completedOpeningSnapshots.set(round, state);
    completedCarryoverSnapshots.set(round, actualCarryover);

    for (const [earlierRound, earlierState] of completedOpeningSnapshots) {
      assert.deepEqual(
        replayRoundOpeningState(events, earlierRound),
        earlierState,
      );
    }
    if (round > 1) {
      assert.deepEqual(
        replayRoundOpeningState(events, round - 1).closing,
        state.opening,
      );
    }
  };

  // Round 1: automatically reloaded skill and manually added tool sharing an id.
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: tool, cause: "user" });
  await session.record({ type: "round-end" });
  await checkBoundary(1);
  assert.deepEqual(completedCarryoverSnapshots.get(1), []);
  assert.deepEqual(completedOpeningSnapshots.get(1).closing, [
    { item: skill, eventPosition: 0, cause: "automatic" },
    { item: tool, eventPosition: 1, cause: "user" },
  ]);

  // Round 2: empty completed round.
  await session.record({ type: "round-end" });
  await checkBoundary(2);
  assert.deepEqual(completedCarryoverSnapshots.get(2), []);
  assert.deepEqual(completedOpeningSnapshots.get(2).added, []);
  assert.deepEqual(
    completedOpeningSnapshots.get(2).opening,
    completedOpeningSnapshots.get(2).closing,
  );

  // Round 3: use skill before unload/reload; use tool only after unload/reload.
  await session.record({ type: "use", item: skill });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "round-end" });
  await checkBoundary(3);
  assert.deepEqual(completedCarryoverSnapshots.get(3), [
    { item: skill, cause: "automatic", loadedRound: 1, usedRound: 3 },
  ]);
  assert.deepEqual(completedOpeningSnapshots.get(3).opening, [
    { item: skill, eventPosition: 0, cause: "automatic" },
    { item: tool, eventPosition: 1, cause: "user" },
  ]);
  assert.deepEqual(completedOpeningSnapshots.get(3).closing, [
    { item: skill, eventPosition: 6, cause: "user" },
    { item: tool, eventPosition: 8, cause: "automatic" },
  ]);

  // Round 4: repeated reads after first use do not add a second carryover entry
  // in a session log where each item's first use is recorded once per session.
  await session.record({ type: "use", item: skill });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "round-end" });
  await checkBoundary(4);
  assert.deepEqual(completedCarryoverSnapshots.get(4), [
    { item: skill, cause: "automatic", loadedRound: 1, usedRound: 3 },
  ]);

  // Round 5: unfinished tail with another reload and a new item used immediately.
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: tailBelt, cause: "user" });
  await session.record({ type: "use", item: tailBelt });
  await session.record({ type: "use", item: tool });

  session = await openStore();
  const withTail = structuredClone(session.list());
  assert.deepEqual(
    summarizeRoundUseCarryover(withTail),
    completedCarryoverSnapshots.get(4),
  );
  assert.deepEqual(
    summarizeRoundUseCarryover(withTail),
    independentCarryoverTrace(withTail),
  );
  assertCarryoverMatchesOpeningState(
    withTail,
    summarizeRoundUseCarryover(withTail),
  );

  const tailState = replayRoundOpeningState(withTail, 5);
  assert.equal(tailState.completed, false);
  assert.deepEqual(tailState.opening, completedOpeningSnapshots.get(4).closing);
  assert.deepEqual(tailState.added, [
    { item: tailBelt, eventPosition: 14, cause: "user" },
  ]);

  for (const [round, snapshot] of completedOpeningSnapshots) {
    assert.deepEqual(replayRoundOpeningState(withTail, round), snapshot);
  }
});

test("keeps manual tool origin when tool is used before removal and skill only after reload", () => {
  const skill = { kind: "skill", id: "shared-id" };
  const tool = { kind: "tool", id: "shared-id" };
  const at = (seconds) =>
    new Date(Date.UTC(2026, 11, 30, 12, 0, seconds)).toISOString();

  const events = [
    { type: "load", item: skill, cause: "automatic", time: at(0), round: 1 },
    { type: "load", item: tool, cause: "user", time: at(1), round: 1 },
    { type: "round-end", time: at(2), round: 1 },
    { type: "round-end", time: at(3), round: 2 },
    { type: "use", item: tool, time: at(4), round: 3 },
    { type: "use", item: tool, time: at(5), round: 3 },
    { type: "unload", item: tool, time: at(6), round: 3 },
    { type: "load", item: tool, cause: "automatic", time: at(7), round: 3 },
    { type: "unload", item: skill, time: at(8), round: 3 },
    { type: "load", item: skill, cause: "user", time: at(9), round: 3 },
    { type: "use", item: skill, time: at(10), round: 3 },
    { type: "use", item: skill, time: at(11), round: 3 },
    { type: "round-end", time: at(12), round: 3 },
    { type: "use", item: tool, time: at(13), round: 4 },
    { type: "use", item: tool, time: at(14), round: 4 },
    { type: "use", item: skill, time: at(15), round: 4 },
    { type: "round-end", time: at(16), round: 4 },
    { type: "unload", item: tool, time: at(17), round: 5 },
    { type: "load", item: tool, cause: "user", time: at(18), round: 5 },
    { type: "use", item: tool, time: at(19), round: 5 },
  ];

  const boundary1 = events.slice(0, 3);
  const boundary2 = events.slice(0, 4);
  const boundary3 = events.slice(0, 13);
  const boundary4 = events.slice(0, 17);

  assert.deepEqual(summarizeRoundUseCarryover(boundary1), []);
  assert.deepEqual(summarizeRoundUseCarryover(boundary2), []);

  const round3Carryover = summarizeRoundUseCarryover(boundary3);
  assert.deepEqual(round3Carryover, [
    { item: tool, cause: "user", loadedRound: 1, usedRound: 3 },
  ]);
  assert.deepEqual(round3Carryover, independentCarryoverTrace(boundary3));
  assertCarryoverMatchesOpeningState(boundary3, round3Carryover);

  const round4Carryover = summarizeRoundUseCarryover(boundary4);
  assert.deepEqual(round4Carryover, [
    { item: tool, cause: "user", loadedRound: 1, usedRound: 3 },
    { item: tool, cause: "automatic", loadedRound: 3, usedRound: 4 },
  ]);
  assert.deepEqual(round4Carryover, independentCarryoverTrace(boundary4));
  assertCarryoverMatchesOpeningState(boundary4, round4Carryover);

  // Unfinished round 5 tail must not change completed carryover results.
  const fullCarryover = summarizeRoundUseCarryover(events);
  assert.deepEqual(fullCarryover, round4Carryover);
  assert.deepEqual(fullCarryover, independentCarryoverTrace(events));
  assertCarryoverMatchesOpeningState(events, fullCarryover);

  for (const round of [1, 2, 3, 4]) {
    assert.deepEqual(
      replayRoundOpeningState(events, round),
      replayRoundOpeningState(boundary4, round),
    );
  }
  assert.equal(replayRoundOpeningState(events, 5).completed, false);
});
