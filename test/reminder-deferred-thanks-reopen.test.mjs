import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const TIMINGS = ["straight-away", "next-fifth-use"];
const MILESTONES = [5, 10, 25];

function makeMemoryStateFile(initialState) {
  let stored = writeStarState(initialState);
  let tail = Promise.resolve();
  let reads = 0;
  let replaces = 0;

  const file = {
    async read() {
      reads += 1;
      return stored;
    },
    async replace(text) {
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => {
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
    get counts() {
      return { reads, replaces };
    },
  };
}

function makeTimestamp(step) {
  return `2026-12-30T14:00:${String(step % 60).padStart(2, "0")}.000Z`;
}

function makeUserLoadBatch(use, step) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:sample-${use}` },
      cause: "user",
      time: makeTimestamp(step),
      round: step,
    },
    {
      type: "load",
      item: { kind: "skill", id: `skill:sample-${use}` },
      cause: "user",
      time: makeTimestamp(step),
      round: step,
    },
  ];
}

function makeUnloadBatch(step) {
  return [
    {
      type: "unload",
      item: { kind: "belt", id: `belt:sample-${step}` },
      time: makeTimestamp(step),
      round: step,
    },
  ];
}

function makeAutomaticReloadBatch(step) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:auto-${step}` },
      cause: "automatic",
      time: makeTimestamp(step),
      round: step,
    },
    {
      type: "load",
      item: { kind: "tool", id: `tool:auto-${step}` },
      cause: "automatic",
      time: makeTimestamp(step),
      round: step,
    },
  ];
}

function ignoredCommands(step) {
  return [
    { label: "search", events: [] },
    { label: "unload", events: makeUnloadBatch(step) },
    { label: "automatic-reload", events: makeAutomaticReloadBatch(step + 1) },
  ];
}

async function runScenario({ milestone, timing, duplicateStars }) {
  const startUses = milestone + 1;
  const firstFifth = milestone + 5;
  const secondFifth = milestone + 10;
  const store = makeMemoryStateFile({
    ...newStarState,
    uses: startUses,
  });

  const history = [];
  let step = 1;

  const reopen = () => openCommandReminderCount(store.file);

  // Observe the star right after the milestone through synthetic local input.
  const firstObservation = await reopen().recordStar(timing);
  history.push({
    label: "star-observation",
    message: firstObservation.message,
  });
  assert.deepEqual(firstObservation.state, await reopen().read());
  assert.equal(firstObservation.state.uses, startUses);
  assert.equal(firstObservation.state.toolBeltsStarred, true);
  assert.equal(firstObservation.state.dontAskAgain, false);

  if (timing === "straight-away") {
    assert.equal(firstObservation.message, "thank");
    assert.equal(firstObservation.state.thanked, true);
  } else {
    assert.equal(firstObservation.message, null);
    assert.equal(firstObservation.state.thanked, false);
  }

  const expectedThankedBeforeFirstFifth = timing === "straight-away";

  async function runIgnoredAndAssert(expectedUses, expectedThanked) {
    for (const command of ignoredCommands(step)) {
      step += 2;
      const writesBefore = store.counts.replaces;
      const result = await reopen().recordCommandBatch(command.events);
      assert.equal(result.counted, false, `${command.label} must not count`);
      assert.equal(result.message, null, `${command.label} must not message`);
      assert.equal(result.state.uses, expectedUses);
      assert.equal(result.state.toolBeltsStarred, true);
      assert.equal(result.state.thanked, expectedThanked);
      assert.equal(
        store.counts.replaces,
        writesBefore,
        `${command.label} must not write state`,
      );
      assert.deepEqual(await reopen().read(), {
        version: 1,
        uses: expectedUses,
        toolBeltsStarred: true,
        thanked: expectedThanked,
        dontAskAgain: false,
      });
      history.push({ label: command.label, message: result.message });
    }
  }

  async function runDuplicateStarAndAssert(expectedUses, expectedThanked) {
    const writesBefore = store.counts.replaces;
    const duplicate = await reopen().recordStar(timing);
    assert.equal(duplicate.message, null);
    assert.equal(duplicate.state.uses, expectedUses);
    assert.equal(duplicate.state.toolBeltsStarred, true);
    assert.equal(duplicate.state.thanked, expectedThanked);
    assert.equal(store.counts.replaces, writesBefore);
    assert.deepEqual(await reopen().read(), duplicate.state);
    history.push({ label: "duplicate-star", message: duplicate.message });
  }

  // Interleave searches, unloads, and automatic reloads (plus optional duplicate
  // star observations) while reopening between every command before the next two
  // fifth uses.
  await runIgnoredAndAssert(startUses, expectedThankedBeforeFirstFifth);
  if (duplicateStars) {
    await runDuplicateStarAndAssert(startUses, expectedThankedBeforeFirstFifth);
    await runIgnoredAndAssert(startUses, expectedThankedBeforeFirstFifth);
  }

  const fifthResults = [];
  for (let use = startUses + 1; use <= secondFifth; use += 1) {
    step += 1;
    const result = await reopen().recordCommandBatch(
      makeUserLoadBatch(use, step),
    );
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    assert.deepEqual(await reopen().read(), result.state);
    history.push({ label: `use-${use}`, message: result.message });

    if (use === firstFifth || use === secondFifth) {
      fifthResults.push({ use, message: result.message });
    }

    if (use < firstFifth) {
      await runIgnoredAndAssert(use, expectedThankedBeforeFirstFifth);
      if (duplicateStars && use === firstFifth - 1) {
        await runDuplicateStarAndAssert(use, expectedThankedBeforeFirstFifth);
      }
    } else if (use === firstFifth) {
      await runIgnoredAndAssert(use, true);
      if (duplicateStars) {
        await runDuplicateStarAndAssert(use, true);
      }
    } else if (use < secondFifth) {
      await runIgnoredAndAssert(use, true);
      if (duplicateStars && use === secondFifth - 1) {
        await runDuplicateStarAndAssert(use, true);
      }
    } else if (duplicateStars) {
      await runDuplicateStarAndAssert(use, true);
    }
  }

  const expectedFirstFifth =
    timing === "straight-away" ? "credit-author" : "thank";
  assert.deepEqual(fifthResults, [
    { use: firstFifth, message: expectedFirstFifth },
    { use: secondFifth, message: "credit-author" },
  ]);

  const thanksEvents = history.filter((entry) => entry.message === "thank");
  assert.equal(thanksEvents.length, 1);
  assert.equal(
    thanksEvents[0].label,
    timing === "straight-away" ? "star-observation" : `use-${firstFifth}`,
  );

  assert.deepEqual(await reopen().read(), {
    version: 1,
    uses: secondFifth,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });
}

test("pending thank-you survives reopening across ignored commands for both timings", async (t) => {
  for (const milestone of MILESTONES) {
    for (const timing of TIMINGS) {
      await t.test(`after milestone ${milestone}, ${timing}`, async () => {
        await runScenario({ milestone, timing, duplicateStars: false });
      });
    }
  }
});

test("duplicate star observations across reopenings do not repeat thanks or change counts", async (t) => {
  for (const milestone of MILESTONES) {
    for (const timing of TIMINGS) {
      await t.test(
        `after milestone ${milestone}, ${timing}, duplicate stars`,
        async () => {
          await runScenario({ milestone, timing, duplicateStars: true });
        },
      );
    }
  }
});
