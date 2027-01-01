import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";

const fixedTime = "2026-01-01T00:00:00.000Z";
const fixedNow = () => new Date(fixedTime);
const root = resolve("session-events-empty-round-rewrite");

const skillA = { kind: "skill", id: "skill:a" };
const toolB = { kind: "tool", id: "tool:b" };

const load = (item, cause) => ({ type: "load", item, cause });
const use = (item) => ({ type: "use", item });
const endRound = () => ({ type: "round-end" });

function createMemoryFiles() {
  const contents = new Map();
  const locks = new Map();
  let lastPath = null;
  return {
    getLastPath() {
      return lastPath;
    },
    getText(path) {
      return contents.get(path) ?? null;
    },
    setText(path, text) {
      contents.set(path, text);
    },
    files: {
      async mkdir() {},
      async read(path) {
        lastPath = path;
        return contents.get(path) ?? null;
      },
      async append(path, text) {
        lastPath = path;
        contents.set(path, (contents.get(path) ?? "") + text);
      },
      async truncate(path, byteLength) {
        lastPath = path;
        const current = contents.get(path) ?? "";
        const bytes = Buffer.from(current, "utf8");
        contents.set(path, bytes.subarray(0, byteLength).toString("utf8"));
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((done) => {
          release = done;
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
    },
  };
}

async function buildLog(sessionId, inputs) {
  const store = createMemoryFiles();
  const writer = await openSessionEvents({
    root,
    sessionId,
    files: store.files,
    now: fixedNow,
  });
  for (const input of inputs) {
    await writer.record(input);
  }
  const path = store.getLastPath();
  assert.ok(path !== null);
  return {
    store,
    path,
    text: store.getText(path),
    events: writer.list(),
  };
}

function assertMetadataOnly(events) {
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

test("catch-up recovers when an empty completed round moves from before a load to after its first use", async () => {
  const sessionId = "empty-round-rewrite-automatic";
  const original = await buildLog(sessionId, [
    load(skillA, "user"),
    use(skillA),
    endRound(),
    endRound(),
    load(toolB, "automatic"),
    use(toolB),
    endRound(),
  ]);
  const corrected = await buildLog(sessionId, [
    load(skillA, "user"),
    use(skillA),
    endRound(),
    load(toolB, "automatic"),
    use(toolB),
    endRound(),
    endRound(),
  ]);

  assertMetadataOnly(original.events);
  assertMetadataOnly(corrected.events);
  assert.equal(original.events.length, corrected.events.length);
  assert.equal(original.events.length, 7);

  const originalRounds = projectRoundActivity(original.events);
  const correctedRounds = projectRoundActivity(corrected.events);
  assert.equal(originalRounds.at(-1).round, correctedRounds.at(-1).round);
  assert.equal(originalRounds.at(-1).round, 4);
  assert.equal(originalRounds.at(-1).completed, false);
  assert.equal(correctedRounds.at(-1).completed, false);

  // Rewrite the original store to the corrected event log on the same injected files.
  original.store.setText(original.path, corrected.text);

  const consumer = await openSessionEvents({
    root,
    sessionId,
    files: original.store.files,
    now: fixedNow,
  });

  // Checkpoints within the intact prefix (lengths 0..3) yield only new events.
  for (const prefixLength of [0, 1, 2, 3]) {
    const result = await catchUpSessionEvents({
      events: consumer,
      checkpoint: original.events.slice(0, prefixLength),
    });
    assert.equal(result.rebuildRequired, false);
    assert.deepEqual(result.newEvents, corrected.events.slice(prefixLength));
    assert.deepEqual(result.checkpoint, corrected.events);
  }

  // Checkpoints across the divergence (lengths 4..7) require rebuilding.
  let recoveredCheckpoint = null;
  for (const length of [4, 5, 6, 7]) {
    const result = await catchUpSessionEvents({
      events: consumer,
      checkpoint: original.events.slice(0, length),
    });
    assert.equal(result.rebuildRequired, true);
    assert.deepEqual(result.newEvents, []);
    assert.deepEqual(result.checkpoint, corrected.events);
    recoveredCheckpoint = result.checkpoint;
  }

  // Compare recovered round activity with a fresh reader on the corrected log.
  const fresh = await openSessionEvents({
    root,
    sessionId,
    files: original.store.files,
    now: fixedNow,
  });
  const recoveredActivity = projectRoundActivity(recoveredCheckpoint);
  const freshActivity = projectRoundActivity(fresh.list());
  assert.deepEqual(recoveredActivity, freshActivity);
  assert.equal(recoveredActivity.length, 4);
  assert.deepEqual(recoveredActivity[0], {
    round: 1,
    completed: true,
    userLoads: [skillA],
    automaticLoads: [],
    unloads: [],
    firstUses: [skillA],
  });
  assert.deepEqual(recoveredActivity[1], {
    round: 2,
    completed: true,
    userLoads: [],
    automaticLoads: [toolB],
    unloads: [],
    firstUses: [toolB],
  });
  assert.deepEqual(recoveredActivity[2], {
    round: 3,
    completed: true,
    userLoads: [],
    automaticLoads: [],
    unloads: [],
    firstUses: [],
  });
  assert.deepEqual(recoveredActivity[3], {
    round: 4,
    completed: false,
    userLoads: [],
    automaticLoads: [],
    unloads: [],
    firstUses: [],
  });

  // Append another completion and verify the first refresh adds only it,
  // and a second refresh adds nothing.
  const writer = await openSessionEvents({
    root,
    sessionId,
    files: original.store.files,
    now: fixedNow,
  });
  const appended = await writer.record(endRound());
  assert.deepEqual(appended, {
    type: "round-end",
    time: fixedTime,
    round: 4,
  });

  const firstRefresh = await catchUpSessionEvents({
    events: consumer,
    checkpoint: recoveredCheckpoint,
  });
  assert.equal(firstRefresh.rebuildRequired, false);
  assert.deepEqual(firstRefresh.newEvents, [appended]);
  assert.equal(firstRefresh.checkpoint.length, 8);

  const afterCompletion = projectRoundActivity(firstRefresh.checkpoint);
  assert.equal(afterCompletion.length, 5);
  assert.equal(afterCompletion[3].round, 4);
  assert.equal(afterCompletion[3].completed, true);
  assert.deepEqual(afterCompletion[3].userLoads, []);
  assert.deepEqual(afterCompletion[3].automaticLoads, []);
  assert.deepEqual(afterCompletion[3].firstUses, []);
  assert.equal(afterCompletion[4].round, 5);
  assert.equal(afterCompletion[4].completed, false);

  const secondRefresh = await catchUpSessionEvents({
    events: consumer,
    checkpoint: firstRefresh.checkpoint,
  });
  assert.equal(secondRefresh.rebuildRequired, false);
  assert.deepEqual(secondRefresh.newEvents, []);
  assert.deepEqual(secondRefresh.checkpoint, firstRefresh.checkpoint);
  assert.deepEqual(
    projectRoundActivity(secondRefresh.checkpoint),
    afterCompletion,
  );
});

test("catch-up recovers when an empty completed round moves across a user load and its first use", async () => {
  const sessionId = "empty-round-rewrite-user";
  const original = await buildLog(sessionId, [
    load(toolB, "automatic"),
    use(toolB),
    endRound(),
    endRound(),
    load(skillA, "user"),
    use(skillA),
    endRound(),
  ]);
  const corrected = await buildLog(sessionId, [
    load(toolB, "automatic"),
    use(toolB),
    endRound(),
    load(skillA, "user"),
    use(skillA),
    endRound(),
    endRound(),
  ]);

  assertMetadataOnly(original.events);
  assertMetadataOnly(corrected.events);
  assert.equal(original.events.length, corrected.events.length);
  assert.equal(
    projectRoundActivity(original.events).at(-1).round,
    projectRoundActivity(corrected.events).at(-1).round,
  );

  original.store.setText(original.path, corrected.text);

  const consumer = await openSessionEvents({
    root,
    sessionId,
    files: original.store.files,
    now: fixedNow,
  });

  const beforeDivergence = await catchUpSessionEvents({
    events: consumer,
    checkpoint: original.events.slice(0, 3),
  });
  assert.equal(beforeDivergence.rebuildRequired, false);
  assert.deepEqual(beforeDivergence.newEvents, corrected.events.slice(3));

  const acrossDivergence = await catchUpSessionEvents({
    events: consumer,
    checkpoint: original.events.slice(0, 5),
  });
  assert.equal(acrossDivergence.rebuildRequired, true);
  assert.deepEqual(acrossDivergence.newEvents, []);
  assert.deepEqual(acrossDivergence.checkpoint, corrected.events);

  const fresh = await openSessionEvents({
    root,
    sessionId,
    files: original.store.files,
    now: fixedNow,
  });
  const activity = projectRoundActivity(acrossDivergence.checkpoint);
  assert.deepEqual(activity, projectRoundActivity(fresh.list()));
  assert.deepEqual(activity[0].automaticLoads, [toolB]);
  assert.deepEqual(activity[0].firstUses, [toolB]);
  assert.deepEqual(activity[1].userLoads, [skillA]);
  assert.deepEqual(activity[1].firstUses, [skillA]);
  assert.equal(activity[2].round, 3);
  assert.equal(activity[2].completed, true);
  assert.deepEqual(activity[2].userLoads, []);
  assert.deepEqual(activity[2].automaticLoads, []);
  assert.deepEqual(activity[2].firstUses, []);
  assert.equal(activity[3].round, 4);
  assert.equal(activity[3].completed, false);
});
