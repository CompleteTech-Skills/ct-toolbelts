import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeInstrumentedLockedFile(initialState = null) {
  let stored = initialState === null ? null : writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let nextReplaceError = null;
  let beforeRead = null;
  let activeLabel = null;
  const order = [];
  const labelQueue = [];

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
      const label = labelQueue.length > 0 ? labelQueue.shift() : "unlabeled";
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      activeLocks += 1;
      maxActiveLocks = Math.max(maxActiveLocks, activeLocks);
      activeLabel = label;
      order.push({ phase: "enter", label });
      try {
        return await action();
      } finally {
        order.push({ phase: "exit", label });
        activeLabel = null;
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
    get activeLabel() {
      return activeLabel;
    },
    get order() {
      return order.slice();
    },
    get counts() {
      return { reads, replaces, locks, maxActiveLocks };
    },
    expectNextOperation(label) {
      labelQueue.push(label);
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
    onNextRead(hook) {
      beforeRead = hook;
    },
  };
}

const userLoad = (id = "sample-belt", round = 1) => ({
  type: "load",
  item: { kind: "belt", id },
  cause: "user",
  time: `2026-12-30T10:00:0${round % 10}.000Z`,
  round,
});

function createReadGate(store) {
  let release;
  const entered = new Promise((resolve) => {
    store.onNextRead(
      () =>
        new Promise((done) => {
          release = done;
          resolve();
        }),
    );
  });
  return { entered, release: () => release() };
}

async function advanceUses(handle, fromExclusive, toInclusive) {
  const messages = [];
  for (let use = fromExclusive + 1; use <= toInclusive; use += 1) {
    const result = await handle.completeCommand([userLoad("sample-belt", use)]);
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    messages.push([use, result.message]);
  }
  return messages;
}

function enterOrder(store) {
  return store.order
    .filter((entry) => entry.phase === "enter")
    .map((entry) => entry.label);
}

test("straight-away timing when recordStar serializes before the fifth use", async () => {
  const store = makeInstrumentedLockedFile({
    ...newStarState,
    uses: 4,
  });
  const starHandle = openStarCommandState(store.file);
  const useHandle = openStarCommandState(store.file);

  const gate = createReadGate(store);
  store.expectNextOperation("recordStar");
  const starPromise = starHandle.recordStar("straight-away");
  await gate.entered;

  store.expectNextOperation("completeCommand");
  const fifthPromise = useHandle.completeCommand([userLoad("fifth-belt", 5)]);
  gate.release();

  const [starResult, fifthResult] = await Promise.all([
    starPromise,
    fifthPromise,
  ]);

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);
  assert.deepEqual(enterOrder(store), ["recordStar", "completeCommand"]);
  assert.deepEqual(store.order, [
    { phase: "enter", label: "recordStar" },
    { phase: "exit", label: "recordStar" },
    { phase: "enter", label: "completeCommand" },
    { phase: "exit", label: "completeCommand" },
  ]);

  assert.deepEqual(starResult, {
    state: {
      version: 1,
      uses: 4,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    },
    message: "thank",
  });
  assert.deepEqual(fifthResult, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    },
    counted: true,
    message: "credit-author",
  });

  const reopened = openStarCommandState(store.file);
  assert.deepEqual(await reopened.read(), {
    version: 1,
    uses: 5,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });

  const replacesBeforeRepeat = store.counts.replaces;
  const repeatStar = await reopened.recordStar("straight-away");
  assert.equal(repeatStar.message, null);
  assert.equal(repeatStar.state.thanked, true);
  assert.equal(store.counts.replaces, replacesBeforeRepeat);

  const followUp = await advanceUses(reopened, 5, 15);
  assert.deepEqual(followUp, [
    [6, null],
    [7, null],
    [8, null],
    [9, null],
    [10, "credit-author"],
    [11, null],
    [12, null],
    [13, null],
    [14, null],
    [15, "credit-author"],
  ]);

  const allMessages = [
    starResult.message,
    fifthResult.message,
    repeatStar.message,
    ...followUp.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((message) => message === "thank").length, 1);
});

test("straight-away timing when the fifth use serializes before recordStar", async () => {
  const store = makeInstrumentedLockedFile({
    ...newStarState,
    uses: 4,
  });
  const useHandle = openStarCommandState(store.file);
  const starHandle = openStarCommandState(store.file);

  const gate = createReadGate(store);
  store.expectNextOperation("completeCommand");
  const fifthPromise = useHandle.completeCommand([userLoad("fifth-belt", 5)]);
  await gate.entered;

  store.expectNextOperation("recordStar");
  const starPromise = starHandle.recordStar("straight-away");
  gate.release();

  const [fifthResult, starResult] = await Promise.all([
    fifthPromise,
    starPromise,
  ]);

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);
  assert.deepEqual(enterOrder(store), ["completeCommand", "recordStar"]);
  assert.deepEqual(store.order, [
    { phase: "enter", label: "completeCommand" },
    { phase: "exit", label: "completeCommand" },
    { phase: "enter", label: "recordStar" },
    { phase: "exit", label: "recordStar" },
  ]);

  assert.deepEqual(fifthResult, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    },
    counted: true,
    message: "ask-tool-belts",
  });
  assert.deepEqual(starResult, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    },
    message: "thank",
  });

  const reopened = openStarCommandState(store.file);
  assert.deepEqual(await reopened.read(), {
    version: 1,
    uses: 5,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });

  const replacesBeforeRepeat = store.counts.replaces;
  const repeatStar = await reopened.recordStar("straight-away");
  assert.equal(repeatStar.message, null);
  assert.equal(repeatStar.state.thanked, true);
  assert.equal(store.counts.replaces, replacesBeforeRepeat);

  const followUp = await advanceUses(reopened, 5, 15);
  assert.deepEqual(followUp, [
    [6, null],
    [7, null],
    [8, null],
    [9, null],
    [10, "credit-author"],
    [11, null],
    [12, null],
    [13, null],
    [14, null],
    [15, "credit-author"],
  ]);

  const allMessages = [
    fifthResult.message,
    starResult.message,
    repeatStar.message,
    ...followUp.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((message) => message === "thank").length, 1);
});

test("next-fifth-use timing when recordStar serializes before the fifth use", async () => {
  const store = makeInstrumentedLockedFile({
    ...newStarState,
    uses: 4,
  });
  const starHandle = openStarCommandState(store.file);
  const useHandle = openStarCommandState(store.file);

  const gate = createReadGate(store);
  store.expectNextOperation("recordStar");
  const starPromise = starHandle.recordStar("next-fifth-use");
  await gate.entered;

  store.expectNextOperation("completeCommand");
  const fifthPromise = useHandle.completeCommand([userLoad("fifth-belt", 5)]);
  gate.release();

  const [starResult, fifthResult] = await Promise.all([
    starPromise,
    fifthPromise,
  ]);

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);
  assert.deepEqual(enterOrder(store), ["recordStar", "completeCommand"]);
  assert.deepEqual(store.order, [
    { phase: "enter", label: "recordStar" },
    { phase: "exit", label: "recordStar" },
    { phase: "enter", label: "completeCommand" },
    { phase: "exit", label: "completeCommand" },
  ]);

  assert.deepEqual(starResult, {
    state: {
      version: 1,
      uses: 4,
      toolBeltsStarred: true,
      thanked: false,
      dontAskAgain: false,
    },
    message: null,
  });
  assert.deepEqual(fifthResult, {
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

  const reopened = openStarCommandState(store.file);
  assert.deepEqual(await reopened.read(), {
    version: 1,
    uses: 5,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });

  const replacesBeforeRepeat = store.counts.replaces;
  const repeatStar = await reopened.recordStar("next-fifth-use");
  assert.equal(repeatStar.message, null);
  assert.equal(repeatStar.state.thanked, true);
  assert.equal(store.counts.replaces, replacesBeforeRepeat);

  const followUp = await advanceUses(reopened, 5, 15);
  assert.deepEqual(followUp, [
    [6, null],
    [7, null],
    [8, null],
    [9, null],
    [10, "credit-author"],
    [11, null],
    [12, null],
    [13, null],
    [14, null],
    [15, "credit-author"],
  ]);

  const allMessages = [
    starResult.message,
    fifthResult.message,
    repeatStar.message,
    ...followUp.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((message) => message === "thank").length, 1);
});

test("next-fifth-use timing when the fifth use serializes before recordStar", async () => {
  const store = makeInstrumentedLockedFile({
    ...newStarState,
    uses: 4,
  });
  const useHandle = openStarCommandState(store.file);
  const starHandle = openStarCommandState(store.file);

  const gate = createReadGate(store);
  store.expectNextOperation("completeCommand");
  const fifthPromise = useHandle.completeCommand([userLoad("fifth-belt", 5)]);
  await gate.entered;

  store.expectNextOperation("recordStar");
  const starPromise = starHandle.recordStar("next-fifth-use");
  gate.release();

  const [fifthResult, starResult] = await Promise.all([
    fifthPromise,
    starPromise,
  ]);

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);
  assert.deepEqual(enterOrder(store), ["completeCommand", "recordStar"]);
  assert.deepEqual(store.order, [
    { phase: "enter", label: "completeCommand" },
    { phase: "exit", label: "completeCommand" },
    { phase: "enter", label: "recordStar" },
    { phase: "exit", label: "recordStar" },
  ]);

  assert.deepEqual(fifthResult, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    },
    counted: true,
    message: "ask-tool-belts",
  });
  assert.deepEqual(starResult, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: true,
      thanked: false,
      dontAskAgain: false,
    },
    message: null,
  });

  const reopened = openStarCommandState(store.file);
  assert.deepEqual(await reopened.read(), {
    version: 1,
    uses: 5,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: false,
  });

  const replacesBeforeRepeat = store.counts.replaces;
  const repeatStar = await reopened.recordStar("next-fifth-use");
  assert.equal(repeatStar.message, null);
  assert.equal(repeatStar.state.thanked, false);
  assert.equal(store.counts.replaces, replacesBeforeRepeat);

  const followUp = await advanceUses(reopened, 5, 15);
  assert.deepEqual(followUp, [
    [6, null],
    [7, null],
    [8, null],
    [9, null],
    [10, "thank"],
    [11, null],
    [12, null],
    [13, null],
    [14, null],
    [15, "credit-author"],
  ]);

  const allMessages = [
    fifthResult.message,
    starResult.message,
    repeatStar.message,
    ...followUp.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((message) => message === "thank").length, 1);
});

test("failed straight-away observation write rolls back and retry preserves intervening uses", async () => {
  const store = makeInstrumentedLockedFile({
    ...newStarState,
    uses: 4,
  });
  const starHandle = openStarCommandState(store.file);
  const useHandle = openStarCommandState(store.file);

  store.failNextReplace(new Error("simulated write failure"));
  await assert.rejects(
    () => starHandle.recordStar("straight-away"),
    /simulated write failure/,
  );

  assert.equal(store.counts.replaces, 0);
  assert.deepEqual(store.state, {
    version: 1,
    uses: 4,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });

  const fifth = await useHandle.completeCommand([userLoad("fifth-belt", 5)]);
  assert.deepEqual(fifth, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    },
    counted: true,
    message: "ask-tool-belts",
  });

  const sixth = await useHandle.completeCommand([userLoad("sixth-belt", 6)]);
  assert.deepEqual(sixth, {
    state: {
      version: 1,
      uses: 6,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    },
    counted: true,
    message: null,
  });

  const retry = await starHandle.recordStar("straight-away");
  assert.deepEqual(retry, {
    state: {
      version: 1,
      uses: 6,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    },
    message: "thank",
  });

  const reopened = openStarCommandState(store.file);
  assert.deepEqual(await reopened.read(), {
    version: 1,
    uses: 6,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });

  const followUp = await advanceUses(reopened, 6, 15);
  assert.deepEqual(followUp, [
    [7, null],
    [8, null],
    [9, null],
    [10, "credit-author"],
    [11, null],
    [12, null],
    [13, null],
    [14, null],
    [15, "credit-author"],
  ]);

  const allMessages = [
    fifth.message,
    sixth.message,
    retry.message,
    ...followUp.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((message) => message === "thank").length, 1);
});

test("failed next-fifth-use observation write rolls back and retry preserves intervening uses", async () => {
  const store = makeInstrumentedLockedFile({
    ...newStarState,
    uses: 4,
  });
  const starHandle = openStarCommandState(store.file);
  const useHandle = openStarCommandState(store.file);

  store.failNextReplace(new Error("simulated write failure"));
  await assert.rejects(
    () => starHandle.recordStar("next-fifth-use"),
    /simulated write failure/,
  );

  assert.equal(store.counts.replaces, 0);
  assert.deepEqual(store.state, {
    version: 1,
    uses: 4,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });

  const fifth = await useHandle.completeCommand([userLoad("fifth-belt", 5)]);
  assert.deepEqual(fifth, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    },
    counted: true,
    message: "ask-tool-belts",
  });

  const retry = await starHandle.recordStar("next-fifth-use");
  assert.deepEqual(retry, {
    state: {
      version: 1,
      uses: 5,
      toolBeltsStarred: true,
      thanked: false,
      dontAskAgain: false,
    },
    message: null,
  });

  const reopened = openStarCommandState(store.file);
  assert.deepEqual(await reopened.read(), {
    version: 1,
    uses: 5,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: false,
  });

  const followUp = await advanceUses(reopened, 5, 15);
  assert.deepEqual(followUp, [
    [6, null],
    [7, null],
    [8, null],
    [9, null],
    [10, "thank"],
    [11, null],
    [12, null],
    [13, null],
    [14, null],
    [15, "credit-author"],
  ]);

  const allMessages = [
    fifth.message,
    retry.message,
    ...followUp.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((message) => message === "thank").length, 1);
});
