import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const baseTimeMs = Date.parse("2026-12-30T12:00:00.000Z");
const at = (position) => new Date(baseTimeMs + position * 1000).toISOString();

const sharedSkill = Object.freeze({ kind: "skill", id: "shared-name" });
const sharedTool = Object.freeze({ kind: "tool", id: "shared-name" });

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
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

function assertEventSchemaOnly(history) {
  for (const event of history) {
    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    } else {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

async function readStoredRows(root, expectedCount) {
  const names = await readdir(root);
  assert.equal(names.length, 1);
  assert.match(names[0], /\.jsonl$/);
  const raw = await readFile(join(root, names[0]), "utf8");
  const rows = raw
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, expectedCount);
  assertEventSchemaOnly(rows);
  return rows;
}

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

function assertRoundBoundaryConsistency(history, joinReport) {
  assert.equal(joinReport.rounds.length, joinReport.completedRounds);

  for (const slice of joinReport.rounds) {
    assert.equal(slice.completed, true);
    const current = replayRoundOpeningState(history, slice.round);
    const next = replayRoundOpeningState(history, slice.round + 1);

    assert.equal(current.round, slice.round);
    assert.equal(current.completed, true);
    assert.equal(next.round, slice.round + 1);
    assert.deepEqual(current.closing, next.opening);

    const nextOpeningKeys = new Set(
      next.opening.map((entry) => itemKey(entry.item)),
    );
    const currentOpeningByKey = new Map(
      current.opening.map((entry) => [itemKey(entry.item), entry]),
    );
    const currentAddedByKey = new Map(
      current.added.map((entry) => [itemKey(entry.item), entry]),
    );

    for (const entry of next.opening) {
      const origin = history[entry.eventPosition];
      assert.ok(origin);
      assert.equal(origin.type, "load");
      assert.deepEqual(origin.item, entry.item);
      assert.equal(origin.cause, entry.cause);
    }

    for (const removal of slice.removals) {
      const key = itemKey(removal.item);
      assert.equal(removal.removedRound, slice.round);
      assert.equal(
        removal.carriedFromPreviousRound,
        removal.loadedRound < slice.round,
      );
      assert.equal(
        removal.loadedAndRemovedInSameRound,
        removal.loadedRound === slice.round,
      );

      // A removal in this completed round must leave the item absent from the
      // inherited opening state of the next round unless reloaded later in the
      // same round (which does not happen in this timeline).
      assert.equal(nextOpeningKeys.has(key), false);

      // Verify the removed lifetime originated in the exact load recorded in
      // this round's opening state (if carried) or added list (if loaded here).
      const sourceEntry = removal.carriedFromPreviousRound
        ? currentOpeningByKey.get(key)
        : currentAddedByKey.get(key);
      assert.ok(sourceEntry);
      assert.equal(sourceEntry.cause, removal.cause);
      assert.equal(
        history[sourceEntry.eventPosition].round,
        removal.loadedRound,
      );
      assert.equal(history[sourceEntry.eventPosition].time, removal.loadedTime);
    }
  }
}

function assertFirstHalfTimeline(history) {
  const expectedOpenings = [
    {
      round: 1,
      completed: true,
      opening: [],
      added: [
        { item: sharedSkill, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 1, cause: "user" },
      ],
      closing: [
        { item: sharedSkill, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 1, cause: "user" },
      ],
    },
    {
      round: 2,
      completed: true,
      opening: [
        { item: sharedSkill, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 1, cause: "user" },
      ],
      added: [],
      closing: [
        { item: sharedSkill, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 1, cause: "user" },
      ],
    },
    {
      round: 3,
      completed: true,
      opening: [
        { item: sharedSkill, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 1, cause: "user" },
      ],
      added: [],
      closing: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
    },
  ];

  for (const expected of expectedOpenings) {
    assert.deepEqual(
      replayRoundOpeningState(history, expected.round),
      expected,
    );
  }

  const joinReport = joinRoundUseAndRemoval(history);
  assert.equal(joinReport.completedRounds, 3);
  assert.equal(joinReport.currentRound, 4);
  assert.equal(joinReport.unfinished, null);

  assert.deepEqual(joinReport.rounds[0].removals, []);
  assert.deepEqual(joinReport.rounds[1].removals, []);
  assert.deepEqual(joinReport.rounds[2].removals, [
    {
      item: sharedSkill,
      qualifiedId: "skill:shared-name",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      loadedTime: at(0),
      removedRound: 3,
      removedTime: at(5),
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: true,
      firstUseInIntervalRound: 2,
      firstUseInIntervalTime: at(3),
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  ]);
  assert.deepEqual(joinReport.totals, {
    removedItems: 1,
    usedInInterval: 1,
    unusedInInterval: 0,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 0,
    userLoaded: 1,
    automaticLoaded: 0,
    removedBelts: 0,
  });

  // Next round inherits only the tool loaded at position 1.
  assert.deepEqual(replayRoundOpeningState(history, 4), {
    round: 4,
    completed: false,
    opening: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
    added: [],
    closing: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
  });

  assertRoundBoundaryConsistency(history, joinReport);
}

function assertFullTimeline(history) {
  assert.deepEqual(replayRoundOpeningState(history, 4), {
    round: 4,
    completed: true,
    opening: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
    added: [],
    closing: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
  });
  assert.deepEqual(replayRoundOpeningState(history, 5), {
    round: 5,
    completed: true,
    opening: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
    added: [{ item: sharedSkill, eventPosition: 9, cause: "automatic" }],
    closing: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
  });
  assert.deepEqual(replayRoundOpeningState(history, 6), {
    round: 6,
    completed: true,
    opening: [{ item: sharedTool, eventPosition: 1, cause: "user" }],
    added: [{ item: sharedSkill, eventPosition: 12, cause: "automatic" }],
    closing: [{ item: sharedSkill, eventPosition: 12, cause: "automatic" }],
  });
  assert.deepEqual(replayRoundOpeningState(history, 7), {
    round: 7,
    completed: false,
    opening: [{ item: sharedSkill, eventPosition: 12, cause: "automatic" }],
    added: [],
    closing: [{ item: sharedSkill, eventPosition: 12, cause: "automatic" }],
  });

  const joinReport = joinRoundUseAndRemoval(history);
  assert.equal(joinReport.completedRounds, 6);
  assert.equal(joinReport.currentRound, 7);
  assert.equal(joinReport.unfinished, null);

  // Round 3: skill lifetime 1 used in round 2 before removal in round 3.
  assert.deepEqual(joinReport.rounds[2].removals, [
    {
      item: sharedSkill,
      qualifiedId: "skill:shared-name",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      loadedTime: at(0),
      removedRound: 3,
      removedTime: at(5),
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: true,
      firstUseInIntervalRound: 2,
      firstUseInIntervalTime: at(3),
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  ]);

  // Round 4: empty completed round produces no removals.
  assert.deepEqual(joinReport.rounds[3].removals, []);
  assert.deepEqual(joinReport.rounds[3].counts, {
    removedItems: 0,
    usedInInterval: 0,
    unusedInInterval: 0,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 0,
    userLoaded: 0,
    automaticLoaded: 0,
    removedBelts: 0,
  });

  // Round 5: automatic reload of skill removed without use in lifetime 2.
  assert.deepEqual(joinReport.rounds[4].removals, [
    {
      item: sharedSkill,
      qualifiedId: "skill:shared-name",
      lifetime: 2,
      cause: "automatic",
      loadedRound: 5,
      loadedTime: at(9),
      removedRound: 5,
      removedTime: at(10),
      loadedAndRemovedInSameRound: true,
      carriedFromPreviousRound: false,
      repeatedLoadCount: 0,
      usedInInterval: false,
      firstUseInIntervalRound: null,
      firstUseInIntervalTime: null,
      useCountInInterval: 0,
      priorLifetimeUseRound: 2,
      priorLifetimeUseOnly: true,
      usedInSession: true,
    },
  ]);
  assert.deepEqual(joinReport.rounds[4].priorLifetimeUseOnly, [
    joinReport.rounds[4].removals[0],
  ]);

  // Round 6: tool lifetime 1 used in round 3 before removal in round 6,
  // unaffected by the skill sharing the same display name.
  assert.deepEqual(joinReport.rounds[5].removals, [
    {
      item: sharedTool,
      qualifiedId: "tool:shared-name",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      loadedTime: at(1),
      removedRound: 6,
      removedTime: at(13),
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: true,
      firstUseInIntervalRound: 3,
      firstUseInIntervalTime: at(6),
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  ]);

  assert.deepEqual(joinReport.totals, {
    removedItems: 3,
    usedInInterval: 2,
    unusedInInterval: 1,
    priorLifetimeUseOnly: 1,
    neverUsedInSession: 0,
    userLoaded: 2,
    automaticLoaded: 1,
    removedBelts: 0,
  });

  assertRoundBoundaryConsistency(history, joinReport);
}

test("round opening state and use/removal join agree across hand-written timeline and log reopen", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-opening-use-removal-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const files = createTempEventFiles();
  const sessionId = "synthetic-consistency-session";
  let tick = 0;
  const now = () => new Date(baseTimeMs + tick++ * 1000);
  const openLog = () => openSessionEvents({ root, sessionId, files, now });

  // First half: rounds 1-3.
  let log = await openLog();
  // Round 1 (positions 0-2): user load of skill and tool sharing a display name.
  await log.record({ type: "load", item: sharedSkill, cause: "user" });
  await log.record({ type: "load", item: sharedTool, cause: "user" });
  await log.record({ type: "round-end" });

  // Round 2 (positions 3-4): use skill in a later round; tool stays unused.
  await log.record({ type: "use", item: sharedSkill });
  await log.record({ type: "round-end" });

  // Round 3 (positions 5-7): remove skill after use; use tool for the first time.
  await log.record({ type: "unload", item: sharedSkill });
  await log.record({ type: "use", item: sharedTool });
  await log.record({ type: "round-end" });

  const firstHalfLive = log.list();
  assert.equal(firstHalfLive.length, 8);
  assertEventSchemaOnly(firstHalfLive);
  assertFirstHalfTimeline(firstHalfLive);

  // Reopen the temporary log halfway through and repeat assertions.
  log = await openLog();
  const firstHalfReopened = log.list();
  const storedHalf = await readStoredRows(root, 8);
  assert.deepEqual(firstHalfReopened, firstHalfLive);
  assert.deepEqual(storedHalf, firstHalfLive);
  assertFirstHalfTimeline(firstHalfReopened);

  // Second half: rounds 4-6.
  // Round 4 (position 8): empty completed round.
  await log.record({ type: "round-end" });

  // Round 5 (positions 9-11): automatic reload after removal, then second removal without use.
  await log.record({ type: "load", item: sharedSkill, cause: "automatic" });
  await log.record({ type: "unload", item: sharedSkill });
  await log.record({ type: "round-end" });

  // Round 6 (positions 12-14): automatic reload of skill persists while tool lifetime 1 is removed.
  await log.record({ type: "load", item: sharedSkill, cause: "automatic" });
  await log.record({ type: "unload", item: sharedTool });
  await log.record({ type: "round-end" });

  const fullLive = log.list();
  assert.equal(fullLive.length, 15);
  assertEventSchemaOnly(fullLive);
  assertFullTimeline(fullLive);

  // Reopen once more and verify complete agreement with the persisted log.
  const reopenedFull = await openLog();
  const fullReopened = reopenedFull.list();
  const storedFull = await readStoredRows(root, 15);
  assert.deepEqual(fullReopened, fullLive);
  assert.deepEqual(storedFull, fullLive);
  assertFullTimeline(fullReopened);

  // Earlier rounds remain unchanged after later rounds are appended.
  assert.deepEqual(
    replayRoundOpeningState(fullReopened, 1),
    replayRoundOpeningState(firstHalfReopened, 1),
  );
  assert.deepEqual(
    replayRoundOpeningState(fullReopened, 2),
    replayRoundOpeningState(firstHalfReopened, 2),
  );
  assert.deepEqual(
    replayRoundOpeningState(fullReopened, 3),
    replayRoundOpeningState(firstHalfReopened, 3),
  );
});
