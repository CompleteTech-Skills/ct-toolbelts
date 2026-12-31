import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createDeferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function createInMemoryEventFiles(options = {}) {
  const contents = new Map();
  const locks = new Map();
  const truncations = [];
  const appends = [];
  let interruptNext = null;
  const onLockEnter = options.onLockEnter;

  return {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      if (interruptNext && interruptNext.match(text)) {
        const { partialBytes, error } = interruptNext;
        interruptNext = null;
        const partial = Buffer.from(text, "utf8")
          .subarray(0, partialBytes)
          .toString("utf8");
        contents.set(path, (contents.get(path) ?? "") + partial);
        appends.push({ path, text: partial, interrupted: true });
        throw error;
      }
      contents.set(path, (contents.get(path) ?? "") + text);
      appends.push({ path, text, interrupted: false });
    },
    async truncate(path, byteLength) {
      const current = contents.get(path) ?? "";
      const next = Buffer.from(current, "utf8")
        .subarray(0, byteLength)
        .toString("utf8");
      contents.set(path, next);
      truncations.push({ path, byteLength });
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((res) => {
        release = res;
      });
      locks.set(path, current);
      await previous;
      try {
        if (onLockEnter) await onLockEnter(path);
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
    interruptNextAppend(match, partialBytes = 19) {
      interruptNext = {
        match,
        partialBytes,
        error: new Error("synthetic interrupted append"),
      };
    },
    serialized() {
      return [...contents.values()].join("");
    },
    truncationCount() {
      return truncations.length;
    },
    interruptedAppendCount() {
      return appends.filter((entry) => entry.interrupted).length;
    },
  };
}

function fixedClock(startIso = "2026-12-30T12:00:00.000Z") {
  let nowMs = Date.parse(startIso);
  return () => new Date(nowMs++);
}

function summarizeSeekRound(result) {
  const userLoads = [];
  const automaticLoads = [];
  const unloads = [];
  const firstUses = [];
  for (const event of result.events) {
    if (event.type === "load") {
      (event.cause === "user" ? userLoads : automaticLoads).push({
        kind: event.item.kind,
        id: event.item.id,
      });
    } else if (event.type === "unload") {
      unloads.push({ kind: event.item.kind, id: event.item.id });
    } else if (event.type === "use") {
      firstUses.push({ kind: event.item.kind, id: event.item.id });
    }
  }
  return { userLoads, automaticLoads, unloads, firstUses };
}

function assertEventSchema(events, label) {
  for (const event of events) {
    const expectedKeys =
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(Object.keys(event).sort(), expectedKeys, label);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"], label);
    }
  }
}

function assertSeekMatchesProjection(seek, history, label) {
  const projected = projectRoundActivity(history);
  assertEventSchema(history, `${label}: schema`);

  assert.deepEqual(seek.getRound(0), { status: "missing" }, `${label}: r0`);
  assert.deepEqual(seek.getRound(1.5), { status: "missing" }, `${label}: r1.5`);
  assert.deepEqual(
    seek.getRound(projected.length + 1),
    { status: "missing" },
    `${label}: beyond tail`,
  );

  for (const activity of projected) {
    const sought = seek.getRound(activity.round);
    const expectedStatus = activity.completed ? "completed" : "unfinished";
    assert.equal(sought.status, expectedStatus, `${label}: r${activity.round}`);

    const expectedEvents = history.filter(
      (event) => event.round === activity.round,
    );
    assert.deepEqual(
      sought.events,
      expectedEvents,
      `${label}: exact order r${activity.round}`,
    );

    for (const event of sought.events) {
      assert.equal(
        event.round,
        activity.round,
        `${label}: event round r${activity.round}`,
      );
    }
    const roundEnds = sought.events.filter((e) => e.type === "round-end");
    if (activity.completed) {
      assert.equal(roundEnds.length, 1, `${label}: one round-end`);
      assert.equal(
        sought.events.at(-1)?.type,
        "round-end",
        `${label}: round-end is last`,
      );
    } else {
      assert.equal(roundEnds.length, 0, `${label}: no round-end`);
    }

    assert.deepEqual(
      summarizeSeekRound(sought),
      {
        userLoads: activity.userLoads,
        automaticLoads: activity.automaticLoads,
        unloads: activity.unloads,
        firstUses: activity.firstUses,
      },
      `${label}: activity summary r${activity.round}`,
    );
  }
}

function assertSeekIndexesAgree(liveSeek, freshSeek, history, label) {
  const projected = projectRoundActivity(history);
  assertSeekMatchesProjection(liveSeek, history, `${label} (live)`);
  assertSeekMatchesProjection(freshSeek, history, `${label} (fresh)`);
  for (let round = 0; round <= projected.length + 1; round++) {
    assert.deepEqual(
      liveSeek.getRound(round),
      freshSeek.getRound(round),
      `${label}: live vs fresh r${round}`,
    );
  }
}

async function recordConfirmed(store, liveSeek, input) {
  const event = await store.record(input);
  if (event !== null) liveSeek.append(event);
  return event;
}

test("seek index and round projection agree after interrupted round-end recovery, empty rounds, and automatic reload", async () => {
  const files = createInMemoryEventFiles();
  const root = resolve("isolated-round-seek-repair-single");
  const sessionId = "synthetic-round-seek-single";
  const now = fixedClock();
  const skillAlpha = { kind: "skill", id: "skill-alpha" };
  const toolBeta = { kind: "tool", id: "tool-beta" };
  const beltGamma = { kind: "belt", id: "belt-gamma" };
  const skillDelta = { kind: "skill", id: "skill-delta" };

  const store = await openSessionEvents({ root, sessionId, files, now });
  const liveSeek = createEventLogRoundSeek([]);

  await recordConfirmed(store, liveSeek, {
    type: "load",
    item: skillAlpha,
    cause: "user",
  });
  await recordConfirmed(store, liveSeek, {
    type: "load",
    item: toolBeta,
    cause: "automatic",
  });
  await recordConfirmed(store, liveSeek, { type: "use", item: skillAlpha });
  await recordConfirmed(store, liveSeek, { type: "unload", item: skillAlpha });
  const autoReload = await recordConfirmed(store, liveSeek, {
    type: "load",
    item: skillAlpha,
    cause: "automatic",
  });
  assert.equal(autoReload?.cause, "automatic");
  await recordConfirmed(store, liveSeek, { type: "use", item: toolBeta });

  const confirmedPrefix = files.serialized();
  files.interruptNextAppend((text) => text.includes('"type":"round-end"'), 17);
  await assert.rejects(
    recordConfirmed(store, liveSeek, { type: "round-end" }),
    /synthetic interrupted append/,
  );
  assert.equal(files.interruptedAppendCount(), 1);
  assert.notEqual(files.serialized(), confirmedPrefix);

  // Reopen repairs the torn round-end fragment and matches the confirmed prefix.
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  assert.equal(files.truncationCount(), 1);
  assert.equal(files.serialized(), confirmedPrefix);
  assertSeekIndexesAgree(
    liveSeek,
    createEventLogRoundSeek(reopened.list()),
    reopened.list(),
    "after reopen",
  );

  // Duplicate use after reopen must be suppressed with no side effects.
  const serializedBeforeDup = files.serialized();
  assert.equal(
    await recordConfirmed(reopened, liveSeek, {
      type: "use",
      item: skillAlpha,
    }),
    null,
  );
  assert.equal(files.serialized(), serializedBeforeDup);
  assertSeekIndexesAgree(
    liveSeek,
    createEventLogRoundSeek(reopened.list()),
    reopened.list(),
    "after duplicate use suppression",
  );

  // Complete the interrupted round 1, add two empty rounds (2 and 3), then leave round 4 unfinished.
  await recordConfirmed(reopened, liveSeek, { type: "round-end" });
  await recordConfirmed(reopened, liveSeek, { type: "round-end" });
  await recordConfirmed(reopened, liveSeek, { type: "round-end" });
  await recordConfirmed(reopened, liveSeek, {
    type: "load",
    item: beltGamma,
    cause: "user",
  });
  await recordConfirmed(reopened, liveSeek, {
    type: "load",
    item: skillDelta,
    cause: "automatic",
  });
  await recordConfirmed(reopened, liveSeek, { type: "use", item: beltGamma });

  const finalHistory = await reopened.refresh();
  const freshSeek = createEventLogRoundSeek(finalHistory);
  assertSeekIndexesAgree(liveSeek, freshSeek, finalHistory, "final state");

  assert.equal(freshSeek.getRound(1).status, "completed");
  assert.equal(freshSeek.getRound(2).status, "completed");
  assert.deepEqual(freshSeek.getRound(2).events, [
    finalHistory.find((e) => e.round === 2 && e.type === "round-end"),
  ]);
  assert.equal(freshSeek.getRound(3).status, "completed");
  assert.deepEqual(freshSeek.getRound(3).events, [
    finalHistory.find((e) => e.round === 3 && e.type === "round-end"),
  ]);
  assert.equal(freshSeek.getRound(4).status, "unfinished");
  assert.equal(freshSeek.getRound(4).events.length, 3);
  assert.equal(freshSeek.getRound(5).status, "missing");

  // Confirm exact load cause ordering in round 1 including the automatic reload.
  assert.deepEqual(
    freshSeek
      .getRound(1)
      .events.filter((e) => e.type === "load")
      .map((e) => ({ id: e.item.id, cause: e.cause })),
    [
      { id: "skill-alpha", cause: "user" },
      { id: "tool-beta", cause: "automatic" },
      { id: "skill-alpha", cause: "automatic" },
    ],
  );
});

test("second handle completes interrupted round with deterministic lock handoff", async () => {
  let lockEnteredCount = 0;
  const secondHandleReadyToComplete = createDeferred();
  let holdSecondHandle = false;

  const files = createInMemoryEventFiles({
    async onLockEnter() {
      lockEnteredCount++;
      if (holdSecondHandle) {
        holdSecondHandle = false;
        await secondHandleReadyToComplete.promise;
      }
    },
  });

  const root = resolve("isolated-round-seek-repair-two-handles");
  const sessionId = "synthetic-round-seek-two-handles";
  const now = fixedClock("2026-12-30T14:00:00.000Z");
  const itemOne = { kind: "skill", id: "item-one" };
  const itemTwo = { kind: "tool", id: "item-two" };

  const handleA = await openSessionEvents({ root, sessionId, files, now });
  const liveSeek = createEventLogRoundSeek([]);

  await recordConfirmed(handleA, liveSeek, {
    type: "load",
    item: itemOne,
    cause: "user",
  });
  await recordConfirmed(handleA, liveSeek, { type: "use", item: itemOne });
  await recordConfirmed(handleA, liveSeek, { type: "unload", item: itemOne });
  await recordConfirmed(handleA, liveSeek, {
    type: "load",
    item: itemOne,
    cause: "automatic",
  });

  const confirmedPrefix = files.serialized();
  files.interruptNextAppend((text) => text.includes('"type":"round-end"'), 15);
  await assert.rejects(
    recordConfirmed(handleA, liveSeek, { type: "round-end" }),
    /synthetic interrupted append/,
  );

  // Start handle B while deterministically holding its initial replay lock acquisition.
  holdSecondHandle = true;
  const handleBPromise = openSessionEvents({ root, sessionId, files, now });
  const handleALockedCount = lockEnteredCount;
  // Release handle B so it repairs the torn tail before completing the round.
  secondHandleReadyToComplete.resolve();
  const handleB = await handleBPromise;
  assert.ok(lockEnteredCount > handleALockedCount);
  assert.equal(files.truncationCount(), 1);
  assert.equal(files.serialized(), confirmedPrefix);

  // Handle B suppresses duplicate use, completes round 1, completes empty round 2, and leaves round 3 unfinished.
  assert.equal(await handleB.record({ type: "use", item: itemOne }), null);
  assert.equal((await handleB.record({ type: "round-end" }))?.round, 1);
  assert.equal((await handleB.record({ type: "round-end" }))?.round, 2);
  await handleB.record({ type: "load", item: itemTwo, cause: "user" });
  await handleB.record({ type: "use", item: itemTwo });
  await handleB.record({ type: "unload", item: itemTwo });
  await handleB.record({ type: "load", item: itemTwo, cause: "automatic" });

  // Handle A refreshes and feeds only the newly confirmed events into its live seek index.
  const seenCount = handleA.list().length;
  const syncedHistory = await handleA.refresh();
  for (const event of syncedHistory.slice(seenCount)) liveSeek.append(event);

  // Duplicate use on handle A after handle B's completion is still suppressed with no side effects.
  const serializedBeforeDup = files.serialized();
  assert.equal(await handleA.record({ type: "use", item: itemTwo }), null);
  assert.equal(files.serialized(), serializedBeforeDup);

  assert.deepEqual(syncedHistory, handleB.list());
  assertSeekIndexesAgree(
    liveSeek,
    createEventLogRoundSeek(syncedHistory),
    syncedHistory,
    "two-handle reconciliation",
  );
  assert.deepEqual(
    projectRoundActivity(syncedHistory).map((r) => ({
      round: r.round,
      completed: r.completed,
      userLoads: r.userLoads.length,
      automaticLoads: r.automaticLoads.length,
      unloads: r.unloads.length,
      firstUses: r.firstUses.length,
    })),
    [
      {
        round: 1,
        completed: true,
        userLoads: 1,
        automaticLoads: 1,
        unloads: 1,
        firstUses: 1,
      },
      {
        round: 2,
        completed: true,
        userLoads: 0,
        automaticLoads: 0,
        unloads: 0,
        firstUses: 0,
      },
      {
        round: 3,
        completed: false,
        userLoads: 1,
        automaticLoads: 1,
        unloads: 1,
        firstUses: 1,
      },
    ],
  );
});

test("interrupted round-end on an empty first round recovers to empty completed boundary", async () => {
  const files = createInMemoryEventFiles();
  const root = resolve("isolated-round-seek-repair-empty");
  const sessionId = "synthetic-round-seek-empty";
  const now = fixedClock("2026-12-30T16:00:00.000Z");
  const item = { kind: "tool", id: "tool-empty-follow" };

  const store = await openSessionEvents({ root, sessionId, files, now });
  const liveSeek = createEventLogRoundSeek([]);

  files.interruptNextAppend((text) => text.includes('"type":"round-end"'), 11);
  await assert.rejects(
    recordConfirmed(store, liveSeek, { type: "round-end" }),
    /synthetic interrupted append/,
  );

  const reopened = await openSessionEvents({ root, sessionId, files, now });
  assert.equal(files.truncationCount(), 1);
  assert.equal(files.serialized(), "");
  assertSeekIndexesAgree(
    liveSeek,
    createEventLogRoundSeek(reopened.list()),
    reopened.list(),
    "empty round after reopen",
  );

  await recordConfirmed(reopened, liveSeek, { type: "round-end" });
  await recordConfirmed(reopened, liveSeek, {
    type: "load",
    item,
    cause: "automatic",
  });
  await recordConfirmed(reopened, liveSeek, { type: "use", item });

  const history = reopened.list();
  assertSeekIndexesAgree(
    liveSeek,
    createEventLogRoundSeek(history),
    history,
    "empty round completed with unfinished tail",
  );
  assert.equal(liveSeek.getRound(1).status, "completed");
  assert.equal(liveSeek.getRound(1).events.length, 1);
  assert.equal(liveSeek.getRound(2).status, "unfinished");
  assert.equal(liveSeek.getRound(2).events.length, 2);
});
