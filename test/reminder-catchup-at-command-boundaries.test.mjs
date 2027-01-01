import test from "node:test";
import assert from "node:assert/strict";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function createMemoryStateFile(initialState = newStarState) {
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
    get text() {
      return stored;
    },
    get state() {
      return readStarState(stored);
    },
    get reads() {
      return reads;
    },
    get replaces() {
      return replaces;
    },
  };
}

const ts = (step) =>
  new Date(Date.UTC(2026, 11, 30, 12, 0, step)).toISOString();

const userLoad = (kind, id, step, round) => ({
  type: "load",
  item: { kind, id },
  cause: "user",
  time: ts(step),
  round,
});

const autoLoad = (kind, id, step, round) => ({
  type: "load",
  item: { kind, id },
  cause: "automatic",
  time: ts(step),
  round,
});

const useItem = (kind, id, step, round) => ({
  type: "use",
  item: { kind, id },
  time: ts(step),
  round,
});

const unload = (kind, id, step, round) => ({
  type: "unload",
  item: { kind, id },
  time: ts(step),
  round,
});

const roundEnd = (step, round) => ({
  type: "round-end",
  time: ts(step),
  round,
});

/**
 * Build an explicit sequence of commands through use 30.
 *
 * Each command has an explicit `id`, `events`, and optional `starAfter` marker
 * for the synthetic star scenarios. Includes:
 * - multi-item loads spanning belt, skill, and tool items
 * - unloads and round-end events
 * - automatic reloads, including immediately after uses 5 and 10
 */
function buildCommandsThroughThirty({ starAfterUse = null } = {}) {
  const commands = [];
  let step = 0;

  for (let use = 1; use <= 30; use++) {
    // Include standalone unloads before selected milestones and periodically.
    if (use === 4 || use === 9 || use === 16 || use === 24) {
      commands.push({
        id: `unload-before-${use}`,
        events: [
          unload("skill", `old-skill-${use}`, step++, use),
          roundEnd(step++, use),
        ],
      });
    }

    // Build a multi-item user load at milestones and several other uses.
    const isMultiItem =
      use === 1 ||
      use === 5 ||
      use === 10 ||
      use === 15 ||
      use === 20 ||
      use === 25 ||
      use === 30;
    const events = isMultiItem
      ? [
          userLoad("belt", `bundle-${use}`, step++, use),
          userLoad("skill", `helper-${use}`, step++, use),
          userLoad("tool", `checker-${use}`, step++, use),
          useItem("tool", `checker-${use}`, step++, use),
        ]
      : [
          userLoad(
            use % 2 === 0 ? "skill" : "tool",
            `item-${use}`,
            step++,
            use,
          ),
          useItem(use % 2 === 0 ? "skill" : "tool", `item-${use}`, step++, use),
        ];

    commands.push({
      id: `use-${use}`,
      expectedUse: use,
      events,
      starAfter: starAfterUse === use,
    });

    // Follow multi-item commands at 5, 10, 20, and 30 with an automatic reload.
    if (use === 5 || use === 10 || use === 20 || use === 30) {
      commands.push({
        id: `auto-reload-after-${use}`,
        events: [autoLoad("belt", `bundle-${use}`, step++, use)],
      });
    }
  }

  return commands;
}

/**
 * Flatten commands into a single event log paired with explicit command
 * boundary metadata keyed by absolute event index.
 */
function flattenWithBoundaries(commands) {
  const events = [];
  const boundaries = [];
  for (const command of commands) {
    command.events.forEach((event, index) => {
      events.push(event);
      boundaries.push({
        commandId: command.id,
        isLast: index === command.events.length - 1,
        starAfter: Boolean(
          command.starAfter && index === command.events.length - 1,
        ),
      });
    });
  }
  return { events, boundaries };
}

/**
 * Run all commands uninterrupted on a fresh memory-backed star command state.
 */
async function runUninterrupted(commands, timing = null) {
  const store = createMemoryStateFile();
  const handle = openStarCommandState(store.file);
  const results = [];
  const starNotices = [];

  for (const command of commands) {
    const result = await handle.completeCommand(command.events);
    results.push({
      commandId: command.id,
      counted: result.counted,
      uses: result.state.uses,
      message: result.message,
    });
    if (command.starAfter && timing !== null) {
      const notice = await handle.recordStar(timing);
      starNotices.push({
        afterCommandId: command.id,
        uses: notice.state.uses,
        toolBeltsStarred: notice.state.toolBeltsStarred,
        thanked: notice.state.thanked,
        message: notice.message,
      });
    }
  }

  return {
    state: store.state,
    replaces: store.replaces,
    results,
    starNotices,
  };
}

/**
 * Replay commands through `catchUpSessionEvents` with explicit batch end
 * positions, empty refreshes, buffered incomplete commands, and state reopens.
 */
async function runChunkedCatchUp(
  commands,
  { batchLengths, reopenAfterBatches = new Set(), timing = null },
) {
  const { events: fullLog, boundaries } = flattenWithBoundaries(commands);
  const store = createMemoryStateFile();
  let handle = openStarCommandState(store.file);
  let checkpoint = [];
  let cursor = 0;

  // Buffer of events belonging to the currently incomplete command.
  let activeCommandId = null;
  let activeBuffer = [];
  const submittedIds = new Set();

  const results = [];
  const starNotices = [];
  const batchTrace = [];

  for (let batchIndex = 0; batchIndex < batchLengths.length; batchIndex++) {
    const endIndex = batchLengths[batchIndex];
    const visible = fullLog.slice(0, endIndex);
    const catchup = await catchUpSessionEvents({
      events: {
        async refresh() {
          return visible;
        },
      },
      checkpoint,
    });

    assert.equal(catchup.rebuildRequired, false);
    assert.equal(catchup.newEvents.length, endIndex - cursor);
    checkpoint = catchup.checkpoint;

    let completedInBatch = 0;
    const writesBeforeBatch = store.replaces;
    const usesBeforeBatch = store.state.uses;

    for (const event of catchup.newEvents) {
      const boundary = boundaries[cursor];
      cursor += 1;

      if (activeCommandId === null) {
        activeCommandId = boundary.commandId;
      } else {
        assert.equal(
          boundary.commandId,
          activeCommandId,
          "must finish buffered command before starting the next",
        );
      }

      activeBuffer.push(event);

      if (boundary.isLast) {
        assert.equal(
          submittedIds.has(activeCommandId),
          false,
          `command ${activeCommandId} must be submitted only once`,
        );
        submittedIds.add(activeCommandId);

        const commandToSubmit = activeBuffer;
        const finishedId = activeCommandId;
        activeCommandId = null;
        activeBuffer = [];

        const result = await handle.completeCommand(commandToSubmit);
        completedInBatch += 1;
        results.push({
          commandId: finishedId,
          counted: result.counted,
          uses: result.state.uses,
          message: result.message,
        });

        if (boundary.starAfter && timing !== null) {
          const notice = await handle.recordStar(timing);
          starNotices.push({
            afterCommandId: finishedId,
            uses: notice.state.uses,
            toolBeltsStarred: notice.state.toolBeltsStarred,
            thanked: notice.state.thanked,
            message: notice.message,
          });
        }
      }
    }

    batchTrace.push({
      batchIndex,
      endIndex,
      newEventCount: catchup.newEvents.length,
      completedInBatch,
      bufferedCount: activeBuffer.length,
      usesBeforeBatch,
      usesAfterBatch: store.state.uses,
      writesInBatch: store.replaces - writesBeforeBatch,
    });

    if (reopenAfterBatches.has(batchIndex)) {
      handle = openStarCommandState(store.file);
      assert.deepEqual(await handle.read(), store.state);
    }
  }

  assert.equal(cursor, fullLog.length);
  assert.equal(activeCommandId, null);
  assert.equal(activeBuffer.length, 0);
  assert.equal(submittedIds.size, commands.length);

  return {
    state: store.state,
    replaces: store.replaces,
    results,
    starNotices,
    batchTrace,
  };
}

/**
 * Find the absolute end index (exclusive) of a command by id.
 */
function commandEndIndex(commands, commandId) {
  let index = 0;
  for (const command of commands) {
    index += command.events.length;
    if (command.id === commandId) return index;
  }
  throw new Error(`Unknown command id: ${commandId}`);
}

/**
 * Build batch lengths that:
 * - split multi-item commands at uses 5 and 10 mid-command
 * - put the completion plus the immediately following automatic reload in the next batch
 * - include empty refreshes before, during, and after splits
 * - return reopen batch indices around the 5th and 10th milestones
 */
function buildBatchPlan(commands) {
  const endUse1 = commandEndIndex(commands, "use-1");
  const endUse4 = commandEndIndex(commands, "use-4");
  const endUse5 = commandEndIndex(commands, "use-5");
  const endReload5 = commandEndIndex(commands, "auto-reload-after-5");
  const endUse7 = commandEndIndex(commands, "use-7");
  const endUse9 = commandEndIndex(commands, "use-9");
  const endUse10 = commandEndIndex(commands, "use-10");
  const endReload10 = commandEndIndex(commands, "auto-reload-after-10");
  const endUse20 = commandEndIndex(commands, "use-20");
  const endTotal = commands.reduce((sum, cmd) => sum + cmd.events.length, 0);

  // Split use-5 (4 events) after 2 events, and use-10 (4 events) after 1 event.
  const midUse5 = endUse5 - 2;
  const midUse10 = endUse10 - 3;

  const batchLengths = [
    0, // 0: initial empty refresh
    endUse1, // 1: multi-item command at use 1
    endUse1, // 2: empty refresh after use 1
    endUse4, // 3: through use 4 (includes unload before use 4)
    midUse5, // 4: ends inside multi-item command for use 5
    midUse5, // 5: empty refresh while use 5 is buffered
    endReload5, // 6: completes use 5 plus automatic reload
    endReload5, // 7: empty refresh after reload 5
    endUse7, // 8: through use 7 (star observed here in starred tests)
    endUse9, // 9: through use 9 (includes unload before use 9)
    midUse10, // 10: ends inside multi-item command for use 10
    midUse10, // 11: empty refresh while use 10 is buffered
    endReload10, // 12: completes use 10 plus automatic reload
    endUse20, // 13: through use 20 (includes unload before 16 and reload 20)
    endTotal, // 14: remaining commands through use 30 plus final reload
    endTotal, // 15: trailing empty refresh
  ];

  // Reopen around milestone 5 (after use 4, mid use 5, after reload 5)
  // and around milestone 10 (after use 9, mid use 10, after reload 10).
  const reopenAfterBatches = new Set([3, 4, 6, 9, 10, 12]);

  return { batchLengths, reopenAfterBatches };
}

const milestones = (results) =>
  results
    .filter((entry) => entry.message !== null)
    .map((entry) => [entry.uses, entry.message]);

test("catch-up split inside multi-item commands matches uninterrupted unstarred counts through use 30", async () => {
  const commands = buildCommandsThroughThirty();
  const plan = buildBatchPlan(commands);

  const baseline = await runUninterrupted(commands);
  const replayed = await runChunkedCatchUp(commands, plan);

  assert.deepEqual(replayed.state, baseline.state);
  assert.deepEqual(replayed.results, baseline.results);
  assert.equal(replayed.replaces, baseline.replaces);

  assert.deepEqual(milestones(replayed.results), [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);

  // Empty refreshes and partial buffered batches do not write or advance uses.
  for (const idx of [0, 2, 4, 5, 7, 10, 11, 15]) {
    const entry = replayed.batchTrace[idx];
    assert.equal(entry.completedInBatch, 0);
    assert.equal(entry.writesInBatch, 0);
    assert.equal(entry.usesAfterBatch, entry.usesBeforeBatch);
  }

  // Batches ending inside multi-item commands retain only the partial command.
  assert.equal(replayed.batchTrace[4].bufferedCount, 2);
  assert.equal(replayed.batchTrace[5].bufferedCount, 2);
  assert.equal(replayed.batchTrace[10].bufferedCount, 1);
  assert.equal(replayed.batchTrace[11].bufferedCount, 1);

  // Next batch after each split finishes the command and processes the reload as 1 use total.
  assert.equal(replayed.batchTrace[6].completedInBatch, 2);
  assert.equal(replayed.batchTrace[6].usesBeforeBatch, 4);
  assert.equal(replayed.batchTrace[6].usesAfterBatch, 5);
  assert.equal(replayed.batchTrace[6].writesInBatch, 1);

  assert.equal(replayed.batchTrace[12].completedInBatch, 2);
  assert.equal(replayed.batchTrace[12].usesBeforeBatch, 9);
  assert.equal(replayed.batchTrace[12].usesAfterBatch, 10);
  assert.equal(replayed.batchTrace[12].writesInBatch, 1);
});

test("catch-up split matches uninterrupted straight-away star timing through use 30", async () => {
  const commands = buildCommandsThroughThirty({ starAfterUse: 7 });
  const plan = buildBatchPlan(commands);

  const baseline = await runUninterrupted(commands, "straight-away");
  const replayed = await runChunkedCatchUp(commands, {
    ...plan,
    timing: "straight-away",
  });

  assert.deepEqual(replayed.state, baseline.state);
  assert.deepEqual(replayed.results, baseline.results);
  assert.deepEqual(replayed.starNotices, baseline.starNotices);
  assert.equal(replayed.replaces, baseline.replaces);

  assert.deepEqual(replayed.starNotices, [
    {
      afterCommandId: "use-7",
      uses: 7,
      toolBeltsStarred: true,
      thanked: true,
      message: "thank",
    },
  ]);
  assert.deepEqual(milestones(replayed.results), [
    [5, "ask-tool-belts"],
    [10, "credit-author"],
    [15, "credit-author"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ]);

  // Automatic reload immediately after use 10 stays silent.
  const reloadAfterTen = replayed.results.find(
    (entry) => entry.commandId === "auto-reload-after-10",
  );
  assert.deepEqual(reloadAfterTen, {
    commandId: "auto-reload-after-10",
    counted: false,
    uses: 10,
    message: null,
  });
});

test("catch-up split matches uninterrupted next-fifth-use star timing through use 30", async () => {
  const commands = buildCommandsThroughThirty({ starAfterUse: 7 });
  const plan = buildBatchPlan(commands);

  const baseline = await runUninterrupted(commands, "next-fifth-use");
  const replayed = await runChunkedCatchUp(commands, {
    ...plan,
    timing: "next-fifth-use",
  });

  assert.deepEqual(replayed.state, baseline.state);
  assert.deepEqual(replayed.results, baseline.results);
  assert.deepEqual(replayed.starNotices, baseline.starNotices);
  assert.equal(replayed.replaces, baseline.replaces);

  assert.deepEqual(replayed.starNotices, [
    {
      afterCommandId: "use-7",
      uses: 7,
      toolBeltsStarred: true,
      thanked: false,
      message: null,
    },
  ]);
  assert.deepEqual(milestones(replayed.results), [
    [5, "ask-tool-belts"],
    [10, "thank"],
    [15, "credit-author"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ]);

  // The automatic reload immediately after the split use-10 command must not
  // advance the count or repeat the delayed thanks.
  const reloadAfterTen = replayed.results.find(
    (entry) => entry.commandId === "auto-reload-after-10",
  );
  assert.deepEqual(reloadAfterTen, {
    commandId: "auto-reload-after-10",
    counted: false,
    uses: 10,
    message: null,
  });
  assert.equal(
    replayed.results.filter((entry) => entry.message === "thank").length,
    1,
  );
});

test("multi-item load spanning belt, skill, and tool counts once while unloads do not count", async () => {
  const commands = [
    {
      id: "unload-only",
      events: [unload("belt", "previous", 1, 1), roundEnd(2, 1)],
    },
    {
      id: "multi-load",
      events: [
        userLoad("belt", "suite", 3, 2),
        userLoad("skill", "audit", 4, 2),
        userLoad("tool", "scan", 5, 2),
      ],
    },
    {
      id: "auto-reload",
      events: [autoLoad("belt", "suite", 6, 2)],
    },
  ];

  const baseline = await runUninterrupted(commands);
  const replayed = await runChunkedCatchUp(commands, {
    batchLengths: [0, 2, 3, 4, 4, 6],
    reopenAfterBatches: new Set([2, 3, 4]),
  });

  assert.deepEqual(replayed.state, baseline.state);
  assert.deepEqual(replayed.results, baseline.results);
  assert.deepEqual(replayed.results, [
    { commandId: "unload-only", counted: false, uses: 0, message: null },
    { commandId: "multi-load", counted: true, uses: 1, message: null },
    { commandId: "auto-reload", counted: false, uses: 1, message: null },
  ]);
  assert.equal(replayed.replaces, 1);
});
