import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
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
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const fixedTime = "2026-12-30T12:00:00.000Z";
const fixedNow = () => new Date(fixedTime);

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

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-openings-after-item-turnover-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function expectedOpeningFromTurnover(roundTurnover) {
  return roundTurnover.carriedOut
    .filter((entry) => entry.carriedToNextRound)
    .map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
    }));
}

function actualOpeningProjection(entries, events) {
  return entries.map((entry) => ({
    item: entry.item,
    cause: entry.cause,
    loadedRound: events[entry.eventPosition].round,
  }));
}

function assertOnlyTypedEventFields(rawEvents) {
  const allowedFields = {
    load: ["cause", "item", "round", "time", "type"],
    unload: ["item", "round", "time", "type"],
    use: ["item", "round", "time", "type"],
    "round-end": ["round", "time", "type"],
  };
  for (const event of rawEvents) {
    assert.ok(Object.hasOwn(allowedFields, event.type));
    assert.deepEqual(Object.keys(event).sort(), allowedFields[event.type]);
    if (event.item !== undefined) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
    assert.equal(event.time, fixedTime);
  }
}

test("round openings match surviving item turnover lifetimes across reload, empty round, reused ID, and unfinished finish", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-round-openings-after-turnover";
  const reopen = () =>
    openSessionEvents({ root, sessionId, files, now: fixedNow });

  const turnoverItem = { kind: "skill", id: "turnover-skill" };
  const sharedTool = { kind: "tool", id: "shared-id" };
  const sharedSkill = { kind: "skill", id: "shared-id" };
  const finalBelt = { kind: "belt", id: "final-belt" };

  // Round 1: user load is used, unloaded, then automatically reloaded before round end.
  // Another unused item is loaded and carried across subsequent rounds.
  let session = await reopen();
  await session.record({ type: "load", item: turnoverItem, cause: "user" });
  await session.record({ type: "load", item: sharedTool, cause: "user" });
  await session.record({ type: "use", item: turnoverItem });
  await session.record({ type: "unload", item: turnoverItem });
  await session.record({
    type: "load",
    item: turnoverItem,
    cause: "automatic",
  });
  await session.record({ type: "round-end" });

  // Round 2: empty round carrying surviving lifetimes unchanged.
  await session.record({ type: "round-end" });

  // Round 3: reuse the carried unused tool's ID for a different kind.
  await session.record({ type: "load", item: sharedSkill, cause: "automatic" });
  await session.record({ type: "use", item: sharedSkill });
  await session.record({ type: "round-end" });

  // Round 4: unfinished final round with both a new load and an unload.
  await session.record({ type: "load", item: finalBelt, cause: "user" });
  await session.record({ type: "unload", item: turnoverItem });

  // Reopen the persisted log before finishing round 4.
  session = await reopen();
  const eventsBeforeFinish = session.list();
  const summaryBeforeFinish = summarizeRoundItemTurnover(eventsBeforeFinish);

  assert.equal(summaryBeforeFinish.completedRounds, 3);
  assert.equal(summaryBeforeFinish.currentRound, 4);
  assert.equal(summaryBeforeFinish.rounds.length, 3);
  assert.ok(summaryBeforeFinish.unfinished !== null);
  assert.equal(summaryBeforeFinish.unfinished.round, 4);
  assert.equal(summaryBeforeFinish.unfinished.completed, false);

  // Confirm round 1 separated the unloaded user lifetime from the automatic reload.
  const round1Turnover = summaryBeforeFinish.rounds[0];
  assert.deepEqual(round1Turnover.loadedAndRemoved, [
    {
      item: turnoverItem,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: 1,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: true,
      carriedFromPreviousRound: false,
      carriedToNextRound: false,
    },
  ]);
  assert.deepEqual(expectedOpeningFromTurnover(round1Turnover), [
    { item: sharedTool, cause: "user", loadedRound: 1 },
    { item: turnoverItem, cause: "automatic", loadedRound: 1 },
  ]);

  // Confirm empty round 2 preserved surviving lifetimes without additions or removals.
  const round2Turnover = summaryBeforeFinish.rounds[1];
  assert.deepEqual(round2Turnover.arrived, []);
  assert.deepEqual(round2Turnover.departed, []);
  assert.deepEqual(round2Turnover.loadedAndRemoved, []);
  assert.deepEqual(
    expectedOpeningFromTurnover(round2Turnover),
    expectedOpeningFromTurnover(round1Turnover),
  );

  // Confirm round 3 kept the unused tool separate from the reused ID with a different kind.
  const round3Turnover = summaryBeforeFinish.rounds[2];
  assert.deepEqual(expectedOpeningFromTurnover(round3Turnover), [
    { item: sharedTool, cause: "user", loadedRound: 1 },
    { item: turnoverItem, cause: "automatic", loadedRound: 1 },
    { item: sharedSkill, cause: "automatic", loadedRound: 3 },
  ]);
  assert.equal(round3Turnover.carriedOut[0].usedInSession, false);
  assert.equal(round3Turnover.carriedOut[2].usedInSession, true);

  // Check every completed boundary and the unfinished round 4 opening.
  const openingsBeforeFinish = {};
  for (let round = 1; round <= 4; round++) {
    openingsBeforeFinish[round] = replayRoundOpeningState(
      eventsBeforeFinish,
      round,
    );
  }

  assert.deepEqual(openingsBeforeFinish[1].opening, []);
  for (let completedRound = 1; completedRound <= 3; completedRound++) {
    const turnover = summaryBeforeFinish.rounds[completedRound - 1];
    const expectedNextOpening = expectedOpeningFromTurnover(turnover);
    const closing = openingsBeforeFinish[completedRound].closing;
    const nextOpening = openingsBeforeFinish[completedRound + 1].opening;

    assert.equal(openingsBeforeFinish[completedRound].completed, true);
    assert.deepEqual(
      closing,
      nextOpening,
      `round ${completedRound} closing must equal round ${completedRound + 1} opening`,
    );
    assert.deepEqual(
      actualOpeningProjection(nextOpening, eventsBeforeFinish),
      expectedNextOpening,
      `round ${completedRound + 1} opening must match surviving lifetimes from round ${completedRound}`,
    );
  }

  assert.equal(openingsBeforeFinish[4].completed, false);
  assert.deepEqual(
    actualOpeningProjection(
      openingsBeforeFinish[4].closing,
      eventsBeforeFinish,
    ),
    summaryBeforeFinish.unfinished.carriedOut.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
    })),
  );
  assert.deepEqual(
    actualOpeningProjection(
      openingsBeforeFinish[4].closing,
      eventsBeforeFinish,
    ),
    [
      { item: sharedTool, cause: "user", loadedRound: 1 },
      { item: sharedSkill, cause: "automatic", loadedRound: 3 },
      { item: finalBelt, cause: "user", loadedRound: 4 },
    ],
  );

  // Finish round 4 and reopen again.
  await session.record({ type: "round-end" });
  session = await reopen();
  const eventsAfterFinish = session.list();
  const summaryAfterFinish = summarizeRoundItemTurnover(eventsAfterFinish);

  assert.equal(summaryAfterFinish.completedRounds, 4);
  assert.equal(summaryAfterFinish.currentRound, 5);
  assert.equal(summaryAfterFinish.unfinished, null);

  // Earlier openings (rounds 1 through 4) must remain completely unchanged.
  for (let round = 1; round <= 4; round++) {
    const replayAfter = replayRoundOpeningState(eventsAfterFinish, round);
    assert.deepEqual(
      replayAfter.opening,
      openingsBeforeFinish[round].opening,
      `round ${round} opening must stay stable when round 4 finishes`,
    );
    if (round < 4) {
      assert.deepEqual(replayAfter, openingsBeforeFinish[round]);
    } else {
      assert.equal(replayAfter.completed, true);
      assert.deepEqual(replayAfter.closing, openingsBeforeFinish[4].closing);
    }
  }

  // Verify the newly completed handoff from round 4 to round 5.
  const round4Replay = replayRoundOpeningState(eventsAfterFinish, 4);
  const round5Replay = replayRoundOpeningState(eventsAfterFinish, 5);
  assert.deepEqual(round4Replay.closing, round5Replay.opening);
  assert.deepEqual(
    actualOpeningProjection(round5Replay.opening, eventsAfterFinish),
    expectedOpeningFromTurnover(summaryAfterFinish.rounds[3]),
  );

  // Verify the persisted log accepts CRLF splitting and contains only typed fields.
  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const rawEvents = rawText
    .replaceAll("\n", "\r\n")
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assertOnlyTypedEventFields(rawEvents);
  assert.deepEqual(summarizeRoundItemTurnover(rawEvents), summaryAfterFinish);
});

test("rejects conversation text fields without echoing them and rejects missing future rounds", () => {
  const marker = "synthetic-conversation-text-marker";
  const item = { kind: "skill", id: "typed-only" };
  const invalidEvent = {
    type: "load",
    item,
    cause: "user",
    time: fixedTime,
    round: 1,
    text: marker,
  };

  assert.throws(
    () => summarizeRoundItemTurnover([invalidEvent]),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );
  assert.throws(
    () => replayRoundOpeningState([invalidEvent], 1),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );

  const valid = [
    { type: "load", item, cause: "user", time: fixedTime, round: 1 },
    { type: "round-end", time: fixedTime, round: 1 },
  ];
  assert.throws(() => replayRoundOpeningState(valid, 3), RangeError);
});
