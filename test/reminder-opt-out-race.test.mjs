import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createDeterministicLockedStore(initialState) {
  let text = writeStarState(initialState);
  let tail = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let onNextRead = null;

  const file = {
    async read() {
      const hook = onNextRead;
      onNextRead = null;
      if (hook) await hook();
      reads += 1;
      return text;
    },
    async replace(next) {
      replaces += 1;
      text = next;
    },
    async withLock(action) {
      locks += 1;
      const previous = tail;
      let release;
      tail = new Promise((done) => {
        release = done;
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
      return readStarState(text);
    },
    get counts() {
      return { reads, replaces, locks, maxActiveLocks };
    },
    pauseNextRead(hook) {
      onNextRead = hook;
    },
  };
}

function userLoad(id, round) {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "user",
    time: "2026-12-30T10:00:00.000Z",
    round,
  };
}

function autoReload(id, round) {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "automatic",
    time: "2026-12-30T10:00:01.000Z",
    round,
  };
}

function buildPostRaceTrace(startRound, endUse, startUse) {
  const steps = [];
  let round = startRound;
  steps.push({ kind: "auto", events: [autoReload("post-race-auto", round++)] });
  for (let use = startUse; use <= endUse; use++) {
    steps.push({
      kind: "user",
      expectedUse: use,
      events: [userLoad(`belt-${use}`, round++)],
    });
    if (use % 5 === 0) {
      steps.push({
        kind: "auto",
        events: [autoReload(`milestone-reload-${use}`, round++)],
      });
    }
  }
  return steps;
}

async function runPostRaceTrace(handle, store, steps, expectedStartUse) {
  const results = [];
  let expectedUses = expectedStartUse;

  for (const step of steps) {
    const replacesBefore = store.counts.replaces;
    const result = await handle.completeCommand(step.events);
    if (step.kind === "auto") {
      assert.equal(result.counted, false);
      assert.equal(result.state.uses, expectedUses);
      assert.equal(result.state.dontAskAgain, true);
      assert.equal(result.message, null);
      assert.equal(store.counts.replaces, replacesBefore);
    } else {
      expectedUses += 1;
      assert.equal(expectedUses, step.expectedUse);
      assert.equal(result.counted, true);
      assert.equal(result.state.uses, expectedUses);
      assert.equal(result.state.dontAskAgain, true);
      assert.equal(result.message, null);
      assert.equal(store.counts.replaces, replacesBefore + 1);
    }
    results.push(result);
  }

  return results;
}

async function runSerialHistory(initialState, lockOrder, raceLoad, trace) {
  const store = createDeterministicLockedStore(initialState);
  const handle = openStarCommandState(store.file);

  let raceCommandResult;
  let raceDismissResult;
  if (lockOrder === "command-first") {
    raceCommandResult = await handle.completeCommand([raceLoad]);
    raceDismissResult = await handle.setDontAskAgain();
  } else {
    raceDismissResult = await handle.setDontAskAgain();
    raceCommandResult = await handle.completeCommand([raceLoad]);
  }
  const raceFinalState = await handle.read();

  const reopened = openStarCommandState(store.file);
  const postRaceResults = await runPostRaceTrace(
    reopened,
    store,
    trace,
    initialState.uses + 1,
  );

  return {
    raceCommandResult,
    raceDismissResult,
    raceFinalState,
    postRaceResults,
    finalState: store.state,
    replaces: store.counts.replaces,
  };
}

async function runRaceScenario({
  initialState,
  lockOrder,
  raceLoad,
  expectedCommandMessage,
  endUse,
}) {
  const trace = buildPostRaceTrace(2, endUse, initialState.uses + 2);
  const store = createDeterministicLockedStore(initialState);
  const commandHandle = openStarCommandState(store.file);
  const dismissHandle = openStarCommandState(store.file);

  const firstReadStarted = deferred();
  const releaseFirstRead = deferred();
  store.pauseNextRead(async () => {
    firstReadStarted.resolve();
    await releaseFirstRead.promise;
  });

  let commandPromise;
  let dismissPromise;
  if (lockOrder === "command-first") {
    commandPromise = commandHandle.completeCommand([raceLoad]);
    await firstReadStarted.promise;
    dismissPromise = dismissHandle.setDontAskAgain();
  } else {
    dismissPromise = dismissHandle.setDontAskAgain();
    await firstReadStarted.promise;
    commandPromise = commandHandle.completeCommand([raceLoad]);
  }

  releaseFirstRead.resolve();
  const [raceCommandResult, raceDismissResult] = await Promise.all([
    commandPromise,
    dismissPromise,
  ]);
  const raceFinalState = store.state;

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);
  assert.equal(raceCommandResult.counted, true);
  assert.equal(raceCommandResult.state.uses, initialState.uses + 1);
  assert.equal(raceCommandResult.message, expectedCommandMessage);
  assert.equal(raceDismissResult.dontAskAgain, true);
  assert.equal(raceFinalState.dontAskAgain, true);
  assert.equal(raceFinalState.uses, initialState.uses + 1);

  const reopened = openStarCommandState(store.file);
  const postRaceResults = await runPostRaceTrace(
    reopened,
    store,
    trace,
    initialState.uses + 1,
  );

  const serial = await runSerialHistory(
    initialState,
    lockOrder,
    raceLoad,
    trace,
  );

  assert.deepEqual(raceCommandResult, serial.raceCommandResult);
  assert.deepEqual(raceDismissResult, serial.raceDismissResult);
  assert.deepEqual(raceFinalState, serial.raceFinalState);
  assert.deepEqual(postRaceResults, serial.postRaceResults);
  assert.deepEqual(store.state, serial.finalState);
  assert.equal(store.counts.replaces, serial.replaces);
}

test("fifth use: command commits before permanent dismissal and reopen stays quiet", async () => {
  await runRaceScenario({
    initialState: { ...newStarState, uses: 4 },
    lockOrder: "command-first",
    raceLoad: userLoad("fifth-belt", 1),
    expectedCommandMessage: "ask-tool-belts",
    endUse: 15,
  });
});

test("fifth use: permanent dismissal commits before command and reopen stays quiet", async () => {
  await runRaceScenario({
    initialState: { ...newStarState, uses: 4 },
    lockOrder: "dismiss-first",
    raceLoad: userLoad("fifth-belt", 1),
    expectedCommandMessage: null,
    endUse: 15,
  });
});

test("author turn: command commits before permanent dismissal and reopen stays quiet", async () => {
  await runRaceScenario({
    initialState: { ...newStarState, uses: 9 },
    lockOrder: "command-first",
    raceLoad: userLoad("tenth-belt", 1),
    expectedCommandMessage: "ask-author",
    endUse: 30,
  });
});

test("author turn: permanent dismissal commits before command and reopen stays quiet", async () => {
  await runRaceScenario({
    initialState: { ...newStarState, uses: 9 },
    lockOrder: "dismiss-first",
    raceLoad: userLoad("tenth-belt", 1),
    expectedCommandMessage: null,
    endUse: 30,
  });
});

test("uncounted automatic reload racing with permanent dismissal does not write or advance count", async () => {
  const initialState = { ...newStarState, uses: 4 };
  const store = createDeterministicLockedStore(initialState);
  const commandHandle = openStarCommandState(store.file);
  const dismissHandle = openStarCommandState(store.file);

  const firstReadStarted = deferred();
  const releaseFirstRead = deferred();
  store.pauseNextRead(async () => {
    firstReadStarted.resolve();
    await releaseFirstRead.promise;
  });

  const reloadPromise = commandHandle.completeCommand([
    autoReload("auto-race", 1),
  ]);
  await firstReadStarted.promise;
  const dismissPromise = dismissHandle.setDontAskAgain();
  releaseFirstRead.resolve();

  const [reloadResult, dismissResult] = await Promise.all([
    reloadPromise,
    dismissPromise,
  ]);

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 1);
  assert.deepEqual(reloadResult, {
    state: initialState,
    counted: false,
    message: null,
  });
  assert.deepEqual(dismissResult, {
    ...initialState,
    dontAskAgain: true,
  });

  const reopened = openStarCommandState(store.file);
  const afterReopen = await reopened.completeCommand([userLoad("next-use", 2)]);
  assert.deepEqual(afterReopen, {
    state: { ...initialState, uses: 5, dontAskAgain: true },
    counted: true,
    message: null,
  });
});
