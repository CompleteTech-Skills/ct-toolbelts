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
import {
  countRecordedCommand,
  openCommandReminderCount,
} from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createIsolatedEventFiles() {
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

function makeLockedMemoryFile(initialState = null) {
  let stored = initialState === null ? null : writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let nextReplaceError = null;
  let beforeRead = null;

  const file = {
    async read() {
      if (beforeRead) {
        const hook = beforeRead;
        beforeRead = null;
        await hook();
      }
      reads += 1;
      return stored;
    },
    async replace(text) {
      if (nextReplaceError) {
        const error = nextReplaceError;
        nextReplaceError = null;
        throw error;
      }
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      locks += 1;
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      activeLocks += 1;
      maxActiveLocks = Math.max(maxActiveLocks, activeLocks);
      try {
        return await action();
      } finally {
        activeLocks -= 1;
        release();
      }
    },
  };

  return {
    file,
    get state() {
      return readStarState(stored);
    },
    get counts() {
      return { reads, replaces, locks, maxActiveLocks };
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
    onNextRead(hook) {
      beforeRead = hook;
    },
  };
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "cmd-reminder-count-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

async function setupSession(t, sessionId, initialStarState = null) {
  const root = await createTempRoot(t);
  const eventFiles = createIsolatedEventFiles();
  const now = createClock();
  const events = await openSessionEvents({
    root,
    sessionId,
    files: eventFiles,
    now,
  });
  const recorder = createCommandEventRecorder(events);
  const store = makeLockedMemoryFile(initialStarState);
  const counter = openCommandReminderCount(store.file);
  return { root, eventFiles, now, events, recorder, store, counter };
}

test("rejects invalid locked files, malformed batches, and invalid helper arguments", async () => {
  assert.throws(() => openCommandReminderCount(null), TypeError);
  assert.throws(
    () =>
      openCommandReminderCount({
        read: async () => null,
        replace: async () => {},
      }),
    TypeError,
  );

  const store = makeLockedMemoryFile();
  const counter = openCommandReminderCount(store.file);

  await assert.rejects(() => counter.recordCommandBatch(null), TypeError);
  await assert.rejects(() => counter.recordCommandBatch("load"), TypeError);
  // Nested arrays would blur command batch boundaries and must be rejected.
  await assert.rejects(
    () =>
      counter.recordCommandBatch([
        [
          {
            type: "load",
            item: { kind: "belt", id: "belt:a" },
            cause: "user",
            time: "2026-12-30T12:00:00.000Z",
            round: 1,
          },
        ],
      ]),
    TypeError,
  );
  await assert.rejects(() => counter.recordCommandBatch([null]), TypeError);
  await assert.rejects(() => counter.recordCommandBatch([{}]), TypeError);
  await assert.rejects(
    () => countRecordedCommand(null, async () => []),
    TypeError,
  );
  await assert.rejects(() => countRecordedCommand(counter, null), TypeError);

  assert.deepEqual(store.counts, {
    reads: 0,
    replaces: 0,
    locks: 0,
    maxActiveLocks: 0,
  });
});

test("interleaves single loads, mixed belts, automatic pins, refusals, searches, first uses, and unloads across reminder boundaries", async (t) => {
  const { events, recorder, store, counter } = await setupSession(
    t,
    "interleaved-boundaries",
  );

  const recordOutcome = (outcome) =>
    countRecordedCommand(counter, () => recorder.recordOutcome(outcome));

  const seenMessages = [];

  // Use 1: single skill load
  const use1 = await recordOutcome({
    command: "load",
    status: "loaded",
    name: "notes",
    cause: "user",
    items: [{ kind: "skill", name: "notes" }],
  });
  assert.equal(use1.counted, true);
  assert.equal(use1.state.uses, 1);
  assert.equal(use1.message, null);

  // Ignored: automatic pin reload
  const replacesAfter1 = store.counts.replaces;
  const autoPin = await recordOutcome({
    command: "load",
    status: "loaded",
    name: "pinned-belt",
    cause: "automatic",
    isBelt: true,
    items: [
      { kind: "skill", name: "pin-skill" },
      { kind: "tool", server: "pin-srv", name: "pin-tool" },
    ],
  });
  assert.equal(autoPin.counted, false);
  assert.equal(autoPin.state.uses, 1);
  assert.equal(autoPin.message, null);
  assert.equal(store.counts.replaces, replacesAfter1);

  // Ignored: refused load
  const refused = await recordOutcome({
    command: "load",
    status: "refused",
    name: "blocked-belt",
    cause: "user",
    isBelt: true,
  });
  assert.equal(refused.counted, false);
  assert.equal(refused.state.uses, 1);
  assert.equal(refused.message, null);
  assert.equal(store.counts.replaces, replacesAfter1);

  // Ignored: search event batch
  const search = await counter.recordCommandBatch([
    { type: "search", time: "2026-12-30T12:00:05.000Z", round: 1 },
  ]);
  assert.equal(search.counted, false);
  assert.equal(search.state.uses, 1);
  assert.equal(search.message, null);
  assert.equal(store.counts.replaces, replacesAfter1);

  // Use 2: mixed belt produces 3 event records but contributes a single use.
  const eventCountBeforeMixed = events.list().length;
  const use2 = await recordOutcome({
    command: "load",
    status: "loaded",
    name: "web-check",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "audit" },
      { kind: "tool", server: "browser", name: "snapshot" },
      { kind: "skill", name: "audit" },
    ],
  });
  assert.equal(events.list().length - eventCountBeforeMixed, 3);
  assert.equal(use2.counted, true);
  assert.equal(use2.state.uses, 2);
  assert.equal(use2.message, null);
  assert.equal(store.counts.replaces, replacesAfter1 + 1);

  // Ignored: first use of skill & tool, and repeat use
  const replacesAfter2 = store.counts.replaces;
  const firstSkillUse = await recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "audit",
  });
  const repeatSkillUse = await recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "audit",
  });
  const firstToolUse = await recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "browser",
    name: "snapshot",
  });
  assert.equal(firstSkillUse.counted, false);
  assert.equal(repeatSkillUse.counted, false);
  assert.equal(firstToolUse.counted, false);
  assert.equal(store.state.uses, 2);
  assert.equal(store.counts.replaces, replacesAfter2);

  // Ignored: unload
  const unloaded = await recordOutcome({
    command: "unload",
    status: "unloaded",
    belts: ["web-check"],
    removed: [
      { kind: "skill", name: "audit" },
      { kind: "tool", server: "browser", name: "snapshot" },
    ],
  });
  assert.equal(unloaded.counted, false);
  assert.equal(unloaded.state.uses, 2);
  assert.equal(store.counts.replaces, replacesAfter2);

  // Uses 3..31: interleave single loads, mixed belts, and non-counting noise
  // near every reminder boundary (5, 10, 15, 20, 25, 30).
  for (let use = 3; use <= 31; use++) {
    const isMixed = use % 3 === 0;
    const result = await recordOutcome({
      command: "load",
      status: "loaded",
      name: isMixed ? `belt-${use}` : `skill-${use}`,
      cause: "user",
      isBelt: isMixed,
      items: isMixed
        ? [
            { kind: "skill", name: `s-${use}` },
            { kind: "tool", server: "srv", name: `t-${use}` },
          ]
        : [{ kind: "skill", name: `s-${use}` }],
    });
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    if (result.message !== null) {
      seenMessages.push([use, result.message]);
    }

    if (use % 5 === 0) {
      const replacesAtBoundary = store.counts.replaces;
      const noiseAuto = await recordOutcome({
        command: "load",
        status: "loaded",
        name: `pin-${use}`,
        cause: "automatic",
        isBelt: true,
        items: [{ kind: "skill", name: `pin-s-${use}` }],
      });
      const noiseRefused = await recordOutcome({
        command: "load",
        status: "refused",
        name: `refused-${use}`,
        cause: "user",
      });
      const noiseSearch = await counter.recordCommandBatch([
        { type: "search", time: "2026-12-30T12:05:00.000Z", round: 1 },
      ]);
      assert.equal(noiseAuto.counted, false);
      assert.equal(noiseRefused.counted, false);
      assert.equal(noiseSearch.counted, false);
      assert.equal(store.counts.replaces, replacesAtBoundary);
    }
  }

  assert.deepEqual(seenMessages, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
  assert.equal(store.state.uses, 31);
});

test("reopen reads persisted state and never replays the full event log", async (t) => {
  const { root, eventFiles, now, recorder, store, counter } =
    await setupSession(t, "reopen-no-replay");

  // Record 4 uses (including a mixed belt with 3 records).
  for (let i = 1; i <= 3; i++) {
    await countRecordedCommand(counter, () =>
      recorder.recordOutcome({
        command: "load",
        status: "loaded",
        name: `single-${i}`,
        cause: "user",
        items: [{ kind: "skill", name: `single-${i}` }],
      }),
    );
  }
  await countRecordedCommand(counter, () =>
    recorder.recordOutcome({
      command: "load",
      status: "loaded",
      name: "mixed-4",
      cause: "user",
      isBelt: true,
      items: [
        { kind: "skill", name: "alpha" },
        { kind: "tool", server: "srv", name: "beta" },
      ],
    }),
  );

  const replacesBeforeReopen = store.counts.replaces;
  assert.equal(replacesBeforeReopen, 4);
  assert.equal(store.state.uses, 4);

  // Reopen both the event log and the reminder counter.
  const reopenedEvents = await openSessionEvents({
    root,
    sessionId: "reopen-no-replay",
    files: eventFiles,
    now,
  });
  assert.equal(reopenedEvents.list().length, 6);

  const reopenedRecorder = createCommandEventRecorder(reopenedEvents);
  const reopenedCounter = openCommandReminderCount(store.file);

  assert.equal((await reopenedCounter.read()).uses, 4);
  assert.equal(store.counts.replaces, replacesBeforeReopen);

  const fifth = await countRecordedCommand(reopenedCounter, () =>
    reopenedRecorder.recordOutcome({
      command: "load",
      status: "loaded",
      name: "after-reopen",
      cause: "user",
      items: [{ kind: "skill", name: "gamma" }],
    }),
  );
  assert.equal(fifth.counted, true);
  assert.equal(fifth.state.uses, 5);
  assert.equal(fifth.message, "ask-tool-belts");
  assert.equal(store.counts.replaces, replacesBeforeReopen + 1);
});

test("concurrent completions serialize through the lock without dropping or merging batches", async (t) => {
  const { recorder, store, counter } = await setupSession(
    t,
    "concurrent-completions",
    { ...newStarState, uses: 4 },
  );
  const secondHandle = openCommandReminderCount(store.file);

  let releaseFirstRead;
  const firstReadStarted = new Promise((resolve) => {
    store.onNextRead(
      () =>
        new Promise((done) => {
          releaseFirstRead = done;
          resolve();
        }),
    );
  });

  const batchA = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "mixed-a",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "one" },
      { kind: "tool", server: "srv", name: "two" },
    ],
  });
  const batchB = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "single-b",
    cause: "user",
    items: [{ kind: "skill", name: "three" }],
  });

  assert.equal(batchA.length, 3);
  assert.equal(batchB.length, 1);

  const pA = counter.recordCommandBatch(batchA);
  await firstReadStarted;
  const pB = secondHandle.recordCommandBatch(batchB);
  releaseFirstRead();

  const [resA, resB] = await Promise.all([pA, pB]);
  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);
  assert.equal(store.state.uses, 6);
  assert.equal(resA.counted, true);
  assert.equal(resA.state.uses, 5);
  assert.equal(resA.message, "ask-tool-belts");
  assert.equal(resB.counted, true);
  assert.equal(resB.state.uses, 6);
  assert.equal(resB.message, null);
});

test("failed write rejects without returning a schedule result or advancing state", async (t) => {
  const { recorder, store, counter } = await setupSession(t, "failed-write", {
    ...newStarState,
    uses: 4,
  });

  let uiResult = "unset";
  store.failNextReplace(new Error("disk full"));
  await assert.rejects(async () => {
    uiResult = await countRecordedCommand(counter, () =>
      recorder.recordOutcome({
        command: "load",
        status: "loaded",
        name: "mixed-fail",
        cause: "user",
        isBelt: true,
        items: [
          { kind: "skill", name: "a" },
          { kind: "tool", server: "srv", name: "b" },
        ],
      }),
    );
  }, /disk full/);

  assert.equal(uiResult, "unset");
  assert.deepEqual(store.state, {
    version: 1,
    uses: 4,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });

  // Next completion succeeds and delivers the reminder after persistence.
  const retry = await countRecordedCommand(counter, () =>
    recorder.recordOutcome({
      command: "load",
      status: "loaded",
      name: "retry-load",
      cause: "user",
      items: [{ kind: "skill", name: "c" }],
    }),
  );
  assert.equal(retry.counted, true);
  assert.equal(retry.state.uses, 5);
  assert.equal(retry.message, "ask-tool-belts");

  // Failed write on recordStar leaves star flags unchanged.
  store.failNextReplace(new Error("read-only"));
  await assert.rejects(() => counter.recordStar("straight-away"), /read-only/);
  assert.equal(store.state.toolBeltsStarred, false);
  assert.equal(store.state.thanked, false);
});

test("preserves both thanks timing options without choosing one", async (t) => {
  await t.test("straight-away thanks once and credits at use 5", async () => {
    const store = makeLockedMemoryFile({ ...newStarState, uses: 4 });
    const counter = openCommandReminderCount(store.file);

    // No default timing may be chosen implicitly.
    await assert.rejects(() => counter.recordStar(undefined), TypeError);
    await assert.rejects(() => counter.recordStar("later"), TypeError);

    const noticed = await counter.recordStar("straight-away");
    assert.deepEqual(noticed, {
      state: {
        version: 1,
        uses: 4,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      },
      message: "thank",
    });

    const reopened = openCommandReminderCount(store.file);
    const replacesBeforeRepeat = store.counts.replaces;
    const repeated = await reopened.recordStar("straight-away");
    assert.equal(repeated.message, null);
    assert.equal(store.counts.replaces, replacesBeforeRepeat);

    const fifth = await reopened.recordCommandBatch([
      {
        type: "load",
        item: { kind: "belt", id: "belt:five" },
        cause: "user",
        time: "2026-12-30T12:00:00.000Z",
        round: 1,
      },
    ]);
    assert.equal(fifth.state.uses, 5);
    assert.equal(fifth.message, "credit-author");
  });

  await t.test(
    "next-fifth-use defers thanks to use 5 and credits at use 10",
    async () => {
      const store = makeLockedMemoryFile({ ...newStarState, uses: 4 });
      const counter = openCommandReminderCount(store.file);

      const noticed = await counter.recordStar("next-fifth-use");
      assert.deepEqual(noticed, {
        state: {
          version: 1,
          uses: 4,
          toolBeltsStarred: true,
          thanked: false,
          dontAskAgain: false,
        },
        message: null,
      });

      const reopened = openCommandReminderCount(store.file);
      const fifth = await reopened.recordCommandBatch([
        {
          type: "load",
          item: { kind: "belt", id: "belt:five" },
          cause: "user",
          time: "2026-12-30T12:00:00.000Z",
          round: 1,
        },
      ]);
      assert.equal(fifth.state.uses, 5);
      assert.equal(fifth.state.thanked, true);
      assert.equal(fifth.message, "thank");

      for (let use = 6; use <= 9; use++) {
        const step = await reopened.recordCommandBatch([
          {
            type: "load",
            item: { kind: "skill", id: `skill:u-${use}` },
            cause: "user",
            time: "2026-12-30T12:00:00.000Z",
            round: 1,
          },
        ]);
        assert.equal(step.state.uses, use);
        assert.equal(step.message, null);
      }
      const tenth = await reopened.recordCommandBatch([
        {
          type: "load",
          item: { kind: "skill", id: "skill:u-10" },
          cause: "user",
          time: "2026-12-30T12:00:00.000Z",
          round: 1,
        },
      ]);
      assert.equal(tenth.state.uses, 10);
      assert.equal(tenth.message, "credit-author");
    },
  );
});

test("copies the incoming batch before waiting on the lock and credits author every fifth use when starred", async () => {
  const store = makeLockedMemoryFile({
    ...newStarState,
    uses: 0,
    toolBeltsStarred: true,
    thanked: true,
  });
  const counter = openCommandReminderCount(store.file);

  let releaseRead;
  const readStarted = new Promise((resolve) => {
    store.onNextRead(
      () =>
        new Promise((done) => {
          releaseRead = done;
          resolve();
        }),
    );
  });

  const mutableBatch = [
    {
      type: "load",
      item: { kind: "belt", id: "belt:one" },
      cause: "user",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
  ];
  const pending = counter.recordCommandBatch(mutableBatch);
  await readStarted;
  mutableBatch.length = 0;
  releaseRead();

  const first = await pending;
  assert.equal(first.counted, true);
  assert.equal(first.state.uses, 1);

  const credited = [];
  for (let use = 2; use <= 30; use++) {
    const res = await counter.recordCommandBatch([
      {
        type: "load",
        item: { kind: "skill", id: `skill:s-${use}` },
        cause: "user",
        time: "2026-12-30T12:00:00.000Z",
        round: 1,
      },
    ]);
    assert.equal(res.state.uses, use);
    if (res.message !== null) credited.push([use, res.message]);
  }
  assert.deepEqual(
    credited,
    [5, 10, 15, 20, 25, 30].map((use) => [use, "credit-author"]),
  );
});
