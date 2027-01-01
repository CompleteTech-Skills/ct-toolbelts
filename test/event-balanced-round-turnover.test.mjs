import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const baseTime = Date.parse("2026-12-30T12:00:00.000Z");

async function createEventStoreFixture(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-balanced-turnover-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  let tick = 0;
  const now = () => new Date(baseTime + tick++ * 1000);

  function openLog() {
    const files = nodeEventFiles();
    // Directory privacy checks require POSIX permissions.
    if (process.platform === "win32") {
      files.mkdir = async (path) => {
        await mkdir(path, { recursive: true });
      };
    }
    return openSessionEvents({ root, sessionId, files, now });
  }

  async function assertSupportedMetadata(events) {
    const names = await readdir(root);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.jsonl$/);
    const raw = await readFile(join(root, names[0]), "utf8");
    const rows = raw
      .trimEnd()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.deepEqual(rows, events);

    for (const event of events) {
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

  async function reopenAndCompare(expectedCount, snapshotBefore) {
    const reopened = await openLog();
    const history = reopened.list();
    assert.equal(history.length, expectedCount);
    await assertSupportedMetadata(history);

    if (snapshotBefore) {
      assert.deepEqual(history, snapshotBefore.history);
      assert.deepEqual(
        summarizeRoundItemTurnover(history),
        snapshotBefore.turnover,
      );
      assert.deepEqual(
        summarizeReloadUseOrigin(history),
        snapshotBefore.reloadOrigin,
      );
      for (const [round, state] of snapshotBefore.openings) {
        assert.deepEqual(replayRoundOpeningState(history, round), state);
      }
      if (snapshotBefore.firstUseComparison) {
        const { previousRound, currentRound, result } =
          snapshotBefore.firstUseComparison;
        assert.deepEqual(
          summarizeRoundFirstUseOriginChanges(
            history,
            previousRound,
            currentRound,
          ),
          result,
        );
      }
    }

    return { log: reopened, history };
  }

  return { openLog, reopenAndCompare };
}

function captureProjections(history, roundCount, firstUsePair = null) {
  const openings = new Map();
  for (let round = 1; round <= roundCount; round++) {
    openings.set(round, replayRoundOpeningState(history, round));
  }
  const firstUseComparison = firstUsePair
    ? {
        previousRound: firstUsePair[0],
        currentRound: firstUsePair[1],
        result: summarizeRoundFirstUseOriginChanges(
          history,
          firstUsePair[0],
          firstUsePair[1],
        ),
      }
    : null;
  return {
    history,
    openings,
    turnover: summarizeRoundItemTurnover(history),
    reloadOrigin: summarizeReloadUseOrigin(history),
    firstUseComparison,
  };
}

function assertClosingMatchesCarriedOut(openingState, turnoverRound) {
  assert.equal(openingState.round, turnoverRound.round);
  assert.equal(openingState.completed, turnoverRound.completed);
  assert.deepEqual(
    openingState.closing.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
    })),
    turnoverRound.carriedOut.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
    })),
  );
}

test("balanced round turnover replaces original lifetimes across reopened boundaries including an empty round", async (t) => {
  const skill = Object.freeze({ kind: "skill", id: "shared-item" });
  const tool = Object.freeze({ kind: "tool", id: "shared-item" });
  const belt = Object.freeze({ kind: "belt", id: "tail-belt" });

  // Hand-written table of expected load positions for each round.
  const expectedOpenings = [
    {
      round: 1,
      completed: true,
      opening: [],
      added: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
      closing: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
    },
    {
      round: 2,
      completed: true,
      opening: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
      added: [],
      closing: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
    },
    {
      round: 3,
      completed: true,
      opening: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
      added: [],
      closing: [
        { item: skill, eventPosition: 8, cause: "automatic" },
        { item: tool, eventPosition: 9, cause: "user" },
      ],
    },
    {
      round: 4,
      completed: true,
      opening: [
        { item: skill, eventPosition: 8, cause: "automatic" },
        { item: tool, eventPosition: 9, cause: "user" },
      ],
      added: [],
      closing: [
        { item: skill, eventPosition: 13, cause: "user" },
        { item: tool, eventPosition: 14, cause: "automatic" },
      ],
    },
    {
      round: 5,
      completed: false,
      opening: [
        { item: skill, eventPosition: 13, cause: "user" },
        { item: tool, eventPosition: 14, cause: "automatic" },
      ],
      added: [{ item: belt, eventPosition: 18, cause: "user" }],
      closing: [
        { item: tool, eventPosition: 14, cause: "automatic" },
        { item: skill, eventPosition: 17, cause: "automatic" },
        { item: belt, eventPosition: 18, cause: "user" },
      ],
    },
  ];

  const { openLog, reopenAndCompare } = await createEventStoreFixture(
    t,
    "balanced-turnover-session-001",
  );

  // Round 1: initial user skill load, automatic tool load, first use of skill only.
  let log = await openLog();
  await log.record({ type: "load", item: skill, cause: "user" }); // 0
  await log.record({ type: "load", item: tool, cause: "automatic" }); // 1
  await log.record({ type: "use", item: skill }); // 2
  // Duplicate use and unloaded use are refused without altering the log.
  assert.equal(await log.record({ type: "use", item: skill }), null);
  await assert.rejects(() => log.record({ type: "use", item: belt }), /loaded/);
  await log.record({ type: "round-end" }); // 3

  let snap = captureProjections(log.list(), 1);
  assert.deepEqual(snap.openings.get(1), expectedOpenings[0]);
  ({ log } = await reopenAndCompare(4, snap));

  // Round 2: empty round carrying both initial lifetimes unchanged.
  await log.record({ type: "round-end" }); // 4
  snap = captureProjections(log.list(), 2, [1, 2]);
  assert.deepEqual(snap.openings.get(2), expectedOpenings[1]);
  assert.equal(snap.turnover.rounds[1].counts.arrived, 0);
  assert.equal(snap.turnover.rounds[1].counts.departed, 0);
  assert.equal(snap.turnover.rounds[1].counts.carriedOut, 2);
  ({ log } = await reopenAndCompare(5, snap));

  // Round 3: tool first use carried from round 1, then replace both lifetimes with alternating causes.
  await log.record({ type: "use", item: tool }); // 5
  await log.record({ type: "unload", item: skill }); // 6
  await log.record({ type: "unload", item: tool }); // 7
  await log.record({ type: "load", item: skill, cause: "automatic" }); // 8
  await log.record({ type: "load", item: tool, cause: "user" }); // 9
  await log.record({ type: "round-end" }); // 10

  snap = captureProjections(log.list(), 3, [1, 3]);
  assert.deepEqual(snap.openings.get(3), expectedOpenings[2]);
  ({ log } = await reopenAndCompare(11, snap));

  // Round 4: replace round 3 lifetimes with alternating causes again.
  await log.record({ type: "unload", item: skill }); // 11
  await log.record({ type: "unload", item: tool }); // 12
  await log.record({ type: "load", item: skill, cause: "user" }); // 13
  await log.record({ type: "load", item: tool, cause: "automatic" }); // 14
  await log.record({ type: "round-end" }); // 15

  snap = captureProjections(log.list(), 4, [1, 3]);
  assert.deepEqual(snap.openings.get(4), expectedOpenings[3]);
  ({ log } = await reopenAndCompare(16, snap));

  // Round 5: unfinished tail replacing skill with automatic cause and adding a used belt.
  await log.record({ type: "unload", item: skill }); // 16
  await log.record({ type: "load", item: skill, cause: "automatic" }); // 17
  await log.record({ type: "load", item: belt, cause: "user" }); // 18
  await log.record({ type: "use", item: belt }); // 19

  snap = captureProjections(log.list(), 5, [1, 3]);
  const { history } = await reopenAndCompare(20, snap);

  // Verify every round opening/closing matches the hand-written table of load positions.
  for (const expected of expectedOpenings) {
    const actual = replayRoundOpeningState(history, expected.round);
    assert.deepEqual(actual, expected);
    for (const entry of [
      ...actual.opening,
      ...actual.added,
      ...actual.closing,
    ]) {
      const origin = history[entry.eventPosition];
      assert.equal(origin.type, "load");
      assert.deepEqual(origin.item, entry.item);
      assert.equal(origin.cause, entry.cause);
    }
  }

  // Every completed round closes with exactly 2 loaded items, and none of the original positions survives.
  const turnover = summarizeRoundItemTurnover(history);
  assert.equal(turnover.completedRounds, 4);
  assert.equal(turnover.currentRound, 5);
  for (let index = 0; index < turnover.rounds.length; index++) {
    const round = turnover.rounds[index];
    assert.equal(round.counts.carriedOut, 2);
    assertClosingMatchesCarriedOut(expectedOpenings[index], round);
  }
  const originalPositions = new Set(
    expectedOpenings[0].closing.map((entry) => entry.eventPosition),
  );
  for (const surviving of expectedOpenings[3].closing) {
    assert.equal(originalPositions.has(surviving.eventPosition), false);
  }
  for (const surviving of expectedOpenings[4].closing) {
    assert.equal(originalPositions.has(surviving.eventPosition), false);
  }

  // Check lifetime numbering and session-scoped usage across the shared skill/tool IDs.
  assert.deepEqual(
    turnover.rounds[0].arrived.map((entry) => ({
      item: entry.item,
      lifetime: entry.lifetime,
      cause: entry.cause,
      usedInSession: entry.usedInSession,
    })),
    [
      { item: skill, lifetime: 1, cause: "user", usedInSession: true },
      { item: tool, lifetime: 1, cause: "automatic", usedInSession: false },
    ],
  );
  assert.deepEqual(
    turnover.rounds[2].departed.map((entry) => ({
      item: entry.item,
      lifetime: entry.lifetime,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      unloadedRound: entry.unloadedRound,
    })),
    [
      {
        item: skill,
        lifetime: 1,
        cause: "user",
        loadedRound: 1,
        unloadedRound: 3,
      },
      {
        item: tool,
        lifetime: 1,
        cause: "automatic",
        loadedRound: 1,
        unloadedRound: 3,
      },
    ],
  );
  assert.deepEqual(turnover.rounds[2].counts, {
    arrived: 2,
    departed: 2,
    loadedAndRemoved: 0,
    carriedOut: 2,
    userLoads: 1,
    automaticLoads: 1,
    repeatedLoads: 0,
    firstUses: 1,
  });
  assert.deepEqual(turnover.rounds[3].counts, {
    arrived: 2,
    departed: 2,
    loadedAndRemoved: 0,
    carriedOut: 2,
    userLoads: 1,
    automaticLoads: 1,
    repeatedLoads: 0,
    firstUses: 0,
  });
  assert.ok(turnover.unfinished);
  assert.equal(turnover.unfinished.round, 5);
  assert.equal(turnover.unfinished.completed, false);
  assertClosingMatchesCarriedOut(expectedOpenings[4], turnover.unfinished);
  assert.deepEqual(turnover.unfinished.counts, {
    arrived: 2,
    departed: 1,
    loadedAndRemoved: 0,
    carriedOut: 3,
    userLoads: 1,
    automaticLoads: 1,
    repeatedLoads: 0,
    firstUses: 1,
  });

  // First-use origin report captures carried first use from round 1 and keeps unfinished tail separate.
  const originChanges = summarizeRoundFirstUseOriginChanges(history, 1, 3);
  assert.deepEqual(originChanges, {
    rounds: [
      {
        round: 1,
        groups: [{ cause: "user", loadedRound: 1, items: [skill] }],
      },
      {
        round: 3,
        groups: [{ cause: "automatic", loadedRound: 1, items: [tool] }],
      },
    ],
    changes: {
      added: [{ item: tool, cause: "automatic", loadedRound: 1 }],
      removed: [{ item: skill, cause: "user", loadedRound: 1 }],
      returningWithChangedCause: [],
    },
    unresolved: [
      {
        item: tool,
        cause: "automatic",
        loadedRound: 4,
        reason: "awaiting-first-use",
      },
      {
        item: skill,
        cause: "automatic",
        loadedRound: 5,
        reason: "awaiting-first-use",
      },
      {
        item: belt,
        cause: "user",
        loadedRound: 5,
        reason: "unfinished-first-use",
      },
    ],
  });

  // Reload-use origin summary reconciles against the load-use matrix.
  const reloadOrigin = summarizeReloadUseOrigin(history);
  assert.equal(reloadOrigin.completedRounds, 4);
  assert.equal(reloadOrigin.currentRound, 5);
  assert.equal(reloadOrigin.unfinishedRound, true);
  assert.equal(reloadOrigin.matrixReconciliation.matches, true);
  assert.deepEqual(reloadOrigin.totals, {
    totalLifetimes: 8,
    initialLifetimes: 3,
    transitionCount: 5,
    firstUseAfterUser: 0,
    firstUseAfterAutomatic: 0,
    firstUseInInitial: 3,
    completedUsed: 2,
    completedUnused: 3,
    openUsed: 1,
    openUnused: 2,
    usedTotal: 3,
  });
});

test("every completed round closes balanced with zero lifetimes surviving from the prior round", async (t) => {
  const skill = Object.freeze({ kind: "skill", id: "pair" });
  const tool = Object.freeze({ kind: "tool", id: "pair" });

  const expectedOpenings = [
    {
      round: 1,
      completed: true,
      opening: [],
      added: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
      closing: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
    },
    {
      round: 2,
      completed: true,
      opening: [
        { item: skill, eventPosition: 0, cause: "user" },
        { item: tool, eventPosition: 1, cause: "automatic" },
      ],
      added: [],
      closing: [
        { item: skill, eventPosition: 5, cause: "automatic" },
        { item: tool, eventPosition: 6, cause: "user" },
      ],
    },
    {
      round: 3,
      completed: true,
      opening: [
        { item: skill, eventPosition: 5, cause: "automatic" },
        { item: tool, eventPosition: 6, cause: "user" },
      ],
      added: [],
      closing: [
        { item: skill, eventPosition: 11, cause: "user" },
        { item: tool, eventPosition: 12, cause: "automatic" },
      ],
    },
  ];

  const { openLog, reopenAndCompare } = await createEventStoreFixture(
    t,
    "balanced-turnover-session-002",
  );

  let log = await openLog();
  await log.record({ type: "load", item: skill, cause: "user" }); // 0
  await log.record({ type: "load", item: tool, cause: "automatic" }); // 1
  await log.record({ type: "round-end" }); // 2
  ({ log } = await reopenAndCompare(3, captureProjections(log.list(), 1)));

  await log.record({ type: "unload", item: skill }); // 3
  await log.record({ type: "unload", item: tool }); // 4
  await log.record({ type: "load", item: skill, cause: "automatic" }); // 5
  await log.record({ type: "load", item: tool, cause: "user" }); // 6
  await log.record({ type: "use", item: skill }); // 7
  await log.record({ type: "round-end" }); // 8
  ({ log } = await reopenAndCompare(9, captureProjections(log.list(), 2)));

  await log.record({ type: "unload", item: skill }); // 9
  await log.record({ type: "unload", item: tool }); // 10
  await log.record({ type: "load", item: skill, cause: "user" }); // 11
  await log.record({ type: "load", item: tool, cause: "automatic" }); // 12
  await log.record({ type: "use", item: tool }); // 13
  await log.record({ type: "round-end" }); // 14
  const { history } = await reopenAndCompare(
    15,
    captureProjections(log.list(), 3, [2, 3]),
  );

  const turnover = summarizeRoundItemTurnover(history);
  assert.equal(turnover.completedRounds, 3);
  assert.equal(turnover.unfinished, null);

  for (let index = 0; index < expectedOpenings.length; index++) {
    const actual = replayRoundOpeningState(
      history,
      expectedOpenings[index].round,
    );
    assert.deepEqual(actual, expectedOpenings[index]);
    assert.equal(actual.closing.length, 2);
    assertClosingMatchesCarriedOut(actual, turnover.rounds[index]);
    if (index > 0) {
      const priorPositions = new Set(
        expectedOpenings[index - 1].closing.map((entry) => entry.eventPosition),
      );
      for (const entry of actual.closing) {
        assert.equal(priorPositions.has(entry.eventPosition), false);
      }
    }
  }

  assert.deepEqual(summarizeRoundFirstUseOriginChanges(history, 2, 3), {
    rounds: [
      {
        round: 2,
        groups: [{ cause: "automatic", loadedRound: 2, items: [skill] }],
      },
      {
        round: 3,
        groups: [{ cause: "automatic", loadedRound: 3, items: [tool] }],
      },
    ],
    changes: {
      added: [{ item: tool, cause: "automatic", loadedRound: 3 }],
      removed: [{ item: skill, cause: "automatic", loadedRound: 2 }],
      returningWithChangedCause: [],
    },
    unresolved: [
      {
        item: skill,
        cause: "user",
        loadedRound: 3,
        reason: "awaiting-first-use",
      },
    ],
  });
});
