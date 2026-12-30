import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeMemoryLockedFile(initialState = null) {
  let stored = initialState === null ? null : writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let nextReplaceError = null;
  let beforeRead = null;
  let beforeReplace = null;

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
      if (beforeReplace) {
        const hook = beforeReplace;
        beforeReplace = null;
        await hook(text);
      }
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
    get text() {
      return stored;
    },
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
    onNextReplace(hook) {
      beforeReplace = hook;
    },
  };
}

const userLoad = (kind = "belt", id = "sample-belt") => ({
  type: "load",
  item: { kind, id },
  cause: "user",
  time: "2026-12-30T10:00:00.000Z",
  round: 1,
});

const autoLoad = (kind = "belt", id = "sample-belt") => ({
  type: "load",
  item: { kind, id },
  cause: "automatic",
  time: "2026-12-30T10:00:01.000Z",
  round: 1,
});

test("rejects missing locked file methods", () => {
  assert.throws(() => openStarCommandState(null), TypeError);
  assert.throws(
    () =>
      openStarCommandState({
        read: async () => null,
        replace: async () => {},
      }),
    TypeError,
  );
  assert.throws(
    () =>
      openStarCommandState({
        read: async () => null,
        withLock: async (action) => action(),
      }),
    TypeError,
  );
  assert.throws(
    () =>
      openStarCommandState({
        replace: async () => {},
        withLock: async (action) => action(),
      }),
    TypeError,
  );
});

test("rejects non-array command events without reading or writing", async () => {
  const store = makeMemoryLockedFile();
  const handle = openStarCommandState(store.file);

  await assert.rejects(() => handle.completeCommand(null), TypeError);
  await assert.rejects(() => handle.completeCommand("load"), TypeError);
  assert.deepEqual(store.counts, {
    reads: 0,
    replaces: 0,
    locks: 0,
    maxActiveLocks: 0,
  });
});

test("two handles completing commands near the fifth use serialize through the lock", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 4,
  });
  const handleA = openStarCommandState(store.file);
  const handleB = openStarCommandState(store.file);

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

  const first = handleA.completeCommand([userLoad("belt", "belt-a")]);
  await firstReadStarted;
  const second = handleB.completeCommand([userLoad("belt", "belt-b")]);
  releaseFirstRead();

  const [resA, resB] = await Promise.all([first, second]);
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

test("automatic reload immediately after a reminder does not advance or repeat the reminder", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 4,
  });
  const handle = openStarCommandState(store.file);

  const fifth = await handle.completeCommand([userLoad("belt", "alpha")]);
  assert.equal(fifth.counted, true);
  assert.equal(fifth.state.uses, 5);
  assert.equal(fifth.message, "ask-tool-belts");
  const replacesAfterFifth = store.counts.replaces;

  const reload = await handle.completeCommand([autoLoad("belt", "alpha")]);
  assert.equal(reload.counted, false);
  assert.equal(reload.state.uses, 5);
  assert.equal(reload.message, null);
  assert.equal(store.counts.replaces, replacesAfterFifth);
});

test("a mixed belt command counts once and non-load commands do not write", async () => {
  const store = makeMemoryLockedFile();
  const handle = openStarCommandState(store.file);

  const mixed = await handle.completeCommand([
    userLoad("belt", "mixed-belt"),
    userLoad("skill", "lint"),
    userLoad("tool", "format"),
    autoLoad("skill", "helper"),
    {
      type: "use",
      item: { kind: "tool", id: "format" },
      time: "2026-12-30T10:00:02.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "lint" },
      time: "2026-12-30T10:00:03.000Z",
      round: 1,
    },
    {
      type: "round-end",
      time: "2026-12-30T10:00:04.000Z",
      round: 1,
    },
  ]);

  assert.deepEqual(mixed, {
    state: { ...newStarState, uses: 1 },
    counted: true,
    message: null,
  });
  assert.equal(store.counts.replaces, 1);

  const ignored = await handle.completeCommand([
    autoLoad("belt", "mixed-belt"),
    {
      type: "unload",
      item: { kind: "belt", id: "mixed-belt" },
      time: "2026-12-30T10:00:05.000Z",
      round: 2,
    },
    {
      type: "round-end",
      time: "2026-12-30T10:00:06.000Z",
      round: 2,
    },
  ]);

  assert.deepEqual(ignored, {
    state: { ...newStarState, uses: 1 },
    counted: false,
    message: null,
  });
  assert.equal(store.counts.replaces, 1);
});

test("preserves straight-away thanks timing across restart", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 4,
  });

  const beforeRestart = openStarCommandState(store.file);
  const noticed = await beforeRestart.recordStar("straight-away");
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

  const afterRestart = openStarCommandState(store.file);
  const replacesBeforeRepeat = store.counts.replaces;
  const repeated = await afterRestart.recordStar("straight-away");
  assert.equal(repeated.message, null);
  assert.equal(repeated.state.thanked, true);
  assert.equal(store.counts.replaces, replacesBeforeRepeat);

  const fifth = await afterRestart.completeCommand([userLoad()]);
  assert.equal(fifth.counted, true);
  assert.equal(fifth.state.uses, 5);
  assert.equal(fifth.message, "credit-author");
});

test("preserves next-fifth-use thanks timing across restart", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 4,
  });

  const beforeRestart = openStarCommandState(store.file);
  const noticed = await beforeRestart.recordStar("next-fifth-use");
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

  const afterRestart = openStarCommandState(store.file);
  const fifth = await afterRestart.completeCommand([userLoad()]);
  assert.deepEqual(fifth, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    },
    counted: true,
    message: "thank",
  });

  const afterSecondRestart = openStarCommandState(store.file);
  for (let use = 6; use <= 9; use++) {
    const step = await afterSecondRestart.completeCommand([userLoad()]);
    assert.equal(step.state.uses, use);
    assert.equal(step.message, null);
  }
  const tenth = await afterSecondRestart.completeCommand([userLoad()]);
  assert.equal(tenth.state.uses, 10);
  assert.equal(tenth.message, "credit-author");
});

test("a failed save does not announce a reminder or persist a partial change", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 4,
  });
  const handle = openStarCommandState(store.file);

  store.failNextReplace(new Error("disk full"));
  await assert.rejects(() => handle.completeCommand([userLoad()]), /disk full/);
  assert.deepEqual(store.state, {
    version: 1,
    uses: 4,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });

  const retry = await handle.completeCommand([userLoad()]);
  assert.equal(retry.counted, true);
  assert.equal(retry.state.uses, 5);
  assert.equal(retry.message, "ask-tool-belts");

  store.failNextReplace(new Error("read-only"));
  await assert.rejects(() => handle.recordStar("straight-away"), /read-only/);
  assert.equal(store.state.toolBeltsStarred, false);
  assert.equal(store.state.thanked, false);

  const starRetry = await handle.recordStar("straight-away");
  assert.equal(starRetry.state.toolBeltsStarred, true);
  assert.equal(starRetry.state.thanked, true);
  assert.equal(starRetry.message, "thank");
});

test("follows the full unstarred schedule through use 30 and stops after", async () => {
  const store = makeMemoryLockedFile();
  const handle = openStarCommandState(store.file);
  const reminders = [];

  for (let use = 1; use <= 35; use++) {
    const result = await handle.completeCommand([userLoad()]);
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    if (result.message !== null) reminders.push([use, result.message]);
  }

  assert.deepEqual(reminders, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
});

test("dontAskAgain silences reminders and still persists the count", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 4,
    dontAskAgain: true,
  });
  const handle = openStarCommandState(store.file);

  const fifth = await handle.completeCommand([userLoad()]);
  assert.deepEqual(fifth, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: true,
    },
    counted: true,
    message: null,
  });
  const star = await handle.recordStar("straight-away");
  assert.equal(star.message, null);
  assert.equal(star.state.toolBeltsStarred, true);
  assert.equal(star.state.thanked, false);
});

test("read returns a fresh copy of the current state", async () => {
  const store = makeMemoryLockedFile({
    ...newStarState,
    uses: 3,
  });
  const handle = openStarCommandState(store.file);

  const snapshot = await handle.read();
  snapshot.uses = 999;

  assert.deepEqual(await handle.read(), {
    version: 1,
    uses: 3,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });
});

test("invalid stored state throws without replacing the file", async () => {
  const badStore = {
    text: "{not-json",
    replaces: 0,
    file: {
      async read() {
        return badStore.text;
      },
      async replace(text) {
        badStore.replaces += 1;
        badStore.text = text;
      },
      async withLock(action) {
        return action();
      },
    },
  };
  const handle = openStarCommandState(badStore.file);

  await assert.rejects(() => handle.read(), TypeError);
  await assert.rejects(() => handle.completeCommand([userLoad()]), TypeError);
  await assert.rejects(() => handle.recordStar("straight-away"), TypeError);
  assert.equal(badStore.replaces, 0);
  assert.equal(badStore.text, "{not-json");
});
