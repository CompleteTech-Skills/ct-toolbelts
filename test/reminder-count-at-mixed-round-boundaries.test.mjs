import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openLocalStarStateFile } from "../packages/core/src/local-star-state-file.ts";
import {
  countCommand,
  messageForUse,
  newStarState,
  noticeStar,
  readStarState,
} from "../packages/core/src/star-message.ts";

// Keep thanks timing fixed to a single existing option throughout.
const THANKS_TIMING = "next-fifth-use";
const STATE_KEYS = [
  "version",
  "uses",
  "toolBeltsStarred",
  "thanked",
  "dontAskAgain",
];

function stamp(index) {
  const minutes = Math.floor(index / 60);
  const seconds = index % 60;
  return `2026-12-30T14:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.000Z`;
}

function loadEvent(kind, id, cause, index, round) {
  return {
    type: "load",
    item: { kind, id },
    cause,
    time: stamp(index),
    round,
  };
}

function itemEvent(type, kind, id, index, round) {
  return {
    type,
    item: { kind, id },
    time: stamp(index),
    round,
  };
}

function roundEndEvent(index, round) {
  return {
    type: "round-end",
    time: stamp(index),
    round,
  };
}

/**
 * Build a recorded synthetic session where the 5th and 10th counted uses both
 * happen inside round 2, interleaved with automatic reloads, unloads, first
 * uses, and mixed-cause batches. Total qualifying uses: 31.
 */
function buildMixedRoundSequence() {
  const commands = [];
  let seq = 0;
  let round = 1;

  const push = (label, events) => {
    commands.push({ label, round, events });
    seq += 1;
  };

  // Round 1: uncounted preamble and counted uses 1 through 4.
  push("r1-auto-reload-start", [
    loadEvent("belt", "synth-startup-belt", "automatic", seq, round),
  ]);
  push("r1-first-use-before-user-load", [
    itemEvent("use", "belt", "synth-startup-belt", seq, round),
  ]);

  for (let use = 1; use <= 4; use += 1) {
    push(`r1-user-load-${use}`, [
      loadEvent(
        use % 2 === 0 ? "skill" : "tool",
        `synth-r1-item-${use}`,
        "user",
        seq,
        round,
      ),
    ]);
    if (use === 2) {
      push("r1-auto-reload-mid", [
        loadEvent("skill", "synth-r1-auto-2", "automatic", seq, round),
      ]);
      push("r1-unload-mid", [
        itemEvent("unload", "skill", "synth-r1-item-2", seq, round),
      ]);
    }
    if (use === 4) {
      push("r1-first-use-4", [
        itemEvent("use", "tool", "synth-r1-item-3", seq, round),
      ]);
    }
  }
  push("r1-end", [roundEndEvent(seq, round)]);
  round += 1;

  // Round 2: counted uses 5 through 10 share this round.
  push("r2-auto-reload-open", [
    loadEvent("belt", "synth-r2-open", "automatic", seq, round),
  ]);

  // 5th counted use: mixed belt load with user + automatic records in one batch.
  push("r2-user-load-5-mixed", [
    loadEvent("belt", "synth-r2-belt-5", "user", seq, round),
    loadEvent("skill", "synth-r2-skill-5", "user", seq, round),
    loadEvent("tool", "synth-r2-tool-5", "automatic", seq, round),
  ]);
  push("r2-first-use-5", [
    itemEvent("use", "skill", "synth-r2-skill-5", seq, round),
  ]);
  push("r2-auto-reload-between-5-and-10", [
    loadEvent("tool", "synth-r2-tool-5", "automatic", seq, round),
  ]);
  push("r2-unload-after-5", [
    itemEvent("unload", "belt", "synth-r2-belt-5", seq, round),
  ]);

  for (let use = 6; use <= 9; use += 1) {
    push(`r2-user-load-${use}`, [
      loadEvent(
        use % 2 === 0 ? "skill" : "belt",
        `synth-r2-item-${use}`,
        "user",
        seq,
        round,
      ),
    ]);
    if (use === 7) {
      push("r2-first-use-7", [
        itemEvent("use", "belt", "synth-r2-item-7", seq, round),
      ]);
    }
    if (use === 8) {
      push("r2-auto-reload-8", [
        loadEvent("skill", "synth-r2-auto-8", "automatic", seq, round),
      ]);
      push("r2-unload-8", [
        itemEvent("unload", "skill", "synth-r2-item-8", seq, round),
      ]);
    }
  }

  // 10th counted use: same round (round 2), mixed batch with automatic reload.
  push("r2-user-load-10-mixed", [
    loadEvent("belt", "synth-r2-belt-10", "user", seq, round),
    loadEvent("tool", "synth-r2-tool-10", "automatic", seq, round),
    loadEvent("skill", "synth-r2-skill-10", "user", seq, round),
  ]);
  push("r2-first-use-10", [
    itemEvent("use", "belt", "synth-r2-belt-10", seq, round),
  ]);
  push("r2-unload-10", [
    itemEvent("unload", "belt", "synth-r2-belt-10", seq, round),
  ]);
  push("r2-end", [roundEndEvent(seq, round)]);
  round += 1;

  // Rounds 3+: counted uses 11 through 31 with uncounted events around milestones.
  for (let use = 11; use <= 31; use += 1) {
    const isMilestone = use % 5 === 0;
    if (isMilestone) {
      push(`r${round}-user-load-${use}-mixed`, [
        loadEvent("belt", `synth-belt-${use}`, "user", seq, round),
        loadEvent("skill", `synth-skill-${use}`, "automatic", seq, round),
      ]);
      push(`r${round}-first-use-${use}`, [
        itemEvent("use", "belt", `synth-belt-${use}`, seq, round),
      ]);
      push(`r${round}-auto-reload-${use}`, [
        loadEvent("tool", `synth-auto-${use}`, "automatic", seq, round),
      ]);
      push(`r${round}-unload-${use}`, [
        itemEvent("unload", "belt", `synth-belt-${use}`, seq, round),
      ]);
      push(`r${round}-end`, [roundEndEvent(seq, round)]);
      round += 1;
    } else {
      push(`r${round}-user-load-${use}`, [
        loadEvent(
          use % 3 === 0 ? "tool" : "skill",
          `synth-item-${use}`,
          "user",
          seq,
          round,
        ),
      ]);
    }
  }

  return commands;
}

/**
 * Independently number qualifying uses and derive expected milestone decisions
 * without calling any production helper.
 */
function buildIndependentSchedule(
  commands,
  options = { starBeforeIndex: null },
) {
  const qualifying = [];
  const decisions = [];
  let useNumber = 0;
  let starred = false;
  let thanked = false;

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    if (options.starBeforeIndex === index) {
      starred = true;
    }
    const qualifies = command.events.some(
      (event) => event.type === "load" && event.cause === "user",
    );
    if (!qualifies) {
      decisions.push({
        label: command.label,
        round: command.round,
        counted: false,
        uses: useNumber,
        message: null,
      });
      continue;
    }

    useNumber += 1;
    qualifying.push({
      useNumber,
      index,
      label: command.label,
      round: command.round,
    });

    let message = null;
    if (starred) {
      if (useNumber % 5 === 0) {
        if (!thanked) {
          thanked = true;
          message = "thank";
        } else {
          message = "credit-author";
        }
      }
    } else if (useNumber === 5 || useNumber === 15 || useNumber === 25) {
      message = "ask-tool-belts";
    } else if (useNumber === 10 || useNumber === 20 || useNumber === 30) {
      message = "ask-author";
    }

    decisions.push({
      label: command.label,
      round: command.round,
      counted: true,
      uses: useNumber,
      message,
    });
  }

  return { qualifying, decisions };
}

function runSinglePass(commands, options = { starBeforeIndex: null }) {
  let state = { ...newStarState };
  const results = [];

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    if (options.starBeforeIndex === index) {
      const noticed = noticeStar(state, THANKS_TIMING);
      assert.equal(noticed.message, null);
      state = noticed.state;
    }

    const step = countCommand(state, command.events);
    if (!step.counted) {
      state = step.state;
      results.push({
        label: command.label,
        round: command.round,
        counted: false,
        uses: state.uses,
        message: null,
      });
      continue;
    }

    const evaluated = messageForUse(step.state);
    state = evaluated.state;
    results.push({
      label: command.label,
      round: command.round,
      counted: true,
      uses: state.uses,
      message: evaluated.message,
    });
  }

  return { state, results };
}

async function withTempStatePath(action) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "reminder-mixed-rounds-")),
  );
  const path = join(dir, "star-state.json");
  try {
    return await action(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function assertStoredStatePrivacyAndShape(path, expectedState) {
  const raw = await readFile(path, "utf8");
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed), STATE_KEYS);
  assert.deepEqual(readStarState(raw), expectedState);
  assert.equal(raw.includes("synth-"), false);
  assert.equal(raw.includes("2026-12-30T14:"), false);
  assert.equal(raw.includes('"type"'), false);
}

async function runIncrementalWithRestarts(
  commands,
  restartIndices,
  options = { starBeforeIndex: null },
) {
  return withTempStatePath(async (path) => {
    const restartSet = new Set(restartIndices);
    let counter = openCommandReminderCount(openLocalStarStateFile(path));
    const results = [];
    let lastState = { ...newStarState };

    for (let index = 0; index < commands.length; index += 1) {
      if (restartSet.has(index)) {
        counter = openCommandReminderCount(openLocalStarStateFile(path));
        const reopenedState = await counter.read();
        assert.deepEqual(
          reopenedState,
          lastState,
          `reopening before index ${index} must preserve saved state`,
        );
      }

      if (options.starBeforeIndex === index) {
        const noticed = await counter.recordStar(THANKS_TIMING);
        assert.equal(noticed.message, null);
        assert.equal(noticed.state.toolBeltsStarred, true);
        lastState = noticed.state;
        await assertStoredStatePrivacyAndShape(path, lastState);
      }

      const command = commands[index];
      const result = await counter.recordCommandBatch(command.events);
      lastState = result.state;
      results.push({
        label: command.label,
        round: command.round,
        counted: result.counted,
        uses: result.state.uses,
        message: result.message,
      });
    }

    await assertStoredStatePrivacyAndShape(path, lastState);
    return { state: lastState, results };
  });
}

test("unstarred fifth and tenth counted uses in the same round match across restart", async () => {
  const commands = buildMixedRoundSequence();
  const schedule = buildIndependentSchedule(commands);

  const fifth = schedule.qualifying.find((entry) => entry.useNumber === 5);
  const tenth = schedule.qualifying.find((entry) => entry.useNumber === 10);
  assert.ok(fifth && tenth);
  assert.equal(fifth.round, 2);
  assert.equal(tenth.round, 2);
  assert.equal(fifth.round, tenth.round);

  const restartBetweenFiveAndTen = commands.findIndex(
    (command) => command.label === "r2-auto-reload-between-5-and-10",
  );
  assert.ok(
    restartBetweenFiveAndTen > fifth.index &&
      restartBetweenFiveAndTen < tenth.index,
  );

  const singlePass = runSinglePass(commands);
  const incremental = await runIncrementalWithRestarts(commands, [
    restartBetweenFiveAndTen,
  ]);

  assert.deepEqual(singlePass.results, schedule.decisions);
  assert.deepEqual(incremental.results, schedule.decisions);
  assert.deepEqual(incremental.results, singlePass.results);
  assert.deepEqual(incremental.state, singlePass.state);
  assert.equal(incremental.state.uses, 31);
  assert.equal(incremental.state.toolBeltsStarred, false);
  assert.equal(incremental.state.thanked, false);

  const milestoneDecisions = schedule.decisions
    .filter((entry) => entry.counted && entry.uses % 5 === 0)
    .map((entry) => [entry.uses, entry.message]);
  assert.deepEqual(milestoneDecisions, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
});

test("pre-recorded star with next-fifth-use timing matches across restart between uses 5 and 10", async () => {
  const commands = buildMixedRoundSequence();
  const starBeforeIndex = 0;
  const schedule = buildIndependentSchedule(commands, { starBeforeIndex });

  const fifth = schedule.qualifying.find((entry) => entry.useNumber === 5);
  const tenth = schedule.qualifying.find((entry) => entry.useNumber === 10);
  assert.ok(fifth && tenth);
  assert.equal(fifth.round, tenth.round);

  const restartIndices = [fifth.index + 1, tenth.index + 1];
  const singlePass = runSinglePass(commands, { starBeforeIndex });
  const incremental = await runIncrementalWithRestarts(
    commands,
    restartIndices,
    { starBeforeIndex },
  );

  assert.deepEqual(singlePass.results, schedule.decisions);
  assert.deepEqual(incremental.results, schedule.decisions);
  assert.deepEqual(incremental.results, singlePass.results);
  assert.deepEqual(incremental.state, singlePass.state);
  assert.equal(incremental.state.uses, 31);
  assert.equal(incremental.state.toolBeltsStarred, true);
  assert.equal(incremental.state.thanked, true);

  const milestoneDecisions = schedule.decisions
    .filter((entry) => entry.counted && entry.uses % 5 === 0)
    .map((entry) => [entry.uses, entry.message]);
  assert.deepEqual(milestoneDecisions, [
    [5, "thank"],
    [10, "credit-author"],
    [15, "credit-author"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ]);
});

test("star recorded at the restart between uses 5 and 10 emits thank once at use 10", async () => {
  const commands = buildMixedRoundSequence();
  const restartIndex = commands.findIndex(
    (command) => command.label === "r2-unload-after-5",
  );
  assert.ok(restartIndex > 0);

  const schedule = buildIndependentSchedule(commands, {
    starBeforeIndex: restartIndex,
  });
  const singlePass = runSinglePass(commands, {
    starBeforeIndex: restartIndex,
  });
  const incremental = await runIncrementalWithRestarts(
    commands,
    [restartIndex],
    { starBeforeIndex: restartIndex },
  );

  assert.deepEqual(singlePass.results, schedule.decisions);
  assert.deepEqual(incremental.results, schedule.decisions);
  assert.deepEqual(incremental.results, singlePass.results);
  assert.deepEqual(incremental.state, singlePass.state);

  const milestoneDecisions = schedule.decisions
    .filter((entry) => entry.counted && entry.uses % 5 === 0)
    .map((entry) => [entry.uses, entry.message]);
  assert.deepEqual(milestoneDecisions, [
    [5, "ask-tool-belts"],
    [10, "thank"],
    [15, "credit-author"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ]);

  const thankedMessages = incremental.results.filter(
    (entry) => entry.message === "thank",
  );
  assert.equal(thankedMessages.length, 1);
  assert.equal(thankedMessages[0].uses, 10);
});
