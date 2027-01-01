import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { basename, join } from "node:path";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  countCommand,
  newStarState,
} from "../packages/core/src/star-message.ts";

const beltA = Object.freeze({ kind: "belt", id: "synthetic-belt-a" });
const skillA = Object.freeze({ kind: "skill", id: "synthetic-skill-a" });
const toolA = Object.freeze({ kind: "tool", id: "synthetic-tool-a" });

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
    await mkdtemp(join(tmpdir(), "event-reopen-two-consumers-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function makeClock(startIso = "2026-12-30T10:00:00.000Z") {
  let tick = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + tick++ * 1000);
}

function expectedKeysForType(type) {
  if (type === "load") return ["cause", "item", "round", "time", "type"];
  if (type === "unload" || type === "use")
    return ["item", "round", "time", "type"];
  if (type === "round-end") return ["round", "time", "type"];
  assert.fail(`Unexpected event type: ${String(type)}`);
}

async function inspectSavedLog(root, sessionId, expectedCount) {
  const expectedFile = `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`;
  const entries = await readdir(root);
  assert.deepEqual(entries, [expectedFile]);

  const rawPath = join(root, expectedFile);
  assert.equal(basename(rawPath), expectedFile);

  const raw = await readFile(rawPath, "utf8");
  assert.equal(raw.endsWith("\n"), true);
  assert.equal(raw.includes(sessionId), false);

  const normalizedLines = raw.split(/\r?\n/);
  assert.equal(normalizedLines.at(-1), "");
  const lines = normalizedLines.slice(0, -1);
  assert.equal(lines.length, expectedCount);

  const parsed = lines.map((line) => {
    assert.ok(line.length > 0);
    const record = JSON.parse(line);
    assert.deepEqual(
      Object.keys(record).sort(),
      expectedKeysForType(record.type),
    );
    assert.equal(typeof record.time, "string");
    assert.equal(new Date(record.time).toISOString(), record.time);
    assert.equal(Number.isSafeInteger(record.round) && record.round >= 1, true);
    if ("item" in record) {
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
      assert.ok(["skill", "tool", "belt"].includes(record.item.kind));
      assert.equal(typeof record.item.id, "string");
    }
    if (record.type === "load") {
      assert.ok(record.cause === "user" || record.cause === "automatic");
    }
    return record;
  });

  return { raw, parsed };
}

function replayCommandCounts(events, boundaries) {
  let state = { ...newStarState };
  const results = [];
  for (const boundary of boundaries) {
    const slice = events.slice(boundary.start, boundary.end);
    const previousUses = state.uses;
    const step = countCommand(state, slice);
    assert.equal(state.uses, previousUses);
    state = step.state;
    results.push({
      id: boundary.id,
      counted: step.counted,
      uses: state.uses,
    });
  }
  return results;
}

const syntheticCommands = [
  {
    id: "cmd-1-user-load-and-first-use",
    reopenAfter: false,
    events: [
      { type: "load", item: beltA, cause: "user" },
      { type: "load", item: skillA, cause: "user" },
      { type: "use", item: skillA },
      { type: "use", item: skillA },
    ],
    expectedStoredCount: 3,
    expectedDuplicates: 1,
  },
  {
    id: "cmd-2-auto-reload-and-repeat-use",
    reopenAfter: false,
    events: [
      { type: "load", item: toolA, cause: "automatic" },
      { type: "use", item: skillA },
      { type: "use", item: toolA },
    ],
    expectedStoredCount: 2,
    expectedDuplicates: 1,
  },
  {
    id: "cmd-3-unload-and-round-end",
    reopenAfter: true,
    events: [{ type: "unload", item: skillA }, { type: "round-end" }],
    expectedStoredCount: 2,
    expectedDuplicates: 0,
  },
  {
    id: "cmd-4-auto-reload-only",
    reopenAfter: true,
    events: [
      { type: "load", item: skillA, cause: "automatic" },
      { type: "use", item: skillA },
    ],
    expectedStoredCount: 1,
    expectedDuplicates: 1,
  },
  {
    id: "cmd-5-remove-and-round-end",
    reopenAfter: true,
    events: [{ type: "unload", item: skillA }, { type: "round-end" }],
    expectedStoredCount: 2,
    expectedDuplicates: 0,
  },
  {
    id: "cmd-6-user-return-and-use",
    reopenAfter: false,
    events: [
      { type: "load", item: skillA, cause: "user" },
      { type: "use", item: skillA },
      { type: "use", item: beltA },
    ],
    expectedStoredCount: 2,
    expectedDuplicates: 1,
  },
  {
    id: "cmd-7-user-load-and-round-end",
    reopenAfter: true,
    events: [
      { type: "load", item: toolA, cause: "user" },
      { type: "use", item: toolA },
      { type: "round-end" },
    ],
    expectedStoredCount: 2,
    expectedDuplicates: 1,
  },
];

const handwrittenRounds = [
  {
    round: 1,
    completed: true,
    userLoads: [beltA, skillA],
    automaticLoads: [toolA],
    unloads: [skillA],
    firstUses: [skillA, toolA],
  },
  {
    round: 2,
    completed: true,
    userLoads: [],
    automaticLoads: [skillA],
    unloads: [skillA],
    firstUses: [],
  },
  {
    round: 3,
    completed: true,
    userLoads: [skillA, toolA],
    automaticLoads: [],
    unloads: [],
    firstUses: [beltA],
  },
  {
    round: 4,
    completed: false,
    userLoads: [],
    automaticLoads: [],
    unloads: [],
    firstUses: [],
  },
];

const handwrittenCounts = [
  { id: "cmd-1-user-load-and-first-use", counted: true, uses: 1 },
  { id: "cmd-2-auto-reload-and-repeat-use", counted: false, uses: 1 },
  { id: "cmd-3-unload-and-round-end", counted: false, uses: 1 },
  { id: "cmd-4-auto-reload-only", counted: false, uses: 1 },
  { id: "cmd-5-remove-and-round-end", counted: false, uses: 1 },
  { id: "cmd-6-user-return-and-use", counted: true, uses: 2 },
  { id: "cmd-7-user-load-and-round-end", counted: true, uses: 3 },
];

async function runScenario({ root, sessionId, reopenBetweenWrites }) {
  const files = createTempEventFiles();
  const now = makeClock();
  let store = await openSessionEvents({ root, sessionId, files, now });
  const boundaries = [];
  let cursor = 0;

  for (const command of syntheticCommands) {
    const start = cursor;
    let duplicates = 0;
    for (const event of command.events) {
      const saved = await store.record(event);
      if (saved === null) {
        duplicates++;
      } else {
        cursor++;
      }
    }
    assert.equal(cursor - start, command.expectedStoredCount, command.id);
    assert.equal(duplicates, command.expectedDuplicates, command.id);
    boundaries.push({ id: command.id, start, end: cursor });

    if (reopenBetweenWrites && command.reopenAfter) {
      store = await openSessionEvents({ root, sessionId, files, now });
    }
  }

  const recovered = reopenBetweenWrites
    ? (await openSessionEvents({ root, sessionId, files, now })).list()
    : store.list();

  return { recovered, boundaries };
}

test("reopening at round boundaries gives the same facts to projectRoundActivity and countCommand", async (t) => {
  const uninterruptedRoot = await createTempRoot(t);
  const reopenedRoot = await createTempRoot(t);
  const sessionId = "synthetic-reopen-session-alpha";

  const uninterrupted = await runScenario({
    root: uninterruptedRoot,
    sessionId,
    reopenBetweenWrites: false,
  });
  const reopened = await runScenario({
    root: reopenedRoot,
    sessionId,
    reopenBetweenWrites: true,
  });

  assert.deepEqual(reopened.boundaries, uninterrupted.boundaries);
  assert.deepEqual(reopened.recovered, uninterrupted.recovered);

  const uninterruptedRounds = projectRoundActivity(uninterrupted.recovered);
  const reopenedRounds = projectRoundActivity(reopened.recovered);
  assert.deepEqual(uninterruptedRounds, handwrittenRounds);
  assert.deepEqual(reopenedRounds, handwrittenRounds);
  assert.deepEqual(reopenedRounds, uninterruptedRounds);

  const uninterruptedCounts = replayCommandCounts(
    uninterrupted.recovered,
    uninterrupted.boundaries,
  );
  const reopenedCounts = replayCommandCounts(
    reopened.recovered,
    reopened.boundaries,
  );
  assert.deepEqual(uninterruptedCounts, handwrittenCounts);
  assert.deepEqual(reopenedCounts, handwrittenCounts);
  assert.deepEqual(reopenedCounts, uninterruptedCounts);

  const uninterruptedLog = await inspectSavedLog(
    uninterruptedRoot,
    sessionId,
    14,
  );
  const reopenedLog = await inspectSavedLog(reopenedRoot, sessionId, 14);
  assert.equal(reopenedLog.raw, uninterruptedLog.raw);
  assert.deepEqual(reopenedLog.parsed, uninterruptedLog.parsed);
});

test("refused use of an unloaded item leaves recovered round activity and command counts unchanged", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = makeClock("2026-12-30T11:00:00.000Z");
  const sessionId = "synthetic-reopen-refused-use";

  let store = await openSessionEvents({ root, sessionId, files, now });
  const boundaries = [];

  await store.record({ type: "load", item: skillA, cause: "user" });
  boundaries.push({ id: "load-skill", start: 0, end: 1 });

  await store.record({ type: "unload", item: skillA });
  await store.record({ type: "round-end" });
  boundaries.push({ id: "unload-and-end", start: 1, end: 3 });

  store = await openSessionEvents({ root, sessionId, files, now });
  const before = await inspectSavedLog(root, sessionId, 3);

  await assert.rejects(
    () => store.record({ type: "use", item: skillA }),
    /Cannot use an item that is not loaded/,
  );

  const after = await inspectSavedLog(root, sessionId, 3);
  assert.equal(after.raw, before.raw);

  const recovered = (
    await openSessionEvents({ root, sessionId, files, now })
  ).list();
  assert.deepEqual(projectRoundActivity(recovered), [
    {
      round: 1,
      completed: true,
      userLoads: [skillA],
      automaticLoads: [],
      unloads: [skillA],
      firstUses: [],
    },
    {
      round: 2,
      completed: false,
      userLoads: [],
      automaticLoads: [],
      unloads: [],
      firstUses: [],
    },
  ]);
  assert.deepEqual(replayCommandCounts(recovered, boundaries), [
    { id: "load-skill", counted: true, uses: 1 },
    { id: "unload-and-end", counted: false, uses: 1 },
  ]);
});
