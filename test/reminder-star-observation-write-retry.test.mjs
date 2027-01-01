import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeControlledFile(initialState) {
  let stored = writeStarState(initialState);
  let lock = Promise.resolve();
  let rejectNextReplace = null;
  let onRead = null;
  let replaces = 0;

  const file = {
    async read() {
      if (onRead) {
        const hook = onRead;
        onRead = null;
        await hook();
      }
      return stored;
    },
    async replace(text) {
      if (rejectNextReplace) {
        const error = rejectNextReplace;
        rejectNextReplace = null;
        throw error;
      }
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };

  return {
    file,
    get state() {
      return readStarState(stored);
    },
    get replaces() {
      return replaces;
    },
    failNextReplace(error) {
      rejectNextReplace = error;
    },
    gateNextRead() {
      let release;
      const entered = new Promise((resolve) => {
        onRead = () =>
          new Promise((done) => {
            release = done;
            resolve();
          });
      });
      return { entered, release: () => release() };
    },
  };
}

const userLoad = (use) => ({
  type: "load",
  item: { kind: "belt", id: `belt-${use}` },
  cause: "user",
  time: `2026-12-30T10:00:${String(use).padStart(2, "0")}.000Z`,
  round: use,
});

const automaticReload = {
  type: "load",
  item: { kind: "belt", id: "belt-5" },
  cause: "automatic",
  time: "2026-12-30T10:01:00.000Z",
  round: 5,
};

for (const timing of ["straight-away", "next-fifth-use"]) {
  test(`${timing} observation retries after a queued command and reload`, async () => {
    const store = makeControlledFile({ ...newStarState, uses: 4 });
    const observer = openStarCommandState(store.file);
    const counter = openStarCommandState(store.file);
    const gate = store.gateNextRead();

    store.failNextReplace(new Error("observation write rejected"));
    const failedObservation = observer.recordStar(timing);
    await gate.entered;
    const queuedUse = counter.completeCommand([userLoad(5)]);
    gate.release();

    const [writeFailure, fifthUse] = await Promise.allSettled([
      failedObservation,
      queuedUse,
    ]);
    assert.equal(writeFailure.status, "rejected");
    assert.match(writeFailure.reason.message, /observation write rejected/);
    assert.equal(fifthUse.status, "fulfilled");
    assert.deepEqual(fifthUse.value, {
      state: { ...newStarState, uses: 5 },
      counted: true,
      message: "ask-tool-belts",
    });
    assert.deepEqual(store.state, { ...newStarState, uses: 5 });

    const reopened = openStarCommandState(store.file);
    assert.deepEqual(await reopened.read(), { ...newStarState, uses: 5 });
    const reload = await reopened.completeCommand([automaticReload]);
    assert.deepEqual(reload, {
      state: { ...newStarState, uses: 5 },
      counted: false,
      message: null,
    });

    const observation = await reopened.recordStar(timing);
    const expectedObservationState = {
      ...newStarState,
      uses: 5,
      toolBeltsStarred: true,
      thanked: timing === "straight-away",
    };
    assert.deepEqual(observation, {
      state: expectedObservationState,
      message: timing === "straight-away" ? "thank" : null,
    });

    const thanks = observation.message === "thank" ? ["thank"] : [];
    const authorTurns = [];
    for (let use = 6; use <= 30; use += 1) {
      const result = await reopened.completeCommand([userLoad(use)]);
      assert.equal(result.counted, true);
      assert.equal(result.state.uses, use);
      const expectedMessage =
        use % 5 !== 0
          ? null
          : timing === "next-fifth-use" && use === 10
            ? "thank"
            : "credit-author";
      assert.equal(result.message, expectedMessage, `use ${use}`);
      if (result.message === "thank") thanks.push(result.message);
      if (result.message === "credit-author") authorTurns.push(use);
    }

    assert.deepEqual(thanks, ["thank"]);
    assert.deepEqual(
      authorTurns,
      timing === "straight-away" ? [10, 15, 20, 25, 30] : [15, 20, 25, 30],
    );
    assert.equal(store.state.uses, 30);
    assert.equal(store.state.toolBeltsStarred, true);
    assert.equal(store.state.thanked, true);
    assert.deepEqual(
      await openStarCommandState(store.file).read(),
      store.state,
    );
  });
}
