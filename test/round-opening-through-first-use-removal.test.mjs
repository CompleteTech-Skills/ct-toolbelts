import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const time = "2026-12-31T12:00:00.000Z";
const now = () => new Date(time);

function temporaryFiles() {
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

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-opening-first-use-removal-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function key(item) {
  return `${item.kind}:${item.id}`;
}

// Deliberately simple reference walk: it tracks append order and lifetimes
// without calling either production projection.
function walk(events, requestedRounds) {
  const active = new Map();
  const lifetimes = [];
  const openings = new Map();
  let round = 1;
  for (let position = 0; position < events.length; position += 1) {
    const event = events[position];
    if (!openings.has(round)) {
      openings.set(
        round,
        [...active.values()].map((entry) => ({ ...entry })),
      );
    }
    const itemKey = event.item ? key(event.item) : null;
    if (event.type === "load" && !active.has(itemKey)) {
      const entry = {
        item: event.item,
        eventPosition: position,
        cause: event.cause,
        loadedRound: round,
        firstUseRound: null,
        priorUseRound: lifetimes
          .filter((lifetime) => key(lifetime.item) === itemKey)
          .some((lifetime) => lifetime.firstUseRound !== null)
          ? lifetimes.findLast(
              (lifetime) =>
                key(lifetime.item) === itemKey &&
                lifetime.firstUseRound !== null,
            ).firstUseRound
          : null,
        removedRound: null,
        removedPosition: null,
      };
      active.set(itemKey, entry);
      lifetimes.push(entry);
    } else if (event.type === "use") {
      const entry = active.get(itemKey);
      if (entry.firstUseRound === null) entry.firstUseRound = round;
    } else if (event.type === "unload") {
      const entry = active.get(itemKey);
      if (entry) {
        entry.removedRound = round;
        entry.removedPosition = position;
        active.delete(itemKey);
      }
    } else if (event.type === "round-end") {
      round += 1;
    }
  }
  if (!openings.has(round)) {
    openings.set(
      round,
      [...active.values()].map((entry) => ({ ...entry })),
    );
  }

  return {
    openings,
    removals: lifetimes
      .filter((lifetime) => lifetime.removedRound !== null)
      .sort(
        (left, right) =>
          left.removedRound - right.removedRound ||
          left.removedPosition - right.removedPosition,
      )
      .map((lifetime) => ({
        item: key(lifetime.item),
        lifetime:
          lifetimes
            .filter((candidate) => key(candidate.item) === key(lifetime.item))
            .indexOf(lifetime) + 1,
        loadedRound: lifetime.loadedRound,
        removedRound: lifetime.removedRound,
        cause: lifetime.cause,
        usedInInterval: lifetime.firstUseRound !== null,
        firstUseRound: lifetime.firstUseRound,
        priorLifetimeUseRound: lifetime.priorUseRound,
      })),
    requestedRounds,
  };
}

test("round openings explain first-use and removal lifetimes across persisted append history", async (t) => {
  const root = await temporaryRoot(t);
  const files = temporaryFiles();
  const sessionId = "synthetic-round-opening-first-use-removal";
  const store = await openSessionEvents({ root, sessionId, files, now });
  const carriedSkill = { kind: "skill", id: "carried-unused" };
  const reloadSkill = { kind: "skill", id: "automatic-reload" };
  const priorTool = { kind: "tool", id: "used-before-round-three" };
  const events = [];
  let currentRound = 1;
  const record = async (event) => {
    await store.record(event);
    events.push({ ...event, time, round: currentRound });
  };
  const endRound = async () => {
    await store.record({ type: "round-end" });
    events.push({ type: "round-end", time, round: currentRound });
    currentRound += 1;
  };

  await record({ type: "load", item: carriedSkill, cause: "user" });
  await record({ type: "load", item: reloadSkill, cause: "user" });
  await record({ type: "unload", item: reloadSkill });
  await record({ type: "load", item: priorTool, cause: "user" });
  await record({ type: "use", item: priorTool });
  await record({ type: "unload", item: priorTool });
  await endRound();
  await endRound(); // Empty round 2: the carried inventory remains active.

  await record({ type: "load", item: priorTool, cause: "automatic" });
  await record({ type: "unload", item: carriedSkill });
  await record({ type: "load", item: carriedSkill, cause: "automatic" });
  await record({ type: "use", item: carriedSkill });
  await record({ type: "unload", item: carriedSkill });
  await record({ type: "load", item: reloadSkill, cause: "automatic" });
  await record({ type: "unload", item: priorTool });
  await endRound();

  await record({ type: "use", item: reloadSkill });
  await record({
    type: "load",
    item: { kind: "tool", id: "unfinished-new" },
    cause: "user",
  });
  // Round 4 deliberately remains unfinished.

  assert.ok(events.every((event) => event.time === time));
  assert.equal(events[events.length - 1].round, 4);
  const reference = walk(events, [1, 2, 3, 4]);

  for (const round of reference.requestedRounds) {
    const state = replayRoundOpeningState(events, round);
    assert.deepEqual(
      state.opening.map(({ item, eventPosition, cause }) => ({
        item: key(item),
        eventPosition,
        cause,
      })),
      reference.openings.get(round).map(({ item, eventPosition, cause }) => ({
        item: key(item),
        eventPosition,
        cause,
      })),
      `round ${round} opening follows append order`,
    );
  }

  const joined = joinRoundUseAndRemoval(events);
  const actualRemovals = [
    ...joined.rounds.flatMap((slice) => slice.removals),
    ...(joined.unfinished?.removals ?? []),
  ].map((entry) => ({
    item: entry.qualifiedId,
    lifetime: entry.lifetime,
    loadedRound: entry.loadedRound,
    removedRound: entry.removedRound,
    cause: entry.cause,
    usedInInterval: entry.usedInInterval,
    firstUseRound: entry.firstUseInIntervalRound,
    priorLifetimeUseRound: entry.priorLifetimeUseRound,
  }));
  assert.deepEqual(actualRemovals, reference.removals);
  assert.equal(joined.completedRounds, 3);
  assert.equal(joined.unfinished.round, 4);
  assert.deepEqual(
    joined.rounds[2].removals.map((entry) => [
      entry.qualifiedId,
      entry.lifetime,
    ]),
    [
      ["skill:carried-unused", 1],
      ["skill:carried-unused", 2],
      ["tool:used-before-round-three", 2],
    ],
  );
  assert.equal(joined.rounds[2].removals[0].carriedFromPreviousRound, true);
  assert.equal(joined.rounds[2].removals[0].usedInInterval, false);
  assert.equal(joined.rounds[2].removals[1].cause, "automatic");
  assert.equal(joined.rounds[2].removals[1].usedInInterval, true);
  assert.equal(joined.rounds[2].removals[2].priorLifetimeUseRound, 1);

  const path = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const persisted = (await readFile(path, "utf8")).trim().split(/\r?\n/u);
  assert.equal(persisted.length, events.length);
  for (const line of persisted) {
    const saved = JSON.parse(line);
    assert.equal(Object.hasOwn(saved, "text"), false);
    assert.equal(Object.hasOwn(saved, "content"), false);
    assert.ok(
      Object.keys(saved).every((field) =>
        ["type", "time", "round", "item", "cause"].includes(field),
      ),
    );
  }
});
