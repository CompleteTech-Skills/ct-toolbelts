import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  createSkippedContextReturn,
} from "../packages/picker/src/context-answer-skipped-return.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function pairKey(key) {
  return JSON.stringify([key.agent, key.model]);
}

function createSharedMemorySettings(initial) {
  let content = initial;
  let lockChain = Promise.resolve();
  const writes = [];

  async function withLock(operation) {
    const previous = lockChain;
    let releaseLock;
    const current = new Promise((resolve) => {
      releaseLock = resolve;
    });
    const tail = previous.then(() => current);
    lockChain = tail;
    await previous;
    try {
      return await operation();
    } finally {
      if (lockChain === tail) lockChain = Promise.resolve();
      releaseLock();
    }
  }

  function handle(hooks = {}) {
    return {
      withLock,
      async read() {
        if (hooks.beforeRead) await hooks.beforeRead();
        return content;
      },
      async replace(text) {
        if (hooks.beforeReplace) await hooks.beforeReplace(text);
        writes.push(text);
        content = text;
      },
    };
  }

  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    handle,
  };
}

function initialSettings(targetKey, unrelatedKey, unrelatedTokens) {
  return JSON.stringify({
    [pairKey(targetKey)]: "skipped",
    [pairKey(unrelatedKey)]: unrelatedTokens,
  });
}

function saveSubmission(key, tokens) {
  return {
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

function skipSubmission(key) {
  return {
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
  };
}

const targetKey = { agent: "codex", model: "model-alpha" };
const unrelatedKey = { agent: "codex", model: "model-beta" };
const unrelatedTokens = 96_000;
const correctedTokens = 64_000;
const unreported = { totalWindow: null, freeSpace: null };
const reportedTotal = { totalWindow: 128_000, freeSpace: null };
const reportedFree = { totalWindow: 128_000, freeSpace: 100_000 };

for (const first of ["save", "skip"]) {
  test(`concurrent save and renewed skip after skip (${first} finishes first) match conditional write contract`, async () => {
    const file = createSharedMemorySettings(
      initialSettings(targetKey, unrelatedKey, unrelatedTokens),
    );
    const firstReached = deferred();
    const firstRelease = deferred();
    const secondReached = deferred();

    const saveHandle = file.handle(
      first === "save"
        ? {
            beforeReplace() {
              firstReached.resolve();
              return firstRelease.promise;
            },
          }
        : {
            beforeRead() {
              secondReached.resolve();
            },
          },
    );
    const skipHandle = file.handle(
      first === "skip"
        ? {
            beforeReplace() {
              firstReached.resolve();
              return firstRelease.promise;
            },
          }
        : {
            beforeRead() {
              secondReached.resolve();
            },
          },
    );

    const saveFlow = createSkippedContextReturn({
      keys: [targetKey],
      store: openContextSizes(saveHandle),
    });
    const skipFlow = createSkippedContextReturn({
      keys: [targetKey],
      store: openContextSizes(skipHandle),
    });

    // Both picker flows open the skipped pair before either submits.
    const openedSave = await saveFlow.open();
    const openedSkip = await skipFlow.open();
    assert.equal(openedSave.mode, "list");
    assert.equal(openedSkip.mode, "list");
    assert.equal(openedSave.freeSpaceLabel, "Free space not known");
    assert.equal(openedSkip.freeSpaceLabel, "Free space not known");
    assert.equal(openedSave.estimate, true);
    assert.equal(openedSkip.estimate, true);

    assert.equal((await saveFlow.select(targetKey)).mode, "editing");
    assert.equal((await skipFlow.select(targetKey)).mode, "editing");
    assert.equal(file.writes.length, 0);

    // Start the first write and pause it at replace while it holds the shared lock.
    const firstAction =
      first === "save"
        ? saveFlow.handle(saveSubmission(targetKey, correctedTokens))
        : skipFlow.handle(skipSubmission(targetKey));
    await firstReached.promise;

    // While paused, nothing has been committed yet.
    assert.equal(file.writes.length, 0);
    const midStore = openContextSizes(file.handle());
    assert.deepEqual(await midStore.get(targetKey), { state: "skipped" });
    assert.deepEqual(await midStore.get(unrelatedKey), {
      state: "set",
      tokens: unrelatedTokens,
    });

    // Queue the competing action from the other picker flow handle.
    const secondAction =
      first === "save"
        ? skipFlow.handle(skipSubmission(targetKey))
        : saveFlow.handle(saveSubmission(targetKey, correctedTokens));

    // Release the paused first operation and wait for both to settle.
    firstRelease.resolve();
    const [firstResult, secondResult] = await Promise.all([
      firstAction,
      secondAction,
    ]);
    await secondReached.promise;

    if (first === "save") {
      // Save succeeded first; renewed skip saw state "set" and refused to overwrite.
      assert.equal(firstResult.problem, null);
      assert.equal(firstResult.changedElsewhere, false);
      assert.equal(firstResult.mode, "complete");
      assert.equal(firstResult.estimate, true);
      assert.equal(
        firstResult.freeSpaceLabel,
        `Free space: ${correctedTokens} tokens (estimate)`,
      );

      assert.equal(secondResult.changedElsewhere, true);
      assert.equal(secondResult.mode, "complete");
      assert.match(
        secondResult.problem ?? "",
        /changed elsewhere to 64000 tokens \(estimate\)/i,
      );
      assert.equal(secondResult.estimate, true);
      assert.equal(
        secondResult.freeSpaceLabel,
        `Free space: ${correctedTokens} tokens (estimate)`,
      );
      assert.equal(file.writes.length, 1);
    } else {
      // Renewed skip kept state "skipped"; conditional save still applied after it.
      assert.equal(firstResult.problem, null);
      assert.equal(firstResult.changedElsewhere, false);
      assert.equal(firstResult.mode, "list");
      assert.equal(firstResult.estimate, true);
      assert.equal(firstResult.freeSpaceLabel, "Free space not known");

      assert.equal(secondResult.problem, null);
      assert.equal(secondResult.changedElsewhere, false);
      assert.equal(secondResult.mode, "complete");
      assert.equal(secondResult.estimate, true);
      assert.equal(
        secondResult.freeSpaceLabel,
        `Free space: ${correctedTokens} tokens (estimate)`,
      );
      assert.equal(file.writes.length, 2);
    }

    // Reopen through a fresh handle and verify both target and unrelated answers.
    const reopenedStore = openContextSizes(file.handle());
    assert.deepEqual(await reopenedStore.get(targetKey), {
      state: "set",
      tokens: correctedTokens,
    });
    assert.deepEqual(await reopenedStore.get(unrelatedKey), {
      state: "set",
      tokens: unrelatedTokens,
    });

    // Revisit the prompt without a reported window: fallback uses estimate wording.
    const promptFlow = createContextPromptFlow(reopenedStore);
    const withoutReport = await promptFlow.open({
      key: targetKey,
      report: unreported,
      personPresent: true,
    });
    assert.equal(withoutReport.shouldPrompt, false);
    assert.equal(withoutReport.view, null);
    assert.deepEqual(withoutReport.saved, {
      state: "set",
      tokens: correctedTokens,
    });
    assert.deepEqual(withoutReport.chosen, {
      tokens: correctedTokens,
      estimate: true,
    });
    assert.equal(withoutReport.context.available.basis, "user-setting");
    assert.equal(withoutReport.estimate, true);
    assert.equal(
      withoutReport.freeSpaceLabel,
      `Free space: ${correctedTokens} tokens (estimate)`,
    );

    // Revisit the prompt with a reported total window: estimate wording is dropped.
    const withTotalReport = await promptFlow.open({
      key: targetKey,
      report: reportedTotal,
      personPresent: true,
    });
    assert.equal(withTotalReport.shouldPrompt, false);
    assert.equal(withTotalReport.view, null);
    assert.deepEqual(withTotalReport.saved, {
      state: "set",
      tokens: correctedTokens,
    });
    assert.deepEqual(withTotalReport.chosen, {
      tokens: 128_000,
      estimate: false,
    });
    assert.equal(withTotalReport.context.available.basis, "total-window");
    assert.equal(withTotalReport.estimate, false);
    assert.equal(withTotalReport.freeSpaceLabel, "Free space: 128000 tokens");

    // Revisit with reported free space: exact measurement is shown without overwriting saved answer.
    const withFreeReport = await promptFlow.open({
      key: targetKey,
      report: reportedFree,
      personPresent: true,
      phase: "mid-session",
      previousContext: withTotalReport.context,
    });
    assert.equal(withFreeReport.shouldPrompt, false);
    assert.deepEqual(withFreeReport.saved, {
      state: "set",
      tokens: correctedTokens,
    });
    assert.equal(withFreeReport.context.available.basis, "free-space");
    assert.equal(withFreeReport.estimate, false);
    assert.equal(withFreeReport.freeSpaceLabel, "Free space: 100000 tokens");
  });
}

test("failed replacement keeps skipped state, releases lock for retry, and blocks stale skip from erasing saved size", async () => {
  const file = createSharedMemorySettings(
    initialSettings(targetKey, unrelatedKey, unrelatedTokens),
  );
  let failReplace = true;

  const retryingHandle = file.handle({
    async beforeReplace() {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
    },
  });
  const staleSkipHandle = file.handle();

  const retryingFlow = createSkippedContextReturn({
    keys: [targetKey],
    store: openContextSizes(retryingHandle),
  });
  const staleSkipFlow = createSkippedContextReturn({
    keys: [targetKey],
    store: openContextSizes(staleSkipHandle),
  });

  // Open both flows while the target pair is still skipped.
  await retryingFlow.open();
  await staleSkipFlow.open();
  assert.equal((await retryingFlow.select(targetKey)).mode, "editing");
  assert.equal((await staleSkipFlow.select(targetKey)).mode, "editing");
  const contentBefore = file.content;

  // First save fails during replace; state stays skipped and lock is released.
  const failed = await retryingFlow.handle(
    saveSubmission(targetKey, correctedTokens),
  );
  assert.equal(failed.mode, "editing");
  assert.match(failed.problem ?? "", /could not save/i);
  assert.deepEqual(failed.saved, { state: "skipped" });
  assert.equal(failed.estimate, true);
  assert.equal(failed.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 0);
  assert.equal(file.content, contentBefore);

  // Storage recovers; retrying the save succeeds.
  failReplace = false;
  const retried = await retryingFlow.handle(
    saveSubmission(targetKey, correctedTokens),
  );
  assert.equal(retried.problem, null);
  assert.equal(retried.changedElsewhere, false);
  assert.equal(retried.mode, "complete");
  assert.equal(retried.estimate, true);
  assert.equal(
    retried.freeSpaceLabel,
    `Free space: ${correctedTokens} tokens (estimate)`,
  );
  assert.equal(file.writes.length, 1);

  // Stale skipped-state action from the other flow cannot erase the first valid size.
  const staleSkip = await staleSkipFlow.handle(skipSubmission(targetKey));
  assert.equal(staleSkip.mode, "complete");
  assert.equal(staleSkip.changedElsewhere, true);
  assert.match(
    staleSkip.problem ?? "",
    /changed elsewhere to 64000 tokens \(estimate\)/i,
  );
  assert.equal(staleSkip.estimate, true);
  assert.equal(
    staleSkip.freeSpaceLabel,
    `Free space: ${correctedTokens} tokens (estimate)`,
  );
  assert.equal(file.writes.length, 1);

  // Verify reopened storage preserved both the first valid size and the unrelated model.
  const reopenedStore = openContextSizes(file.handle());
  assert.deepEqual(await reopenedStore.get(targetKey), {
    state: "set",
    tokens: correctedTokens,
  });
  assert.deepEqual(await reopenedStore.get(unrelatedKey), {
    state: "set",
    tokens: unrelatedTokens,
  });
});
