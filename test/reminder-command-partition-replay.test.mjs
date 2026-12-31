import test from "node:test";
import assert from "node:assert/strict";
import {
  countCommand,
  messageForUse,
  newStarState,
  noticeStar,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const stateKeys = [
  "version",
  "uses",
  "toolBeltsStarred",
  "thanked",
  "dontAskAgain",
];

function stamp(index) {
  const minutes = Math.floor(index / 60);
  const seconds = index % 60;
  return `2026-12-30T10:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.000Z`;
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

function buildCommandSequence() {
  const commands = [];
  let round = 1;
  let seq = 0;

  const push = (label, events, expectedCounted, expectedUnstarred) => {
    commands.push({
      label,
      events,
      expectedCounted,
      expectedUnstarred,
    });
    seq += 1;
  };

  // Start with uncounted preamble commands before the first manual load.
  push("initial-empty-round", [], false, null);
  push(
    "initial-automatic-reload",
    [loadEvent("belt", "startup-belt", "automatic", seq, round)],
    false,
    null,
  );

  // Produce 32 counted uses, mixing manual loads, multi-load commands,
  // automatic reloads, empty rounds, first uses, and unloads. Every milestone
  // (5, 10, 15, 20, 25, 30) is immediately followed by silent commands.
  for (let use = 1; use <= 32; use += 1) {
    const id = `item-${use}`;
    let events;
    if (use % 5 === 0) {
      // Multi-event manual belt load with an automatic reload in the same command.
      events = [
        loadEvent("belt", `belt-${use}`, "user", seq, round),
        loadEvent("skill", `skill-${use}`, "user", seq, round),
        loadEvent("tool", `tool-${use}`, "automatic", seq, round),
      ];
    } else if (use % 3 === 0) {
      events = [loadEvent("tool", id, "user", seq, round)];
    } else if (use % 2 === 0) {
      events = [loadEvent("skill", id, "user", seq, round)];
    } else {
      events = [loadEvent("belt", id, "user", seq, round)];
    }

    let expectedUnstarred = null;
    if (use === 5 || use === 15 || use === 25) {
      expectedUnstarred = "ask-tool-belts";
    } else if (use === 10 || use === 20 || use === 30) {
      expectedUnstarred = "ask-author";
    }

    push(`manual-use-${use}`, events, true, expectedUnstarred);

    if (use % 5 === 0) {
      // Immediately follow each milestone with silent commands to verify
      // uncounted operations never re-emit the milestone message.
      push(
        `post-milestone-${use}-empty`,
        [{ type: "round-end", time: stamp(seq), round }],
        false,
        null,
      );
      round += 1;
      push(
        `post-milestone-${use}-automatic-reload`,
        [loadEvent("belt", `belt-${use}`, "automatic", seq, round)],
        false,
        null,
      );
      push(
        `post-milestone-${use}-first-use`,
        [itemEvent("use", "skill", `skill-${use}`, seq, round)],
        false,
        null,
      );
      push(
        `post-milestone-${use}-unload`,
        [itemEvent("unload", "belt", `belt-${use}`, seq, round)],
        false,
        null,
      );
    } else if (use === 3 || use === 12 || use === 22) {
      push(`empty-round-after-${use}`, [], false, null);
    } else if (use === 7 || use === 17 || use === 27) {
      push(
        `first-use-after-${use}`,
        [itemEvent("use", "belt", id, seq, round)],
        false,
        null,
      );
    } else if (use === 9 || use === 19 || use === 29) {
      push(
        `unload-after-${use}`,
        [itemEvent("unload", "belt", id, seq, round)],
        false,
        null,
      );
    }
  }

  return commands;
}

function runCommand(state, events) {
  const step = countCommand(state, events);
  if (!step.counted) {
    return {
      state: step.state,
      counted: false,
      message: null,
    };
  }
  const evaluated = messageForUse(step.state);
  return {
    state: evaluated.state,
    counted: true,
    message: evaluated.message,
  };
}

function runSegment(initialState, commands) {
  let state = initialState;
  const records = [];
  for (const command of commands) {
    const result = runCommand(state, command.events);
    state = result.state;
    records.push({
      label: command.label,
      counted: result.counted,
      uses: result.state.uses,
      message: result.message,
    });
  }
  return { state, records };
}

function restartState(state) {
  const serialized = writeStarState(state);
  assert.deepEqual(Object.keys(JSON.parse(serialized)), stateKeys);
  return readStarState(serialized);
}

test("unstarred command sequence matches uninterrupted replay at every split", () => {
  const commands = buildCommandSequence();
  assert.ok(commands.length > 30);

  const baseline = runSegment({ ...newStarState }, commands);
  assert.equal(baseline.state.uses, 32);
  assert.deepEqual(
    baseline.records.map((entry) => entry.message),
    commands.map((command) => command.expectedUnstarred),
  );
  assert.deepEqual(
    baseline.records.map((entry) => entry.counted),
    commands.map((command) => command.expectedCounted),
  );

  // Confirm milestone entries and the silent commands immediately after them.
  for (const [milestone, expectedMessage] of [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]) {
    const index = commands.findIndex(
      (command) => command.label === `manual-use-${milestone}`,
    );
    assert.ok(index >= 0);
    assert.equal(baseline.records[index].message, expectedMessage);
    assert.equal(baseline.records[index].uses, milestone);
    assert.equal(baseline.records[index + 1].counted, false);
    assert.equal(baseline.records[index + 1].message, null);
    assert.equal(baseline.records[index + 2].counted, false);
    assert.equal(baseline.records[index + 2].message, null);
    assert.equal(baseline.records[index + 3].counted, false);
    assert.equal(baseline.records[index + 3].message, null);
    assert.equal(baseline.records[index + 4].counted, false);
    assert.equal(baseline.records[index + 4].message, null);
  }

  for (let split = 0; split <= commands.length; split += 1) {
    const startState = split === 0 ? readStarState(null) : { ...newStarState };
    const prefix = runSegment(startState, commands.slice(0, split));
    const restored = restartState(prefix.state);
    const suffix = runSegment(restored, commands.slice(split));

    assert.deepEqual(
      [...prefix.records, ...suffix.records],
      baseline.records,
      `records diverged at split ${split}`,
    );
    assert.deepEqual(
      suffix.state,
      baseline.state,
      `final state diverged at split ${split}`,
    );
  }
});

test("star observation before or after restart preserves parity for both thanks options", () => {
  const commands = buildCommandSequence();
  const injectionPoints = [
    commands.findIndex((command) => command.label === "manual-use-5"),
    commands.findIndex((command) => command.label === "post-milestone-5-empty"),
    commands.findIndex((command) => command.label === "manual-use-10"),
  ];

  for (const timing of ["straight-away", "next-fifth-use"]) {
    for (const injectAt of injectionPoints) {
      assert.ok(injectAt > 0);

      // Uninterrupted baseline with local star observation injected at injectAt.
      const basePrefix = runSegment(
        { ...newStarState },
        commands.slice(0, injectAt),
      );
      const baseNotice = noticeStar(basePrefix.state, timing);
      const baseSuffix = runSegment(baseNotice.state, commands.slice(injectAt));

      const expectedThankCount = 1;
      const allBaseMessages = [
        ...basePrefix.records.map((entry) => entry.message),
        baseNotice.message,
        ...baseSuffix.records.map((entry) => entry.message),
      ];
      assert.equal(
        allBaseMessages.filter((message) => message === "thank").length,
        expectedThankCount,
        `expected exactly one thank for ${timing} at injectAt=${injectAt}`,
      );

      // Build explicit expected messages for the suffix after star observation.
      let expectedThankPending = timing === "next-fifth-use";
      const expectedSuffixMessages = [];
      let uses = baseNotice.state.uses;
      for (const command of commands.slice(injectAt)) {
        if (!command.expectedCounted) {
          expectedSuffixMessages.push(null);
          continue;
        }
        uses += 1;
        if (uses % 5 !== 0) {
          expectedSuffixMessages.push(null);
        } else if (expectedThankPending) {
          expectedThankPending = false;
          expectedSuffixMessages.push("thank");
        } else {
          expectedSuffixMessages.push("credit-author");
        }
      }
      assert.equal(
        baseNotice.message,
        timing === "straight-away" ? "thank" : null,
      );
      assert.deepEqual(
        baseSuffix.records.map((entry) => entry.message),
        expectedSuffixMessages,
      );

      // Inject before restart (serialized after noticeStar) and after restart
      // (serialized before noticeStar).
      for (const side of ["before-restart", "after-restart"]) {
        for (let split = 0; split <= commands.length; split += 1) {
          let state = { ...newStarState };
          let records = [];
          let noticeMessage = null;

          for (let index = 0; index <= commands.length; index += 1) {
            if (index === injectAt && side === "before-restart") {
              const noticed = noticeStar(state, timing);
              state = noticed.state;
              noticeMessage = noticed.message;
            }
            if (index === split) {
              state = restartState(state);
            }
            if (index === injectAt && side === "after-restart") {
              const noticed = noticeStar(state, timing);
              state = noticed.state;
              noticeMessage = noticed.message;
            }
            if (index < commands.length) {
              const result = runCommand(state, commands[index].events);
              state = result.state;
              records.push({
                label: commands[index].label,
                counted: result.counted,
                uses: result.state.uses,
                message: result.message,
              });
            }
          }

          assert.equal(
            noticeMessage,
            baseNotice.message,
            `notice diverged for ${timing}, injectAt=${injectAt}, ${side}, split=${split}`,
          );
          assert.deepEqual(
            records,
            [...basePrefix.records, ...baseSuffix.records],
            `records diverged for ${timing}, injectAt=${injectAt}, ${side}, split=${split}`,
          );
          assert.deepEqual(
            state,
            baseSuffix.state,
            `final state diverged for ${timing}, injectAt=${injectAt}, ${side}, split=${split}`,
          );
        }
      }
    }
  }
});

test("opted-out state remains silent and keeps counting across restarts", () => {
  const commands = buildCommandSequence();
  const optedOutStart = { ...newStarState, dontAskAgain: true };
  const baseline = runSegment(optedOutStart, commands);

  assert.equal(baseline.state.uses, 32);
  assert.ok(baseline.records.every((entry) => entry.message === null));

  for (const timing of ["straight-away", "next-fifth-use"]) {
    const split = commands.findIndex(
      (command) => command.label === "manual-use-5",
    );
    const prefix = runSegment(optedOutStart, commands.slice(0, split));
    const noticed = noticeStar(restartState(prefix.state), timing);
    assert.equal(noticed.message, null);
    assert.equal(noticed.state.toolBeltsStarred, true);
    const suffix = runSegment(
      restartState(noticed.state),
      commands.slice(split),
    );
    assert.equal(suffix.state.uses, 32);
    assert.ok(suffix.records.every((entry) => entry.message === null));
  }
});
