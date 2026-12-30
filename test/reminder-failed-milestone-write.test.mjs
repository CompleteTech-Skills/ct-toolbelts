import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeFakeStarStateFile(initialText) {
  let committedText = initialText;
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let failedReplaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let nextReplaceError = null;
  const attemptedTexts = [];

  const file = {
    async read() {
      reads += 1;
      return committedText;
    },
    async replace(text) {
      attemptedTexts.push(text);
      if (nextReplaceError) {
        const error = nextReplaceError;
        nextReplaceError = null;
        failedReplaces += 1;
        throw error;
      }
      replaces += 1;
      committedText = text;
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
      return committedText;
    },
    get attemptedTexts() {
      return attemptedTexts;
    },
    get counts() {
      return { reads, replaces, failedReplaces, locks, maxActiveLocks };
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
  };
}

const multiItemUserLoad = (label, round) => [
  {
    type: "load",
    item: { kind: "belt", id: `belt:${label}` },
    cause: "user",
    time: "2026-12-30T12:00:00.000Z",
    round,
  },
  {
    type: "load",
    item: { kind: "skill", id: `skill:${label}-a` },
    cause: "user",
    time: "2026-12-30T12:00:00.100Z",
    round,
  },
  {
    type: "load",
    item: { kind: "tool", id: `tool:${label}-b` },
    cause: "user",
    time: "2026-12-30T12:00:00.200Z",
    round,
  },
  {
    type: "load",
    item: { kind: "skill", id: `skill:${label}-auto` },
    cause: "automatic",
    time: "2026-12-30T12:00:00.300Z",
    round,
  },
];

const searchBatch = (round) => [
  {
    type: "search",
    time: "2026-12-30T12:00:01.000Z",
    round,
  },
];

const automaticReloadBatch = (label, round) => [
  {
    type: "load",
    item: { kind: "belt", id: `belt:${label}` },
    cause: "automatic",
    time: "2026-12-30T12:00:02.000Z",
    round,
  },
  {
    type: "load",
    item: { kind: "skill", id: `skill:${label}-reload` },
    cause: "automatic",
    time: "2026-12-30T12:00:02.100Z",
    round,
  },
];

const singleUserLoad = (label, round) => [
  {
    type: "load",
    item: { kind: "skill", id: `skill:${label}` },
    cause: "user",
    time: "2026-12-30T12:00:03.000Z",
    round,
  },
];

async function runMilestoneFailureFixture({
  milestone,
  expectedMessage,
  interleavedBatches,
  label,
}) {
  const preMilestoneState = {
    ...newStarState,
    uses: milestone - 1,
  };
  const preMilestoneText = writeStarState(preMilestoneState);

  // 1. Fail the storage replacement precisely at the milestone write.
  const firstStore = makeFakeStarStateFile(preMilestoneText);
  const firstHandle = openStarCommandState(firstStore.file);
  firstStore.failNextReplace(new Error(`replace failed at use ${milestone}`));

  let uncommittedResult = "not-returned";
  await assert.rejects(
    async () => {
      uncommittedResult = await firstHandle.completeCommand(
        multiItemUserLoad(`${label}-fail`, 1),
      );
    },
    new RegExp(`replace failed at use ${milestone}`),
  );

  assert.equal(uncommittedResult, "not-returned");
  assert.equal(firstStore.text, preMilestoneText);
  assert.equal(firstStore.counts.replaces, 0);
  assert.equal(firstStore.counts.failedReplaces, 1);
  assert.equal(firstStore.counts.maxActiveLocks, 1);
  assert.equal(firstStore.attemptedTexts.length, 1);
  assert.deepEqual(readStarState(firstStore.attemptedTexts[0]), {
    ...preMilestoneState,
    uses: milestone,
  });

  // 2. Reopen from the exact committed text and verify state did not advance.
  const reopenedStore = makeFakeStarStateFile(firstStore.text);
  const reopenedHandle = openStarCommandState(reopenedStore.file);
  assert.deepEqual(await reopenedHandle.read(), preMilestoneState);
  assert.equal(reopenedStore.counts.replaces, 0);

  // 3. Interleave non-counting commands (search and/or automatic reload).
  for (let i = 0; i < interleavedBatches.length; i += 1) {
    const ignored = await reopenedHandle.completeCommand(interleavedBatches[i]);
    assert.deepEqual(ignored, {
      state: preMilestoneState,
      counted: false,
      message: null,
    });
    assert.equal(reopenedStore.counts.replaces, 0);
    assert.equal(reopenedStore.text, preMilestoneText);
  }

  // 4. Retry with a user load containing several items.
  const retry = await reopenedHandle.completeCommand(
    multiItemUserLoad(`${label}-retry`, 3),
  );
  const milestoneState = {
    ...preMilestoneState,
    uses: milestone,
  };
  assert.deepEqual(retry, {
    state: milestoneState,
    counted: true,
    message: expectedMessage,
  });
  assert.equal(reopenedStore.counts.replaces, 1);
  assert.equal(reopenedStore.counts.failedReplaces, 0);
  assert.equal(reopenedStore.counts.maxActiveLocks, 1);
  assert.deepEqual(readStarState(reopenedStore.text), milestoneState);

  // 5. Reopen again from committed text and verify the next command does not repeat the reminder.
  const afterMilestoneStore = makeFakeStarStateFile(reopenedStore.text);
  const afterMilestoneHandle = openStarCommandState(afterMilestoneStore.file);
  const followUp = await afterMilestoneHandle.completeCommand(
    singleUserLoad(`${label}-after`, 4),
  );
  const followUpState = {
    ...preMilestoneState,
    uses: milestone + 1,
  };
  assert.deepEqual(followUp, {
    state: followUpState,
    counted: true,
    message: null,
  });
  assert.equal(afterMilestoneStore.counts.replaces, 1);
  assert.deepEqual(readStarState(afterMilestoneStore.text), followUpState);
}

test("failed write at use 5 leaves count at 4, ignores interleaved search, and delivers ask-tool-belts once on retry", async () => {
  await runMilestoneFailureFixture({
    milestone: 5,
    expectedMessage: "ask-tool-belts",
    interleavedBatches: [searchBatch(2)],
    label: "five",
  });
});

test("failed write at use 10 leaves count at 9, ignores interleaved automatic reload, and delivers ask-author once on retry", async () => {
  await runMilestoneFailureFixture({
    milestone: 10,
    expectedMessage: "ask-author",
    interleavedBatches: [automaticReloadBatch("ten-pin", 2)],
    label: "ten",
  });
});

test("failed write at use 30 leaves count at 29, ignores interleaved search and automatic reload, and delivers ask-author once on retry", async () => {
  await runMilestoneFailureFixture({
    milestone: 30,
    expectedMessage: "ask-author",
    interleavedBatches: [searchBatch(2), automaticReloadBatch("thirty-pin", 2)],
    label: "thirty",
  });
});

test("command reminder count wrapper preserves failed-write durability at the StarStateFile boundary", async () => {
  const preMilestoneState = { ...newStarState, uses: 4 };
  const preMilestoneText = writeStarState(preMilestoneState);

  const firstStore = makeFakeStarStateFile(preMilestoneText);
  const firstCounter = openCommandReminderCount(firstStore.file);
  firstStore.failNextReplace(new Error("storage unavailable"));

  let returned = "not-returned";
  await assert.rejects(async () => {
    returned = await firstCounter.recordCommandBatch(
      multiItemUserLoad("wrapper-fail", 1),
    );
  }, /storage unavailable/);

  assert.equal(returned, "not-returned");
  assert.equal(firstStore.text, preMilestoneText);
  assert.equal(firstStore.counts.replaces, 0);

  const reopenedStore = makeFakeStarStateFile(firstStore.text);
  const reopenedCounter = openCommandReminderCount(reopenedStore.file);
  const ignored = await reopenedCounter.recordCommandBatch(
    automaticReloadBatch("wrapper-pin", 2),
  );
  assert.deepEqual(ignored, {
    state: preMilestoneState,
    counted: false,
    message: null,
  });
  assert.equal(reopenedStore.counts.replaces, 0);

  const retry = await reopenedCounter.recordCommandBatch(
    multiItemUserLoad("wrapper-retry", 3),
  );
  assert.deepEqual(retry, {
    state: { ...preMilestoneState, uses: 5 },
    counted: true,
    message: "ask-tool-belts",
  });

  const nextStore = makeFakeStarStateFile(reopenedStore.text);
  const nextCounter = openCommandReminderCount(nextStore.file);
  const followUp = await nextCounter.recordCommandBatch(
    singleUserLoad("wrapper-after", 4),
  );
  assert.deepEqual(followUp, {
    state: { ...preMilestoneState, uses: 6 },
    counted: true,
    message: null,
  });
});
