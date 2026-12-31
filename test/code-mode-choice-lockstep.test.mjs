import assert from "node:assert/strict";
import test from "node:test";
import {
  compareCodeMode,
  openCodeModeChoices,
} from "../packages/core/src/code-mode-suggestion.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeImprovesComparison() {
  const result = compareCodeMode({
    items: Array.from({ length: 50 }, () => ({
      kind: "tool",
      tokens: 0,
      loaded: true,
    })),
    context: { totalContext: 10_000 },
    listingTokens: 100,
  });
  assert.equal(result.normal.level, "warning");
  assert.equal(result.codeMode.level, "good");
  assert.equal(result.lowersLevel, true);
  return result;
}

const improves = makeImprovesComparison();

/**
 * Creates a shared in-memory backing store and controlled lock that can mint
 * distinct CacheFile objects. Because each handle is a separate object,
 * openCodeModeChoices' per-object WeakMap queue cannot serialize them.
 */
function createSharedStore(initial) {
  let text = initial;
  let held = false;
  let activeCount = 0;
  let maxConcurrent = 0;
  const waiters = [];
  const lockOrder = [];

  function grantNext() {
    if (held || waiters.length === 0) return;
    const next = waiters.shift();
    held = true;
    next.grant();
  }

  function releaseLock() {
    held = false;
    grantNext();
  }

  function acquire(handleName, opLabel) {
    const entry = {
      handleName,
      opLabel,
      grant: null,
    };
    const ready = new Promise((resolve) => {
      entry.grant = resolve;
    });
    waiters.push(entry);
    if (!held) {
      grantNext();
    }
    return ready.then(() => {
      lockOrder.push(`${handleName}:${opLabel}`);
    });
  }

  function waitForWaiters(count, maxTicks = 50) {
    return (async () => {
      for (let i = 0; i < maxTicks; i += 1) {
        if (waiters.length >= count) return;
        await Promise.resolve();
      }
      throw new Error(
        `Timed out waiting for ${count} lock waiters (got ${waiters.length})`,
      );
    })();
  }

  async function holdLock(fn) {
    const gate = deferred();
    const entered = deferred();
    const release = () => gate.resolve();
    const holder = (async () => {
      await acquire("barrier", "hold");
      activeCount += 1;
      if (activeCount > maxConcurrent) maxConcurrent = activeCount;
      entered.resolve();
      try {
        await gate.promise;
      } finally {
        activeCount -= 1;
        releaseLock();
      }
    })();
    await entered.promise;
    try {
      return await fn({
        release,
        waitForWaiters,
        grantByLabel(label) {
          const idx = waiters.findIndex((w) => w.opLabel === label);
          assert.notEqual(idx, -1, `Expected waiter for ${label}`);
          const [chosen] = waiters.splice(idx, 1);
          waiters.unshift(chosen);
        },
        get waiterLabels() {
          return waiters.map((w) => `${w.handleName}:${w.opLabel}`);
        },
      });
    } finally {
      release();
      await holder;
    }
  }

  function createHandle(name, hooks = {}) {
    let nextLabel = "op";
    let failNextReplace = null;
    const handle = {
      label(label) {
        nextLabel = label;
        return handle;
      },
      failReplaceOnce(error = new Error("replace failed")) {
        failNextReplace = error;
        return handle;
      },
      async withLock(operation) {
        const label = nextLabel;
        nextLabel = "op";
        await acquire(name, label);
        activeCount += 1;
        if (activeCount > maxConcurrent) maxConcurrent = activeCount;
        try {
          return await operation();
        } finally {
          activeCount -= 1;
          releaseLock();
        }
      },
      async read() {
        if (hooks.onRead) await hooks.onRead(name, text);
        return text;
      },
      async replace(nextText) {
        if (failNextReplace) {
          const err = failNextReplace;
          failNextReplace = null;
          throw err;
        }
        if (hooks.onReplace) await hooks.onReplace(name, nextText);
        text = nextText;
      },
    };
    return handle;
  }

  return {
    createHandle,
    holdLock,
    lockOrder,
    get text() {
      return text;
    },
    get maxConcurrent() {
      return maxConcurrent;
    },
  };
}

function assertSuggestionMatches(suggestion, comparison) {
  assert.ok(suggestion, "Expected a suggestion object");
  assert.match(suggestion.text, new RegExp(comparison.normal.display));
  assert.match(suggestion.text, new RegExp(comparison.normal.level));
  assert.match(suggestion.text, new RegExp(comparison.codeMode.display));
  assert.match(suggestion.text, new RegExp(comparison.codeMode.level));
  assert.match(suggestion.text, new RegExp(String(comparison.normalTokens)));
  assert.match(suggestion.text, new RegExp(String(comparison.codeModeTokens)));
  assert.match(suggestion.text, /estimates/);
}

test("two distinct handles serialize simultaneous qualifying suggestions by lock acquisition order", async () => {
  for (const order of [
    ["A:first", "B:second"],
    ["B:second", "A:first"],
  ]) {
    const store = createSharedStore(undefined);
    const fileA = store.createHandle("A");
    const fileB = store.createHandle("B");
    assert.notEqual(fileA, fileB);

    const handleA = openCodeModeChoices(fileA);
    const handleB = openCodeModeChoices(fileB);

    let firstPromise;
    let secondPromise;
    await store.holdLock(async (ctrl) => {
      fileA.label("first");
      firstPromise = handleA.suggest({
        belt: "belt-race",
        gain: "gain",
        comparison: improves,
      });
      await ctrl.waitForWaiters(1);

      fileB.label("second");
      secondPromise = handleB.suggest({
        belt: "belt-race",
        gain: "gain",
        comparison: improves,
      });
      await ctrl.waitForWaiters(2);

      // Reorder waiters deterministically so the declared order acquires first.
      ctrl.grantByLabel(order[1].split(":")[1]);
      ctrl.grantByLabel(order[0].split(":")[1]);
    });

    const [resultA, resultB] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(store.maxConcurrent, 1);
    assert.deepEqual(store.lockOrder, ["barrier:hold", order[0], order[1]]);

    const winnerResult = order[0].startsWith("A:") ? resultA : resultB;
    const loserResult = order[0].startsWith("A:") ? resultB : resultA;
    assertSuggestionMatches(winnerResult, improves);
    assert.equal(loserResult, null);

    // Reopen through a third distinct handle; the belt stays asked.
    const reopened = openCodeModeChoices(store.createHandle("C"));
    assert.equal(
      await reopened.suggest({
        belt: "belt-race",
        gain: "gain",
        comparison: improves,
      }),
      null,
    );
    assert.deepEqual(JSON.parse(store.text), {
      format: 1,
      all: null,
      belts: { "belt-race": { asked: true } },
    });
  }
});

test("interleaved failed replacement, global off, explicit belt choice, and qualifying suggestions follow lock order", async () => {
  const store = createSharedStore(undefined);
  // Distinct CacheFile objects sharing one lock and backing value, so the
  // per-object WeakMap queue cannot serialize them.
  const fileFail = store.createHandle("A");
  const fileGlobalOff = store.createHandle("B");
  const fileComp = store.createHandle("C");
  const fileBelt = store.createHandle("D");
  const fileUnrelated = store.createHandle("E");
  assert.equal(
    new Set([fileFail, fileGlobalOff, fileComp, fileBelt, fileUnrelated]).size,
    5,
  );

  const handleFail = openCodeModeChoices(fileFail);
  const handleGlobalOff = openCodeModeChoices(fileGlobalOff);
  const handleComp = openCodeModeChoices(fileComp);
  const handleBelt = openCodeModeChoices(fileBelt);
  const handleUnrelated = openCodeModeChoices(fileUnrelated);

  let failSuggest;
  let globalOff;
  let compSuggest;
  let beltChoice;
  let unrelatedChoice;

  await store.holdLock(async (ctrl) => {
    fileFail.label("fail-suggest").failReplaceOnce(new Error("disk full"));
    failSuggest = handleFail.suggest({
      belt: "belt-target",
      gain: "gain",
      comparison: improves,
    });
    await ctrl.waitForWaiters(1);

    fileGlobalOff.label("global-off");
    globalOff = handleGlobalOff.setAll(false);
    await ctrl.waitForWaiters(2);

    fileComp.label("comp-suggest");
    compSuggest = handleComp.suggest({
      belt: "belt-target",
      gain: "gain",
      comparison: improves,
    });
    await ctrl.waitForWaiters(3);

    fileBelt.label("belt-choice");
    beltChoice = handleBelt.setBelt("belt-target", true);
    await ctrl.waitForWaiters(4);

    fileUnrelated.label("unrelated-choice");
    unrelatedChoice = handleUnrelated.setBelt("belt-unrelated", true);
    await ctrl.waitForWaiters(5);

    // Explicitly schedule: fail-suggest -> global-off -> comp-suggest -> belt-choice -> unrelated-choice.
    ctrl.grantByLabel("unrelated-choice");
    ctrl.grantByLabel("belt-choice");
    ctrl.grantByLabel("comp-suggest");
    ctrl.grantByLabel("global-off");
    ctrl.grantByLabel("fail-suggest");
  });

  const [failResult, , compResult] = await Promise.all([
    failSuggest,
    globalOff,
    compSuggest,
    beltChoice,
    unrelatedChoice,
  ]);

  assert.equal(store.maxConcurrent, 1);
  assert.deepEqual(store.lockOrder, [
    "barrier:hold",
    "A:fail-suggest",
    "B:global-off",
    "C:comp-suggest",
    "D:belt-choice",
    "E:unrelated-choice",
  ]);
  assert.equal(failResult, null);
  assert.equal(compResult, null);

  // Reopen with a new distinct handle and verify persisted state.
  const reopened = openCodeModeChoices(store.createHandle("F"));
  assert.equal(await reopened.isOn("belt-target"), true);
  assert.equal(await reopened.isOn("belt-unrelated"), true);
  assert.equal(await reopened.isOn("belt-other"), false);
  assert.equal(
    await reopened.suggest({
      belt: "belt-target",
      gain: "gain",
      comparison: improves,
    }),
    null,
  );
  assert.equal(
    await reopened.suggest({
      belt: "belt-other",
      gain: "gain",
      comparison: improves,
    }),
    null,
  );
});

test("qualifying suggestion winning the lock before global off returns the prompt once, then global off overrides", async () => {
  const store = createSharedStore(undefined);
  const fileA = store.createHandle("A");
  const fileB = store.createHandle("B");
  const handleA = openCodeModeChoices(fileA);
  const handleB = openCodeModeChoices(fileB);

  let suggestFirst;
  let globalOffSecond;

  await store.holdLock(async (ctrl) => {
    fileB.label("global-off");
    globalOffSecond = handleB.setAll(false);
    await ctrl.waitForWaiters(1);

    fileA.label("suggest-first");
    suggestFirst = handleA.suggest({
      belt: "belt-race",
      gain: "gain",
      comparison: improves,
    });
    await ctrl.waitForWaiters(2);

    // Put suggest-first ahead of global-off despite global-off entering first.
    ctrl.grantByLabel("suggest-first");
  });

  const [suggestion] = await Promise.all([suggestFirst, globalOffSecond]);
  assert.equal(store.maxConcurrent, 1);
  assert.deepEqual(store.lockOrder, [
    "barrier:hold",
    "A:suggest-first",
    "B:global-off",
  ]);
  assertSuggestionMatches(suggestion, improves);

  const reopened = openCodeModeChoices(store.createHandle("C"));
  assert.equal(await reopened.isOn("belt-race"), false);
  assert.equal(
    await reopened.suggest({
      belt: "belt-race",
      gain: "gain",
      comparison: improves,
    }),
    null,
  );
  assert.deepEqual(JSON.parse(store.text), {
    format: 1,
    all: false,
    belts: {},
  });
});

test("reopen keeps an unrelated belt choice intact and no-gain or failed replacement cannot consume a future prompt", async () => {
  const store = createSharedStore(undefined);
  const fileA = store.createHandle("A");
  const fileB = store.createHandle("B");
  const handleA = openCodeModeChoices(fileA);
  const handleB = openCodeModeChoices(fileB);

  await handleA.setBelt("unrelated-belt", true);
  const snapshotBefore = store.text;
  const locksBefore = store.lockOrder.length;

  // A no-gain observation must return null without touching the lock or file.
  const noGain = await handleB.suggest({
    belt: "future-belt",
    gain: "no-gain",
    comparison: improves,
  });
  assert.equal(noGain, null);
  assert.equal(store.text, snapshotBefore);
  assert.equal(store.lockOrder.length, locksBefore);

  // A failed replacement on the target belt must return null with no side effects.
  fileA.failReplaceOnce(new Error("temporary write error"));
  const failed = await handleA.suggest({
    belt: "future-belt",
    gain: "gain",
    comparison: improves,
  });
  assert.equal(failed, null);
  assert.equal(store.text, snapshotBefore);

  // Reopen with a new handle: unrelated belt retains its choice and future-belt can still prompt once.
  const reopened = openCodeModeChoices(store.createHandle("C"));
  assert.equal(await reopened.isOn("unrelated-belt"), true);
  assert.equal(await reopened.isOn("future-belt"), false);

  const firstPrompt = await reopened.suggest({
    belt: "future-belt",
    gain: "gain",
    comparison: improves,
  });
  assertSuggestionMatches(firstPrompt, improves);

  // Reopen again: future-belt is now consumed while unrelated-belt keeps its choice.
  const reopenedAgain = openCodeModeChoices(store.createHandle("D"));
  assert.equal(await reopenedAgain.isOn("unrelated-belt"), true);
  assert.equal(
    await reopenedAgain.suggest({
      belt: "future-belt",
      gain: "gain",
      comparison: improves,
    }),
    null,
  );
  assert.equal(store.maxConcurrent, 1);
});
