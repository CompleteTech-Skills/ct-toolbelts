import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function userLoad(id, round) {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "user",
    time: `2026-12-31T12:${String(Math.floor(round / 60)).padStart(2, "0")}:${String(round % 60).padStart(2, "0")}.000Z`,
    round,
  };
}

function automaticLoad(id, round) {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "automatic",
    time: `2026-12-31T12:${String(Math.floor(round / 60)).padStart(2, "0")}:${String(round % 60).padStart(2, "0")}.000Z`,
    round,
  };
}

// Serialized fixture file whose injected failures always reject *before*
// mutating stored text. These tests do not assume retries are safe after an
// ambiguous write where publication status is unknown.
function createSerializedFixtureFile(initialState) {
  let stored = writeStarState(initialState);
  let tail = Promise.resolve();
  let failNextError = null;
  let replaceAttempts = 0;
  let replaceCommits = 0;

  const file = {
    async read() {
      return stored;
    },
    async replace(next) {
      replaceAttempts += 1;
      if (failNextError !== null) {
        const error = failNextError;
        failNextError = null;
        throw error;
      }
      stored = next;
      replaceCommits += 1;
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
    get rawText() {
      return stored;
    },
    get snapshot() {
      return readStarState(stored);
    },
    get replaceAttempts() {
      return replaceAttempts;
    },
    get replaceCommits() {
      return replaceCommits;
    },
    rejectNextReplace(message) {
      failNextError = new Error(message);
    },
  };
}

async function assertTwoReadersSee(store, expectedState, label) {
  const readerA = openStarCommandState(store.file);
  const readerB = openStarCommandState(store.file);
  const [stateA, stateB] = await Promise.all([readerA.read(), readerB.read()]);
  assert.deepEqual(stateA, expectedState, `${label} (reader A)`);
  assert.deepEqual(stateB, expectedState, `${label} (reader B)`);
}

async function runMilestoneScenario({
  label,
  initialUses,
  milestoneUse,
  expectedUnstarredMessage,
  timing = null,
  optOutBetweenAttempts = false,
  followToUse = null,
}) {
  const initialState = { ...newStarState, uses: initialUses };
  const actualStore = createSerializedFixtureFile(initialState);
  const referenceStore = createSerializedFixtureFile(initialState);

  const actualLog = [];
  const referenceLog = [];
  const failedCommand = [userLoad(`belt:failed-${milestoneUse}`, milestoneUse)];
  const reloadCommand = [
    automaticLoad(`belt:auto-reload-${milestoneUse}`, milestoneUse + 1),
  ];
  const multiUserLoadCommand = [
    userLoad(`belt:multi-a-${milestoneUse}`, milestoneUse + 2),
    userLoad(`belt:multi-b-${milestoneUse}`, milestoneUse + 2),
    userLoad(`belt:multi-c-${milestoneUse}`, milestoneUse + 2),
  ];

  // Record star state first when testing a thanks timing.
  if (timing !== null) {
    const actualStar = await openStarCommandState(actualStore.file).recordStar(
      timing,
    );
    const refStar = await openStarCommandState(referenceStore.file).recordStar(
      timing,
    );
    actualLog.push({ kind: "recordStar", ...actualStar });
    referenceLog.push({ kind: "recordStar", ...refStar });
  }

  const preFailureState = actualStore.snapshot;
  const preFailureText = actualStore.rawText;
  const commitsBeforeFailure = actualStore.replaceCommits;
  const attemptsBeforeFailure = actualStore.replaceAttempts;

  // Reject storage replacement before publication at the reminder milestone.
  actualStore.rejectNextReplace("rejected replacement before publication");
  const writer = openStarCommandState(actualStore.file);
  const rejectedOutcome = await writer.completeCommand(failedCommand).then(
    (result) => ({ rejected: false, result }),
    (error) => ({ rejected: true, error }),
  );
  assert.equal(rejectedOutcome.rejected, true, `${label}: write must reject`);
  assert.match(
    rejectedOutcome.error.message,
    /rejected replacement before publication/,
    label,
  );
  assert.equal(
    actualStore.rawText,
    preFailureText,
    `${label}: failed publication must not alter stored text`,
  );
  assert.equal(
    actualStore.replaceAttempts,
    attemptsBeforeFailure + 1,
    `${label}: failed command attempted one replacement`,
  );
  assert.equal(
    actualStore.replaceCommits,
    commitsBeforeFailure,
    `${label}: failed command committed no replacement`,
  );

  // Two readers opened against the serialized fixture file see no milestone.
  await assertTwoReadersSee(
    actualStore,
    preFailureState,
    `${label}: after rejected write`,
  );

  // Optionally record an opt-out between the failed attempt and subsequent
  // successful commands.
  if (optOutBetweenAttempts) {
    const actualOptOut = await openStarCommandState(
      actualStore.file,
    ).setDontAskAgain();
    const refOptOut = await openStarCommandState(
      referenceStore.file,
    ).setDontAskAgain();
    actualLog.push({ kind: "optOut", state: actualOptOut });
    referenceLog.push({ kind: "optOut", state: refOptOut });
    await assertTwoReadersSee(
      actualStore,
      actualOptOut,
      `${label}: after opt-out`,
    );
  }

  // Interleave an automatic reload before retry: must not count or write.
  const attemptsBeforeReload = actualStore.replaceAttempts;
  const actualReload = await openStarCommandState(
    actualStore.file,
  ).completeCommand(reloadCommand);
  const refReload = await openStarCommandState(
    referenceStore.file,
  ).completeCommand(reloadCommand);
  assert.equal(actualReload.counted, false, `${label}: reload must not count`);
  assert.equal(actualReload.message, null, `${label}: reload has no reminder`);
  assert.equal(
    actualStore.replaceAttempts,
    attemptsBeforeReload,
    `${label}: reload must not write`,
  );
  actualLog.push({ kind: "reload", ...actualReload });
  referenceLog.push({ kind: "reload", ...refReload });

  // Interleave a command with multiple user loads before retry: counts once.
  const actualMulti = await openStarCommandState(
    actualStore.file,
  ).completeCommand(multiUserLoadCommand);
  const refMulti = await openStarCommandState(
    referenceStore.file,
  ).completeCommand(multiUserLoadCommand);
  assert.equal(actualMulti.counted, true, `${label}: multi-load counts`);
  assert.equal(
    actualMulti.state.uses,
    milestoneUse,
    `${label}: multi-load command counts as exactly one use`,
  );
  actualLog.push({ kind: "multiUserLoad", ...actualMulti });
  referenceLog.push({ kind: "multiUserLoad", ...refMulti });

  // Two readers see the committed milestone state after the multi-load command.
  await assertTwoReadersSee(
    actualStore,
    actualMulti.state,
    `${label}: after multi-load command`,
  );

  // Explicitly reopen and replay the failed command: counts once.
  const reopenedForRetry = openStarCommandState(actualStore.file);
  const actualRetry = await reopenedForRetry.completeCommand(failedCommand);
  const refRetry = await openStarCommandState(
    referenceStore.file,
  ).completeCommand(failedCommand);
  assert.equal(actualRetry.counted, true, `${label}: retry counts`);
  assert.equal(
    actualRetry.state.uses,
    milestoneUse + 1,
    `${label}: replaying failed command counts once`,
  );
  assert.equal(
    actualRetry.message,
    null,
    `${label}: post-milestone retry emits no duplicate reminder`,
  );
  actualLog.push({ kind: "retry", ...actualRetry });
  referenceLog.push({ kind: "retry", ...refRetry });

  // Optionally continue to a later milestone to verify downstream state.
  if (followToUse !== null) {
    for (let nextUse = milestoneUse + 2; nextUse <= followToUse; nextUse += 1) {
      const cmd = [userLoad(`belt:follow-${nextUse}`, nextUse + 10)];
      const actualStep = await openStarCommandState(
        actualStore.file,
      ).completeCommand(cmd);
      const refStep = await openStarCommandState(
        referenceStore.file,
      ).completeCommand(cmd);
      actualLog.push({ kind: `follow-${nextUse}`, ...actualStep });
      referenceLog.push({ kind: `follow-${nextUse}`, ...refStep });
    }
  }

  // Compare committed state and every returned message with sequential history
  // containing only successful commands.
  assert.deepEqual(
    actualStore.snapshot,
    referenceStore.snapshot,
    `${label}: committed state must match sequential successful history`,
  );
  assert.deepEqual(
    actualLog,
    referenceLog,
    `${label}: returned messages and states must match sequential successful history`,
  );
  assert.equal(
    actualStore.replaceCommits,
    referenceStore.replaceCommits,
    `${label}: committed writes match sequential successful history`,
  );

  if (timing === null && !optOutBetweenAttempts) {
    assert.equal(
      actualMulti.message,
      expectedUnstarredMessage,
      `${label}: unstarred milestone message`,
    );
  }
  if (timing === "straight-away" && !optOutBetweenAttempts) {
    assert.equal(
      actualLog[0].message,
      "thank",
      `${label}: straight-away star thanks once`,
    );
    assert.equal(
      actualMulti.message,
      "credit-author",
      `${label}: straight-away milestone credits author`,
    );
  }
  if (timing === "next-fifth-use" && !optOutBetweenAttempts) {
    assert.equal(
      actualLog[0].message,
      null,
      `${label}: next-fifth-use star defers thanks`,
    );
    assert.equal(
      actualMulti.message,
      "thank",
      `${label}: next-fifth-use milestone thanks once`,
    );
    if (followToUse !== null) {
      const followMilestone = actualLog.find(
        (entry) => entry.kind === `follow-${followToUse}`,
      );
      assert.equal(
        followMilestone.message,
        "credit-author",
        `${label}: following fifth use credits author`,
      );
    }
  }
  if (optOutBetweenAttempts) {
    assert.equal(
      actualMulti.message,
      null,
      `${label}: opt-out suppresses milestone message`,
    );
    if (timing === "next-fifth-use") {
      assert.equal(
        actualMulti.state.thanked,
        false,
        `${label}: opt-out leaves deferred thanks unset`,
      );
    }
    if (followToUse !== null) {
      const followMilestone = actualLog.find(
        (entry) => entry.kind === `follow-${followToUse}`,
      );
      assert.equal(
        followMilestone.message,
        null,
        `${label}: opt-out suppresses later milestone message`,
      );
    }
  }
}

test("rejected write before publication at project turn (use 5)", async (t) => {
  await t.test("unstarred without opt-out", async () => {
    await runMilestoneScenario({
      label: "project turn unstarred",
      initialUses: 4,
      milestoneUse: 5,
      expectedUnstarredMessage: "ask-tool-belts",
    });
  });

  await t.test("unstarred with opt-out between attempts", async () => {
    await runMilestoneScenario({
      label: "project turn unstarred with opt-out",
      initialUses: 4,
      milestoneUse: 5,
      expectedUnstarredMessage: "ask-tool-belts",
      optOutBetweenAttempts: true,
    });
  });

  await t.test("starred with straight-away thanks", async () => {
    await runMilestoneScenario({
      label: "project turn straight-away thanks",
      initialUses: 4,
      milestoneUse: 5,
      expectedUnstarredMessage: "ask-tool-belts",
      timing: "straight-away",
      followToUse: 10,
    });
  });

  await t.test("starred with next-fifth-use thanks", async () => {
    await runMilestoneScenario({
      label: "project turn next-fifth-use thanks",
      initialUses: 4,
      milestoneUse: 5,
      expectedUnstarredMessage: "ask-tool-belts",
      timing: "next-fifth-use",
      followToUse: 10,
    });
  });

  await t.test(
    "starred with next-fifth-use thanks and opt-out between attempts",
    async () => {
      await runMilestoneScenario({
        label: "project turn next-fifth-use thanks with opt-out",
        initialUses: 4,
        milestoneUse: 5,
        expectedUnstarredMessage: "ask-tool-belts",
        timing: "next-fifth-use",
        optOutBetweenAttempts: true,
        followToUse: 10,
      });
    },
  );
});

test("rejected write before publication at author turn (use 10)", async (t) => {
  await t.test("unstarred without opt-out", async () => {
    await runMilestoneScenario({
      label: "author turn unstarred",
      initialUses: 9,
      milestoneUse: 10,
      expectedUnstarredMessage: "ask-author",
    });
  });

  await t.test("unstarred with opt-out between attempts", async () => {
    await runMilestoneScenario({
      label: "author turn unstarred with opt-out",
      initialUses: 9,
      milestoneUse: 10,
      expectedUnstarredMessage: "ask-author",
      optOutBetweenAttempts: true,
    });
  });

  await t.test("starred with straight-away thanks", async () => {
    await runMilestoneScenario({
      label: "author turn straight-away thanks",
      initialUses: 9,
      milestoneUse: 10,
      expectedUnstarredMessage: "ask-author",
      timing: "straight-away",
      followToUse: 15,
    });
  });

  await t.test("starred with next-fifth-use thanks", async () => {
    await runMilestoneScenario({
      label: "author turn next-fifth-use thanks",
      initialUses: 9,
      milestoneUse: 10,
      expectedUnstarredMessage: "ask-author",
      timing: "next-fifth-use",
      followToUse: 15,
    });
  });

  await t.test(
    "starred with next-fifth-use thanks and opt-out between attempts",
    async () => {
      await runMilestoneScenario({
        label: "author turn next-fifth-use thanks with opt-out",
        initialUses: 9,
        milestoneUse: 10,
        expectedUnstarredMessage: "ask-author",
        timing: "next-fifth-use",
        optOutBetweenAttempts: true,
        followToUse: 15,
      });
    },
  );
});

test("unsuccessful publication yields no reminder and retry counts once with straight-away opt-out", async () => {
  await runMilestoneScenario({
    label: "project turn straight-away with opt-out",
    initialUses: 4,
    milestoneUse: 5,
    expectedUnstarredMessage: "ask-tool-belts",
    timing: "straight-away",
    optOutBetweenAttempts: true,
    followToUse: 10,
  });
});
