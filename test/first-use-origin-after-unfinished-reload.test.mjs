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
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const baseTime = Date.parse("2026-12-30T12:00:00.000Z");
const sharedId = "shared-item";
const sharedSkill = { kind: "skill", id: sharedId };
const sharedTool = { kind: "tool", id: sharedId };
const baselineBelt = { kind: "belt", id: "baseline-item" };
const unusedBelt = { kind: "belt", id: "unused-item" };

// openSessionEvents records only the first use of each item identity per session.
// In round 1, baselineBelt is used so round 1 has completed first-use history,
// while sharedSkill, sharedTool, and unusedBelt stay unused until round 3.
const preRestartCommands = [
  { type: "load", item: baselineBelt, cause: "user" },
  { type: "use", item: baselineBelt },
  { type: "load", item: sharedSkill, cause: "user" },
  { type: "load", item: sharedTool, cause: "user" },
  { type: "load", item: unusedBelt, cause: "user" },
  { type: "round-end" },
  { type: "round-end" },
  { type: "unload", item: sharedSkill },
  { type: "load", item: sharedSkill, cause: "automatic" },
  { type: "use", item: sharedSkill },
  { type: "use", item: sharedTool },
];

const finishingCommand = { type: "round-end" };

async function createTempLog(t, prefix, sessionId) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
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

  async function readPersistedRows() {
    const names = await readdir(root);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.jsonl$/);
    const raw = await readFile(join(root, names[0]), "utf8");
    return raw
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
  }

  return { openLog, readPersistedRows };
}

function assertSyntheticEventShape(events) {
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

test("first-use origin changes match uninterrupted replay after reopening an unfinished reload round", async (t) => {
  const restartedFixture = await createTempLog(
    t,
    "first-use-origin-restart-",
    "synthetic-session-restart",
  );
  const uninterruptedFixture = await createTempLog(
    t,
    "first-use-origin-uninterrupted-",
    "synthetic-session-uninterrupted",
  );

  // Record through first use of both shared-ID items in round 3, before round-end.
  const firstSession = await restartedFixture.openLog();
  for (const command of preRestartCommands) {
    assert.notEqual(await firstSession.record(command), null);
  }
  const persistedBeforeRestart = await restartedFixture.readPersistedRows();
  assertSyntheticEventShape(persistedBeforeRestart);
  assert.deepEqual(persistedBeforeRestart, firstSession.list());

  // Reopen the session after the restart, still inside unfinished round 3.
  const reopenedSession = await restartedFixture.openLog();
  const eventsBeforeEnd = reopenedSession.list();
  assert.deepEqual(eventsBeforeEnd, persistedBeforeRestart);
  assert.equal(eventsBeforeEnd.length, preRestartCommands.length);

  await t.test(
    "reopened unfinished round keeps opening and closing origins distinct",
    () => {
      const round3BeforeEnd = replayRoundOpeningState(eventsBeforeEnd, 3);
      assert.equal(round3BeforeEnd.round, 3);
      assert.equal(round3BeforeEnd.completed, false);
      assert.deepEqual(round3BeforeEnd.opening, [
        { item: baselineBelt, eventPosition: 0, cause: "user" },
        { item: sharedSkill, eventPosition: 2, cause: "user" },
        { item: sharedTool, eventPosition: 3, cause: "user" },
        { item: unusedBelt, eventPosition: 4, cause: "user" },
      ]);
      assert.deepEqual(round3BeforeEnd.added, []);
      assert.deepEqual(round3BeforeEnd.closing, [
        { item: baselineBelt, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 3, cause: "user" },
        { item: unusedBelt, eventPosition: 4, cause: "user" },
        { item: sharedSkill, eventPosition: 8, cause: "automatic" },
      ]);
    },
  );

  await t.test(
    "unresolved round 3 first uses stay separated from completed history",
    async () => {
      assert.throws(
        () => summarizeRoundFirstUseOriginChanges(eventsBeforeEnd, 1, 3),
        TypeError,
      );
      assert.deepEqual(
        await restartedFixture.readPersistedRows(),
        persistedBeforeRestart,
      );

      const completedSummaryBeforeEnd = summarizeRoundFirstUseOriginChanges(
        eventsBeforeEnd,
        1,
        2,
      );
      assert.deepEqual(completedSummaryBeforeEnd.rounds, [
        {
          round: 1,
          groups: [{ cause: "user", loadedRound: 1, items: [baselineBelt] }],
        },
        {
          round: 2,
          groups: [],
        },
      ]);
      assert.deepEqual(completedSummaryBeforeEnd.changes, {
        added: [],
        removed: [{ item: baselineBelt, cause: "user", loadedRound: 1 }],
        returningWithChangedCause: [],
      });
      assert.deepEqual(completedSummaryBeforeEnd.unresolved, [
        {
          item: sharedTool,
          cause: "user",
          loadedRound: 1,
          reason: "unfinished-first-use",
        },
        {
          item: unusedBelt,
          cause: "user",
          loadedRound: 1,
          reason: "awaiting-first-use",
        },
        {
          item: sharedSkill,
          cause: "automatic",
          loadedRound: 3,
          reason: "unfinished-first-use",
        },
      ]);
    },
  );

  // Finish round 3 once on the reopened log.
  assert.notEqual(await reopenedSession.record(finishingCommand), null);
  const completedRows = await restartedFixture.readPersistedRows();
  assertSyntheticEventShape(completedRows);
  assert.deepEqual(completedRows, reopenedSession.list());

  // Run the identical command stream without restarting.
  const uninterruptedSession = await uninterruptedFixture.openLog();
  for (const command of [...preRestartCommands, finishingCommand]) {
    assert.notEqual(await uninterruptedSession.record(command), null);
  }
  const uninterruptedRows = await uninterruptedFixture.readPersistedRows();
  assertSyntheticEventShape(uninterruptedRows);
  assert.deepEqual(uninterruptedRows, uninterruptedSession.list());
  assert.deepEqual(completedRows, uninterruptedRows);

  await t.test(
    "completed restarted replay matches uninterrupted replay for every identity",
    () => {
      for (const round of [1, 2, 3]) {
        assert.deepEqual(
          replayRoundOpeningState(completedRows, round),
          replayRoundOpeningState(uninterruptedRows, round),
        );
      }

      const round3Completed = replayRoundOpeningState(completedRows, 3);
      assert.equal(round3Completed.completed, true);
      assert.deepEqual(round3Completed.opening, [
        { item: baselineBelt, eventPosition: 0, cause: "user" },
        { item: sharedSkill, eventPosition: 2, cause: "user" },
        { item: sharedTool, eventPosition: 3, cause: "user" },
        { item: unusedBelt, eventPosition: 4, cause: "user" },
      ]);
      assert.deepEqual(round3Completed.closing, [
        { item: baselineBelt, eventPosition: 0, cause: "user" },
        { item: sharedTool, eventPosition: 3, cause: "user" },
        { item: unusedBelt, eventPosition: 4, cause: "user" },
        { item: sharedSkill, eventPosition: 8, cause: "automatic" },
      ]);

      const restartedSummary = summarizeRoundFirstUseOriginChanges(
        completedRows,
        1,
        3,
      );
      const uninterruptedSummary = summarizeRoundFirstUseOriginChanges(
        uninterruptedRows,
        1,
        3,
      );
      assert.deepEqual(restartedSummary, uninterruptedSummary);
      assert.deepEqual(restartedSummary.rounds, [
        {
          round: 1,
          groups: [{ cause: "user", loadedRound: 1, items: [baselineBelt] }],
        },
        {
          round: 3,
          groups: [
            { cause: "user", loadedRound: 1, items: [sharedTool] },
            { cause: "automatic", loadedRound: 3, items: [sharedSkill] },
          ],
        },
      ]);
      assert.deepEqual(restartedSummary.changes, {
        added: [
          { item: sharedTool, cause: "user", loadedRound: 1 },
          { item: sharedSkill, cause: "automatic", loadedRound: 3 },
        ],
        removed: [{ item: baselineBelt, cause: "user", loadedRound: 1 }],
        returningWithChangedCause: [],
      });
      assert.deepEqual(restartedSummary.unresolved, [
        {
          item: unusedBelt,
          cause: "user",
          loadedRound: 1,
          reason: "awaiting-first-use",
        },
      ]);
      assert.equal(Object.isFrozen(restartedSummary), true);
      assert.equal(Object.isFrozen(restartedSummary.rounds[1].groups), true);
      assert.equal(Object.isFrozen(restartedSummary.unresolved), true);
    },
  );
});
