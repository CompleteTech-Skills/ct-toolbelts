import test from "node:test";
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
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createEventFiles() {
  const locks = new Map();
  return {
    mkdir: (path) => mkdir(path, { recursive: true }),
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    append: (path, text) => appendFile(path, text, "utf8"),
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

function summarizeLoadCauses(events) {
  return events
    .filter((event) => event.type === "load")
    .map((event) => ({
      round: event.round,
      kind: event.item.kind,
      id: event.item.id,
      cause: event.cause,
    }));
}

async function runDivergentCheckpointScenario(t, { firstToAdvance, label }) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `round-consumers-divergent-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createEventFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 31, 1, 0, tick++));
  const sessionId = `synthetic-divergent-${label}`;
  const openStore = () => openSessionEvents({ root, sessionId, files, now });

  const repeatedSkill = { kind: "skill", id: "synthetic-repeated-skill" };
  const explicitTool = { kind: "tool", id: "synthetic-explicit-tool" };
  const reloadedBelt = { kind: "belt", id: "synthetic-reloaded-belt" };

  const writer = await openStore();
  let readerBeforeFirstUse = await openStore();
  let readerAtRoundBoundary = await openStore();

  // Round 1 opens with a user load; one reader stops right before first use.
  await writer.record({ type: "load", item: repeatedSkill, cause: "user" });
  const initialBeforeFirstUse = await catchUpSessionEvents({
    events: readerBeforeFirstUse,
    checkpoint: [],
  });
  assert.equal(initialBeforeFirstUse.rebuildRequired, false);
  const checkpointBeforeFirstUse = initialBeforeFirstUse.checkpoint;
  assert.equal(checkpointBeforeFirstUse.length, 1);
  assert.equal(checkpointBeforeFirstUse[0].type, "load");
  assert.equal(checkpointBeforeFirstUse[0].cause, "user");

  // Complete round 1 with first use, unload, and a round boundary; the other reader stops here.
  await writer.record({ type: "use", item: repeatedSkill });
  await writer.record({ type: "unload", item: repeatedSkill });
  await writer.record({ type: "round-end" });

  const initialAtBoundary = await catchUpSessionEvents({
    events: readerAtRoundBoundary,
    checkpoint: [],
  });
  assert.equal(initialAtBoundary.rebuildRequired, false);
  const checkpointAtBoundary = initialAtBoundary.checkpoint;
  assert.equal(checkpointAtBoundary.length, 4);
  assert.equal(checkpointAtBoundary.at(-1).type, "round-end");
  assert.equal(checkpointAtBoundary.at(-1).round, 1);

  // Confirm the earlier reader has not moved.
  assert.equal(checkpointBeforeFirstUse.length, 1);

  // Round 2: append an automatic reload, an explicit load, a first use, and an unload.
  await writer.record({
    type: "load",
    item: repeatedSkill,
    cause: "automatic",
  });
  await writer.record({ type: "load", item: explicitTool, cause: "user" });
  assert.notEqual(
    await writer.record({ type: "use", item: explicitTool }),
    null,
  );
  await writer.record({ type: "unload", item: explicitTool });
  await writer.record({ type: "round-end" });

  // Round 3: empty round with no load, unload, or use events.
  await writer.record({ type: "round-end" });

  // Round 4: repeated item in a later lifetime, plus an extra load/use/unload.
  await writer.record({ type: "unload", item: repeatedSkill });
  await writer.record({ type: "load", item: repeatedSkill, cause: "user" });
  // Already used in round 1, so this second lifetime does not record a second first-use.
  assert.equal(await writer.record({ type: "use", item: repeatedSkill }), null);
  await writer.record({ type: "load", item: reloadedBelt, cause: "automatic" });
  assert.notEqual(
    await writer.record({ type: "use", item: reloadedBelt }),
    null,
  );
  await writer.record({ type: "unload", item: reloadedBelt });
  await writer.record({ type: "round-end" });

  // Reopen both readers fresh from their own saved checkpoints.
  readerBeforeFirstUse = await openStore();
  readerAtRoundBoundary = await openStore();

  const savedBeforeFirstUse = checkpointBeforeFirstUse.slice();
  const savedAtBoundary = checkpointAtBoundary.slice();

  const consumers = {
    beforeFirstUse: {
      reader: readerBeforeFirstUse,
      checkpoint: checkpointBeforeFirstUse,
      saved: savedBeforeFirstUse,
    },
    roundBoundary: {
      reader: readerAtRoundBoundary,
      checkpoint: checkpointAtBoundary,
      saved: savedAtBoundary,
    },
  };

  const order =
    firstToAdvance === "roundBoundary"
      ? ["roundBoundary", "beforeFirstUse"]
      : ["beforeFirstUse", "roundBoundary"];

  const results = {};
  const [firstKey, secondKey] = order;

  // Advance only the first consumer and verify the second's checkpoint is untouched.
  const firstConsumer = consumers[firstKey];
  const secondConsumer = consumers[secondKey];
  const firstResult = await catchUpSessionEvents({
    events: firstConsumer.reader,
    checkpoint: firstConsumer.checkpoint,
  });
  results[firstKey] = firstResult;

  assert.equal(firstResult.rebuildRequired, false);
  assert.deepEqual(
    firstResult.newEvents,
    writer.list().slice(firstConsumer.saved.length),
  );
  // Advancing the first consumer must not advance the second's stored checkpoint.
  assert.equal(secondConsumer.checkpoint.length, secondConsumer.saved.length);
  assert.deepEqual(secondConsumer.checkpoint, secondConsumer.saved);

  // Append a final automatic reload in round 5 after the first reader already caught up,
  // before the second reader advances.
  await writer.record({
    type: "load",
    item: explicitTool,
    cause: "automatic",
  });
  // Already used in round 2, so this is not a new first-use.
  assert.equal(await writer.record({ type: "use", item: explicitTool }), null);

  const secondResult = await catchUpSessionEvents({
    events: secondConsumer.reader,
    checkpoint: secondConsumer.checkpoint,
  });
  results[secondKey] = secondResult;

  assert.equal(secondResult.rebuildRequired, false);
  assert.deepEqual(
    secondResult.newEvents,
    writer.list().slice(secondConsumer.saved.length),
  );

  // Catch the first consumer up through the final tail as well.
  const firstFinalResult = await catchUpSessionEvents({
    events: await openStore(),
    checkpoint: firstResult.checkpoint,
  });
  assert.equal(firstFinalResult.rebuildRequired, false);
  assert.deepEqual(firstFinalResult.newEvents, writer.list().slice(-1));
  assert.deepEqual(
    firstFinalResult.checkpoint.slice(0, firstResult.checkpoint.length),
    firstResult.checkpoint,
  );

  // Verify the original checkpoint arrays captured before advancing were never mutated.
  assert.deepEqual(checkpointBeforeFirstUse, savedBeforeFirstUse);
  assert.deepEqual(checkpointAtBoundary, savedAtBoundary);

  // Compare both consumers' reconstructed activity against a fresh uninterrupted replay.
  const freshReplay = await openStore();
  const expectedEvents = freshReplay.list();
  assert.deepEqual(expectedEvents, writer.list());

  const expectedActivity = projectRoundActivity(expectedEvents);
  const firstActivity = projectRoundActivity(firstFinalResult.checkpoint);
  const secondActivity = projectRoundActivity(secondResult.checkpoint);

  assert.deepEqual(firstActivity, expectedActivity);
  assert.deepEqual(secondActivity, expectedActivity);

  // Verify exact round structure including the empty round and repeated item lifetime.
  assert.deepEqual(
    expectedActivity.map((round) => [
      round.round,
      round.completed,
      round.userLoads,
      round.automaticLoads,
      round.unloads,
      round.firstUses,
    ]),
    [
      [1, true, [repeatedSkill], [], [repeatedSkill], [repeatedSkill]],
      [
        2,
        true,
        [explicitTool],
        [repeatedSkill],
        [explicitTool],
        [explicitTool],
      ],
      [3, true, [], [], [], []],
      [
        4,
        true,
        [repeatedSkill],
        [reloadedBelt],
        [repeatedSkill, reloadedBelt],
        [reloadedBelt],
      ],
      [5, false, [], [explicitTool], [], []],
    ],
  );

  // Verify every load cause is preserved for both readers and in their delta streams.
  const expectedCauses = summarizeLoadCauses(expectedEvents);
  assert.deepEqual(expectedCauses, [
    { round: 1, kind: "skill", id: repeatedSkill.id, cause: "user" },
    { round: 2, kind: "skill", id: repeatedSkill.id, cause: "automatic" },
    { round: 2, kind: "tool", id: explicitTool.id, cause: "user" },
    { round: 4, kind: "skill", id: repeatedSkill.id, cause: "user" },
    { round: 4, kind: "belt", id: reloadedBelt.id, cause: "automatic" },
    { round: 5, kind: "tool", id: explicitTool.id, cause: "automatic" },
  ]);

  assert.deepEqual(
    summarizeLoadCauses(firstFinalResult.checkpoint),
    expectedCauses,
  );
  assert.deepEqual(
    summarizeLoadCauses(secondResult.checkpoint),
    expectedCauses,
  );

  // Verify each consumer's delta preserved the exact automatic/user causes it had not seen.
  assert.deepEqual(
    summarizeLoadCauses(results[firstKey].newEvents),
    expectedCauses.filter((entry) => entry.round >= 2 && entry.round <= 4),
  );
  assert.deepEqual(
    summarizeLoadCauses(results[secondKey].newEvents),
    expectedCauses.filter((entry) => entry.round >= 2),
  );
}

test("divergent checkpoints stay isolated when the round-boundary reader advances first", async (t) => {
  await runDivergentCheckpointScenario(t, {
    firstToAdvance: "roundBoundary",
    label: "boundary-first",
  });
});

test("divergent checkpoints stay isolated when the pre-first-use reader advances first", async (t) => {
  await runDivergentCheckpointScenario(t, {
    firstToAdvance: "beforeFirstUse",
    label: "pre-use-first",
  });
});
