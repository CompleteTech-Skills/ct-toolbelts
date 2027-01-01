import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const DOCUMENTED_STAR_STATE_KEYS = Object.freeze([
  "dontAskAgain",
  "thanked",
  "toolBeltsStarred",
  "uses",
  "version",
]);

function makeDeferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeAuditedLockedFile(initialState = null) {
  let stored = initialState === null ? null : writeStarState(initialState);
  let tail = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let nextReplaceError = null;
  let beforeRead = null;
  const replacements = [];

  const file = {
    async read() {
      assert.equal(activeLocks, 1, "read must run while holding the file lock");
      if (beforeRead) {
        const hook = beforeRead;
        beforeRead = null;
        await hook();
      }
      reads += 1;
      return stored;
    },
    async replace(text) {
      assert.equal(
        activeLocks,
        1,
        "replace must run while holding the file lock",
      );
      if (nextReplaceError) {
        const error = nextReplaceError;
        nextReplaceError = null;
        throw error;
      }
      replaces += 1;
      stored = text;
      replacements.push(text);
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
    get text() {
      return stored;
    },
    get state() {
      return readStarState(stored);
    },
    get replacements() {
      return [...replacements];
    },
    get counts() {
      return { reads, replaces, locks, maxActiveLocks };
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
    onNextRead(hook) {
      beforeRead = hook;
    },
  };
}

function createSyntheticProfile({
  label,
  sessionIds,
  projectLabels,
  itemPrefixes,
  baseEpochMs,
  stepSeconds,
  roundOffset,
}) {
  let tick = 0;
  const tokens = new Set([
    label,
    ...sessionIds,
    ...projectLabels,
    itemPrefixes.belt,
    itemPrefixes.skill,
    itemPrefixes.tool,
  ]);

  function remember(value) {
    tokens.add(value);
    return value;
  }

  function nextTime() {
    const iso = new Date(
      baseEpochMs + tick++ * stepSeconds * 1000,
    ).toISOString();
    remember(iso);
    remember(iso.slice(0, 10));
    remember(iso.slice(0, 4));
    return iso;
  }

  function pickSession(step) {
    return sessionIds[step % sessionIds.length];
  }

  function pickProject(step) {
    return projectLabels[step % projectLabels.length];
  }

  function makeItemId(kind, step, suffix) {
    const project = pickProject(step);
    const session = pickSession(step);
    const itemName = remember(`${itemPrefixes[kind]}-${suffix}-${step}`);
    return remember(`${project}/${session}/${itemName}`);
  }

  function roundFor(step) {
    return roundOffset + step + 1;
  }

  function userLoad(kind, step, suffix, extraMetadata = false) {
    const event = {
      type: "load",
      item: { kind, id: makeItemId(kind, step, suffix) },
      cause: "user",
      time: nextTime(),
      round: roundFor(step),
    };
    if (extraMetadata) {
      // Synthetic caller properties that must never reach serialized StarState.
      event.sessionId = remember(`${pickSession(step)}-meta-${step}`);
      event.projectLabel = remember(`${pickProject(step)}-meta-${step}`);
      event.itemLabel = remember(`${itemPrefixes[kind]}-label-${step}`);
    }
    return event;
  }

  function autoLoad(kind, step, suffix) {
    return {
      type: "load",
      item: { kind, id: makeItemId(kind, step, suffix) },
      cause: "automatic",
      time: nextTime(),
      round: roundFor(step),
    };
  }

  function itemUse(kind, step, suffix) {
    return {
      type: "use",
      item: { kind, id: makeItemId(kind, step, suffix) },
      time: nextTime(),
      round: roundFor(step),
    };
  }

  function itemUnload(kind, step, suffix) {
    return {
      type: "unload",
      item: { kind, id: makeItemId(kind, step, suffix) },
      time: nextTime(),
      round: roundFor(step),
    };
  }

  function roundEnd(step) {
    return {
      type: "round-end",
      time: nextTime(),
      round: roundFor(step),
    };
  }

  return {
    label,
    tokens,
    countedBatch(step) {
      switch (step % 5) {
        case 1:
          return [userLoad("belt", step, "solo-belt")];
        case 2:
          return [userLoad("skill", step, "solo-skill")];
        case 3:
          return [userLoad("tool", step, "solo-tool")];
        case 4:
          return [
            userLoad("belt", step, "mixed-belt"),
            userLoad("skill", step, "mixed-skill"),
            userLoad("tool", step, "mixed-tool"),
            autoLoad("skill", step, "pinned-helper"),
            itemUse("tool", step, "mixed-tool"),
            itemUnload("skill", step, "old-skill"),
            roundEnd(step),
          ];
        default:
          return [
            autoLoad("belt", step, "reloaded-pin"),
            userLoad("belt", step, "milestone-belt", true),
            userLoad("skill", step, "milestone-skill", true),
            itemUse("skill", step, "milestone-skill"),
            roundEnd(step),
          ];
      }
    },
    uncountedBatch(variant, step) {
      switch (variant) {
        case "empty":
          return [];
        case "automatic-reload":
          return [
            autoLoad("belt", step, "auto-pin-belt"),
            autoLoad("skill", step, "auto-pin-skill"),
          ];
        case "unload-only":
          return [
            itemUnload("belt", step, "cleanup-belt"),
            itemUnload("tool", step, "cleanup-tool"),
          ];
        case "use-and-round-end":
          return [itemUse("skill", step, "active-skill"), roundEnd(step)];
        case "mixed-noise":
          return [
            autoLoad("belt", step, "noise-pin"),
            itemUse("tool", step, "noise-tool"),
            itemUnload("skill", step, "noise-skill"),
            roundEnd(step),
          ];
        default:
          throw new Error(`Unknown uncounted variant: ${variant}`);
      }
    },
  };
}

function createProfilePair() {
  const alpha = createSyntheticProfile({
    label: "alpha-profile",
    sessionIds: ["sess-aurora-101", "sess-aurora-102", "sess-aurora-103"],
    projectLabels: ["proj-amber-core", "proj-amber-docs", "proj-amber-ops"],
    itemPrefixes: {
      belt: "aurora-belt",
      skill: "aurora-skill",
      tool: "aurora-tool",
    },
    baseEpochMs: Date.UTC(2026, 2, 14, 9, 15, 0),
    stepSeconds: 17,
    roundOffset: 0,
  });

  const omega = createSyntheticProfile({
    label: "omega-profile",
    sessionIds: ["sess-zephyr-808", "sess-zephyr-809", "sess-zephyr-810"],
    projectLabels: ["proj-cobalt-web", "proj-cobalt-cli", "proj-cobalt-qa"],
    itemPrefixes: {
      belt: "zephyr-belt",
      skill: "zephyr-skill",
      tool: "zephyr-tool",
    },
    baseEpochMs: Date.UTC(2027, 7, 22, 18, 42, 30),
    stepSeconds: 43,
    roundOffset: 100,
  });

  return [alpha, omega];
}

function assertPrivateStarReplacement(
  raw,
  expectedState,
  forbiddenTokens,
  ctx,
) {
  assert.equal(typeof raw, "string", `${ctx}: serialized state must be text`);
  const parsed = JSON.parse(raw);
  assert.equal(
    typeof parsed,
    "object",
    `${ctx}: parsed state must be an object`,
  );
  assert.notEqual(parsed, null, `${ctx}: parsed state must not be null`);
  assert.equal(
    Array.isArray(parsed),
    false,
    `${ctx}: parsed state must not be an array`,
  );
  assert.deepEqual(
    Object.keys(parsed).sort(),
    [...DOCUMENTED_STAR_STATE_KEYS],
    `${ctx}: persisted JSON must contain only documented StarState fields`,
  );
  assert.equal(parsed.version, 1, `${ctx}: version must stay 1`);
  assert.equal(
    typeof parsed.uses === "number" &&
      Number.isSafeInteger(parsed.uses) &&
      parsed.uses >= 0,
    true,
    `${ctx}: uses must be a non-negative safe integer`,
  );
  assert.equal(typeof parsed.toolBeltsStarred, "boolean");
  assert.equal(typeof parsed.thanked, "boolean");
  assert.equal(typeof parsed.dontAskAgain, "boolean");
  assert.deepEqual(parsed, expectedState, `${ctx}: parsed state mismatch`);
  assert.equal(
    writeStarState(readStarState(raw)),
    raw,
    `${ctx}: serialized replacement must match canonical StarState JSON`,
  );
  assert.equal(
    raw,
    writeStarState(expectedState),
    `${ctx}: serialized replacement must equal expected StarState JSON`,
  );
  for (const token of forbiddenTokens) {
    assert.equal(
      raw.includes(token),
      false,
      `${ctx}: persisted replacement leaked synthetic token "${token}"`,
    );
  }
}

function createPairedHarness(initialState = null) {
  const [profileA, profileB] = createProfilePair();
  const storeA = makeAuditedLockedFile(initialState);
  const storeB = makeAuditedLockedFile(initialState);
  let handleA = openStarCommandState(storeA.file);
  let handleB = openStarCommandState(storeB.file);
  const expectedReplacements = [];
  let expectedState =
    initialState === null ? { ...newStarState } : { ...initialState };

  function allTokens() {
    return new Set([...profileA.tokens, ...profileB.tokens]);
  }

  function assertAgreement(ctx, wrote) {
    assert.equal(
      storeA.text,
      storeB.text,
      `${ctx}: persisted text diverged between equivalent histories`,
    );
    assert.deepEqual(
      storeA.replacements,
      storeB.replacements,
      `${ctx}: recorded replacement log diverged between equivalent histories`,
    );
    if (wrote) {
      expectedReplacements.push(writeStarState(expectedState));
      const latestA = storeA.replacements.at(-1);
      const latestB = storeB.replacements.at(-1);
      assert.equal(latestA, latestB, `${ctx}: latest replacement diverged`);
      assertPrivateStarReplacement(latestA, expectedState, allTokens(), ctx);
    }
    assert.equal(
      storeA.replacements.length,
      expectedReplacements.length,
      `${ctx}: unexpected replacement count`,
    );
    assert.deepEqual(
      storeA.replacements,
      expectedReplacements,
      `${ctx}: replacement history mismatch`,
    );
  }

  return {
    profileA,
    profileB,
    storeA,
    storeB,
    get expectedState() {
      return { ...expectedState };
    },
    get expectedReplacements() {
      return [...expectedReplacements];
    },
    async runCounted(step, expectedMessage) {
      const batchA = profileA.countedBatch(step);
      const batchB = profileB.countedBatch(step);
      const [resA, resB] = await Promise.all([
        handleA.completeCommand(batchA),
        handleB.completeCommand(batchB),
      ]);
      assert.deepEqual(
        resA,
        resB,
        `counted step ${step}: returned result diverged`,
      );
      assert.equal(resA.counted, true, `counted step ${step}: expected count`);
      assert.equal(
        resA.message,
        expectedMessage,
        `counted step ${step}: schedule message mismatch`,
      );
      expectedState = { ...resA.state };
      assertAgreement(`counted step ${step}`, true);
      return resA;
    },
    async runUncounted(variant, step) {
      const batchA = profileA.uncountedBatch(variant, step);
      const batchB = profileB.uncountedBatch(variant, step);
      const [resA, resB] = await Promise.all([
        handleA.completeCommand(batchA),
        handleB.completeCommand(batchB),
      ]);
      assert.deepEqual(
        resA,
        resB,
        `uncounted ${variant} at step ${step}: returned result diverged`,
      );
      assert.equal(resA.counted, false);
      assert.equal(resA.message, null);
      assert.deepEqual(resA.state, expectedState);
      assertAgreement(`uncounted ${variant} at step ${step}`, false);
      return resA;
    },
    async recordStar(timing, { expectedMessage, expectWrite }) {
      const [resA, resB] = await Promise.all([
        handleA.recordStar(timing),
        handleB.recordStar(timing),
      ]);
      assert.deepEqual(
        resA,
        resB,
        `recordStar(${timing}): returned result diverged`,
      );
      assert.equal(
        resA.message,
        expectedMessage,
        `recordStar(${timing}): message mismatch`,
      );
      expectedState = { ...resA.state };
      assertAgreement(`recordStar(${timing})`, expectWrite);
      return resA;
    },
    async optOut({ expectWrite }) {
      const [stateA, stateB] = await Promise.all([
        handleA.setDontAskAgain(),
        handleB.setDontAskAgain(),
      ]);
      assert.deepEqual(stateA, stateB, "setDontAskAgain: state diverged");
      assert.equal(stateA.dontAskAgain, true);
      expectedState = { ...stateA };
      assertAgreement("setDontAskAgain", expectWrite);
      return stateA;
    },
    async reopen(ctx) {
      handleA = openStarCommandState(storeA.file);
      handleB = openStarCommandState(storeB.file);
      const [stateA, stateB] = await Promise.all([
        handleA.read(),
        handleB.read(),
      ]);
      assert.deepEqual(stateA, stateB, `reopen(${ctx}): read state diverged`);
      assert.deepEqual(
        stateA,
        expectedState,
        `reopen(${ctx}): read state did not match expected state`,
      );
      assertAgreement(`reopen(${ctx})`, false);
      return stateA;
    },
    auditAllReplacements(ctx) {
      assert.ok(profileA.tokens.size > 0);
      assert.ok(profileB.tokens.size > 0);
      for (const token of profileA.tokens) {
        assert.equal(
          profileB.tokens.has(token),
          false,
          `${ctx}: synthetic profiles must use disjoint token "${token}"`,
        );
      }
      const tokens = allTokens();
      assert.equal(storeA.text, storeB.text);
      assert.deepEqual(storeA.replacements, storeB.replacements);
      assert.deepEqual(storeA.replacements, expectedReplacements);
      for (let i = 0; i < storeA.replacements.length; i += 1) {
        const expected = readStarState(expectedReplacements[i]);
        assertPrivateStarReplacement(
          storeA.replacements[i],
          expected,
          tokens,
          `${ctx} replacement #${i + 1}`,
        );
      }
      assert.ok(storeA.counts.maxActiveLocks <= 1);
      assert.ok(storeB.counts.maxActiveLocks <= 1);
    },
  };
}

test("unstarred mixed history keeps every replacement private and identical through use 35", async () => {
  const harness = createPairedHarness(null);
  const uncountedVariants = [
    "empty",
    "automatic-reload",
    "unload-only",
    "use-and-round-end",
    "mixed-noise",
  ];

  // Uncounted commands and reopens on an empty store never write a file.
  for (let i = 0; i < uncountedVariants.length; i += 1) {
    await harness.runUncounted(uncountedVariants[i], i);
  }
  assert.equal(harness.storeA.text, null);
  assert.equal(harness.storeB.text, null);
  await harness.reopen("initial-empty");
  assert.equal(harness.storeA.text, null);

  const expectedByUse = new Map([
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
  const observedMessages = [];

  for (let use = 1; use <= 35; use += 1) {
    if (use === 5 || use === 10 || use % 4 === 0) {
      await harness.runUncounted(
        uncountedVariants[use % uncountedVariants.length],
        use,
      );
      await harness.reopen(`before-use-${use}`);
    }

    const expectedMessage = expectedByUse.get(use) ?? null;
    const result = await harness.runCounted(use, expectedMessage);
    assert.deepEqual(result.state, {
      version: 1,
      uses: use,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    });
    if (result.message !== null) {
      observedMessages.push([use, result.message]);
    }

    if (use === 5 || use === 10 || use === 15 || use === 30 || use === 35) {
      await harness.runUncounted("automatic-reload", use + 100);
      await harness.runUncounted("mixed-noise", use + 200);
      await harness.reopen(`after-use-${use}`);
    }
  }

  assert.deepEqual(observedMessages, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
  assert.equal(harness.storeA.replacements.length, 35);
  assert.deepEqual(harness.storeA.state, {
    version: 1,
    uses: 35,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });
  harness.auditAllReplacements("unstarred-through-35");
});

test("both supported thanks timings keep intermediate and final replacements private and identical", async (t) => {
  await t.test(
    "straight-away observed before use 5 thanks immediately and credits authors at uses 5 and 10+",
    async () => {
      const harness = createPairedHarness(null);

      for (let use = 1; use <= 4; use += 1) {
        await harness.runCounted(use, null);
        await harness.runUncounted("automatic-reload", use);
      }
      await harness.reopen("before-straight-away-star");

      const star = await harness.recordStar("straight-away", {
        expectedMessage: "thank",
        expectWrite: true,
      });
      assert.deepEqual(star.state, {
        version: 1,
        uses: 4,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });

      await harness.reopen("after-straight-away-star");
      await harness.recordStar("straight-away", {
        expectedMessage: null,
        expectWrite: false,
      });
      await harness.runUncounted("empty", 40);
      await harness.runUncounted("mixed-noise", 41);

      const fifth = await harness.runCounted(5, "credit-author");
      assert.deepEqual(fifth.state, {
        version: 1,
        uses: 5,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });
      await harness.reopen("after-fifth-straight-away");

      for (let use = 6; use <= 15; use += 1) {
        const expected = use % 5 === 0 ? "credit-author" : null;
        await harness.runCounted(use, expected);
        if (use === 9 || use === 10) {
          await harness.runUncounted("unload-only", use + 50);
          await harness.reopen(`straight-away-use-${use}`);
        }
      }

      // 15 counted uses + 1 initial star observation = 16 replacements.
      assert.equal(harness.storeA.replacements.length, 16);
      assert.deepEqual(harness.storeA.state, {
        version: 1,
        uses: 15,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });
      harness.auditAllReplacements("straight-away-before-use-5");
    },
  );

  await t.test(
    "next-fifth-use observed before use 5 thanks at use 5 and credits authors at uses 10+",
    async () => {
      const harness = createPairedHarness(null);

      for (let use = 1; use <= 4; use += 1) {
        await harness.runCounted(use, null);
        await harness.runUncounted("use-and-round-end", use);
      }
      await harness.reopen("before-deferred-star");

      const star = await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: true,
      });
      assert.deepEqual(star.state, {
        version: 1,
        uses: 4,
        toolBeltsStarred: true,
        thanked: false,
        dontAskAgain: false,
      });

      await harness.reopen("after-deferred-star");
      await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: false,
      });
      await harness.runUncounted("automatic-reload", 42);

      const fifth = await harness.runCounted(5, "thank");
      assert.deepEqual(fifth.state, {
        version: 1,
        uses: 5,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });
      await harness.reopen("after-fifth-deferred-thanks");
      await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: false,
      });

      for (let use = 6; use <= 15; use += 1) {
        const expected = use % 5 === 0 ? "credit-author" : null;
        await harness.runCounted(use, expected);
        if (use === 9 || use === 10) {
          await harness.runUncounted("mixed-noise", use + 60);
          await harness.reopen(`deferred-use-${use}`);
        }
      }

      // 15 counted uses + 1 initial star observation = 16 replacements.
      assert.equal(harness.storeA.replacements.length, 16);
      assert.deepEqual(harness.storeA.state, {
        version: 1,
        uses: 15,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });
      harness.auditAllReplacements("next-fifth-use-before-use-5");
    },
  );

  await t.test(
    "straight-away observed between use 5 and use 10 preserves use 5 ask and credits at use 10",
    async () => {
      const harness = createPairedHarness(null);

      for (let use = 1; use <= 5; use += 1) {
        await harness.runCounted(use, use === 5 ? "ask-tool-belts" : null);
      }
      await harness.runUncounted("automatic-reload", 5);
      await harness.reopen("after-use-5-before-straight-away");

      await harness.runCounted(6, null);
      const star = await harness.recordStar("straight-away", {
        expectedMessage: "thank",
        expectWrite: true,
      });
      assert.deepEqual(star.state, {
        version: 1,
        uses: 6,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });

      await harness.reopen("after-use-6-straight-away");
      await harness.recordStar("straight-away", {
        expectedMessage: null,
        expectWrite: false,
      });

      for (let use = 7; use <= 20; use += 1) {
        if (use === 10) await harness.runUncounted("empty", 10);
        const expected = use % 5 === 0 ? "credit-author" : null;
        await harness.runCounted(use, expected);
      }

      // 20 counted uses + 1 star write = 21 replacements.
      assert.equal(harness.storeA.replacements.length, 21);
      harness.auditAllReplacements("straight-away-between-5-and-10");
    },
  );

  await t.test(
    "next-fifth-use observed between use 5 and use 10 keeps thanked false until use 10",
    async () => {
      const harness = createPairedHarness(null);

      for (let use = 1; use <= 5; use += 1) {
        await harness.runCounted(use, use === 5 ? "ask-tool-belts" : null);
      }
      await harness.runUncounted("mixed-noise", 5);
      await harness.reopen("after-use-5-before-deferred");

      await harness.runCounted(6, null);
      const star = await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: true,
      });
      assert.deepEqual(star.state, {
        version: 1,
        uses: 6,
        toolBeltsStarred: true,
        thanked: false,
        dontAskAgain: false,
      });

      await harness.reopen("after-use-6-deferred");
      for (let use = 7; use <= 9; use += 1) {
        const intermediate = await harness.runCounted(use, null);
        assert.deepEqual(intermediate.state, {
          version: 1,
          uses: use,
          toolBeltsStarred: true,
          thanked: false,
          dontAskAgain: false,
        });
        await harness.runUncounted("automatic-reload", use + 70);
      }

      const tenth = await harness.runCounted(10, "thank");
      assert.deepEqual(tenth.state, {
        version: 1,
        uses: 10,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      });

      await harness.reopen("after-use-10-deferred-thanks");
      await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: false,
      });

      for (let use = 11; use <= 20; use += 1) {
        const expected = use % 5 === 0 ? "credit-author" : null;
        await harness.runCounted(use, expected);
      }

      // 20 counted uses + 1 star write = 21 replacements.
      assert.equal(harness.storeA.replacements.length, 21);
      harness.auditAllReplacements("next-fifth-use-between-5-and-10");
    },
  );
});

test("opt-out across reopening and both thanks timings silences reminders while keeping replacements private", async (t) => {
  await t.test(
    "opt-out before use 5 silences uses 5 and 10 and both thanks timings",
    async () => {
      const harness = createPairedHarness(null);

      for (let use = 1; use <= 4; use += 1) {
        await harness.runCounted(use, null);
      }
      await harness.runUncounted("automatic-reload", 4);

      const opted = await harness.optOut({ expectWrite: true });
      assert.deepEqual(opted, {
        version: 1,
        uses: 4,
        toolBeltsStarred: false,
        thanked: false,
        dontAskAgain: true,
      });

      await harness.reopen("after-opt-out");
      // Repeating opt-out must not emit an extra replacement.
      await harness.optOut({ expectWrite: false });
      await harness.runUncounted("mixed-noise", 40);

      const fifth = await harness.runCounted(5, null);
      assert.deepEqual(fifth.state, {
        version: 1,
        uses: 5,
        toolBeltsStarred: false,
        thanked: false,
        dontAskAgain: true,
      });

      // Recording a star under either timing after opt-out never thanks.
      const starImmediate = await harness.recordStar("straight-away", {
        expectedMessage: null,
        expectWrite: true,
      });
      assert.deepEqual(starImmediate.state, {
        version: 1,
        uses: 5,
        toolBeltsStarred: true,
        thanked: false,
        dontAskAgain: true,
      });

      await harness.reopen("after-opted-out-star");
      await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: false,
      });

      for (let use = 6; use <= 10; use += 1) {
        await harness.runUncounted("empty", use + 10);
        const res = await harness.runCounted(use, null);
        assert.deepEqual(res.state, {
          version: 1,
          uses: use,
          toolBeltsStarred: true,
          thanked: false,
          dontAskAgain: true,
        });
      }

      // 10 counted uses + 1 opt-out + 1 first star observation = 12 replacements.
      assert.equal(harness.storeA.replacements.length, 12);
      harness.auditAllReplacements("opt-out-before-use-5");
    },
  );

  await t.test(
    "opt-out after a pending next-fifth-use star suppresses deferred thanks at use 10",
    async () => {
      const harness = createPairedHarness(null);

      for (let use = 1; use <= 5; use += 1) {
        await harness.runCounted(use, use === 5 ? "ask-tool-belts" : null);
      }
      await harness.recordStar("next-fifth-use", {
        expectedMessage: null,
        expectWrite: true,
      });
      await harness.reopen("after-pending-star");

      const opted = await harness.optOut({ expectWrite: true });
      assert.deepEqual(opted, {
        version: 1,
        uses: 5,
        toolBeltsStarred: true,
        thanked: false,
        dontAskAgain: true,
      });
      await harness.reopen("after-pending-star-opt-out");

      for (let use = 6; use <= 10; use += 1) {
        await harness.runUncounted("unload-only", use);
        const res = await harness.runCounted(use, null);
        assert.deepEqual(res.state, {
          version: 1,
          uses: use,
          toolBeltsStarred: true,
          thanked: false,
          dontAskAgain: true,
        });
      }

      // 10 counted uses + 1 star observation + 1 opt-out = 12 replacements.
      assert.equal(harness.storeA.replacements.length, 12);
      harness.auditAllReplacements("opt-out-suppresses-deferred-thanks");
    },
  );
});

test("refused calls, replace failures, and concurrent handles preserve privacy and replacement parity", async (t) => {
  await t.test(
    "invalid arguments reject without locking, reading, or replacing",
    async () => {
      const [profileA, profileB] = createProfilePair();
      const storeA = makeAuditedLockedFile({ ...newStarState, uses: 4 });
      const storeB = makeAuditedLockedFile({ ...newStarState, uses: 4 });
      const handleA = openStarCommandState(storeA.file);
      const handleB = openStarCommandState(storeB.file);

      for (const handle of [handleA, handleB]) {
        await assert.rejects(() => handle.completeCommand(null), TypeError);
        await assert.rejects(
          () => handle.completeCommand("not-an-array"),
          TypeError,
        );
        await assert.rejects(() => handle.recordStar("later"), TypeError);
      }

      assert.deepEqual(storeA.counts, {
        reads: 0,
        replaces: 0,
        locks: 0,
        maxActiveLocks: 0,
      });
      assert.deepEqual(storeB.counts, storeA.counts);
      assert.equal(storeA.text, storeB.text);
      assert.deepEqual(storeA.replacements, []);
      assert.deepEqual(storeB.replacements, []);

      // Valid call afterward still persists cleanly and privately.
      const [resA, resB] = await Promise.all([
        handleA.completeCommand(profileA.countedBatch(5)),
        handleB.completeCommand(profileB.countedBatch(5)),
      ]);
      assert.deepEqual(resA, resB);
      assert.equal(resA.message, "ask-tool-belts");
      assert.equal(storeA.text, storeB.text);
      assert.deepEqual(storeA.replacements, storeB.replacements);
      assertPrivateStarReplacement(
        storeA.replacements[0],
        { ...newStarState, uses: 5 },
        new Set([...profileA.tokens, ...profileB.tokens]),
        "post-refusal fifth use",
      );
    },
  );

  await t.test(
    "a failed replace leaves no partial replacement and retries identically",
    async () => {
      const [profileA, profileB] = createProfilePair();
      const storeA = makeAuditedLockedFile({ ...newStarState, uses: 4 });
      const storeB = makeAuditedLockedFile({ ...newStarState, uses: 4 });
      const handleA = openStarCommandState(storeA.file);
      const handleB = openStarCommandState(storeB.file);

      storeA.failNextReplace(new Error("simulated write failure"));
      storeB.failNextReplace(new Error("simulated write failure"));

      await assert.rejects(
        () => handleA.completeCommand(profileA.countedBatch(5)),
        /simulated write failure/,
      );
      await assert.rejects(
        () => handleB.completeCommand(profileB.countedBatch(5)),
        /simulated write failure/,
      );
      assert.deepEqual(storeA.replacements, []);
      assert.deepEqual(storeB.replacements, []);
      assert.equal(storeA.text, storeB.text);

      const [retryA, retryB] = await Promise.all([
        handleA.completeCommand(profileA.countedBatch(5)),
        handleB.completeCommand(profileB.countedBatch(5)),
      ]);
      assert.deepEqual(retryA, retryB);
      assert.equal(retryA.message, "ask-tool-belts");
      assert.equal(storeA.replacements.length, 1);
      assert.deepEqual(storeA.replacements, storeB.replacements);
      const tokens = new Set([...profileA.tokens, ...profileB.tokens]);
      assertPrivateStarReplacement(
        storeA.replacements[0],
        { ...newStarState, uses: 5 },
        tokens,
        "retry fifth use",
      );

      // Failed recordStar and setDontAskAgain writes must also leave no partial replacement.
      storeA.failNextReplace(new Error("star write failure"));
      storeB.failNextReplace(new Error("star write failure"));
      await assert.rejects(
        () => handleA.recordStar("next-fifth-use"),
        /star write failure/,
      );
      await assert.rejects(
        () => handleB.recordStar("next-fifth-use"),
        /star write failure/,
      );
      assert.equal(storeA.replacements.length, 1);
      assert.deepEqual(storeA.replacements, storeB.replacements);

      const [starRetryA, starRetryB] = await Promise.all([
        handleA.recordStar("next-fifth-use"),
        handleB.recordStar("next-fifth-use"),
      ]);
      assert.deepEqual(starRetryA, starRetryB);
      assert.equal(starRetryA.message, null);
      assert.equal(storeA.replacements.length, 2);
      assert.deepEqual(storeA.replacements, storeB.replacements);
      assertPrivateStarReplacement(
        storeA.replacements[1],
        { ...newStarState, uses: 5, toolBeltsStarred: true },
        tokens,
        "retry deferred star",
      );

      storeA.failNextReplace(new Error("opt-out write failure"));
      storeB.failNextReplace(new Error("opt-out write failure"));
      await assert.rejects(
        () => handleA.setDontAskAgain(),
        /opt-out write failure/,
      );
      await assert.rejects(
        () => handleB.setDontAskAgain(),
        /opt-out write failure/,
      );
      assert.equal(storeA.replacements.length, 2);
      assert.deepEqual(storeA.replacements, storeB.replacements);

      const [optRetryA, optRetryB] = await Promise.all([
        handleA.setDontAskAgain(),
        handleB.setDontAskAgain(),
      ]);
      assert.deepEqual(optRetryA, optRetryB);
      assert.equal(storeA.replacements.length, 3);
      assert.deepEqual(storeA.replacements, storeB.replacements);
      assertPrivateStarReplacement(
        storeA.replacements[2],
        {
          ...newStarState,
          uses: 5,
          toolBeltsStarred: true,
          dontAskAgain: true,
        },
        tokens,
        "retry opt-out",
      );
    },
  );

  await t.test(
    "concurrent handles serialize across uses 5 and 10 with identical private replacements",
    async () => {
      for (const scenario of [
        { initialUses: 4, firstMessage: "ask-tool-belts", step: 5 },
        { initialUses: 9, firstMessage: "ask-author", step: 10 },
      ]) {
        const [profileA, profileB] = createProfilePair();
        const storeA = makeAuditedLockedFile({
          ...newStarState,
          uses: scenario.initialUses,
        });
        const storeB = makeAuditedLockedFile({
          ...newStarState,
          uses: scenario.initialUses,
        });

        async function runConcurrentPair(store, profile) {
          const firstHandle = openStarCommandState(store.file);
          const secondHandle = openStarCommandState(store.file);
          const readStarted = makeDeferred();
          const releaseRead = makeDeferred();
          store.onNextRead(async () => {
            readStarted.resolve();
            await releaseRead.promise;
          });

          const first = firstHandle.completeCommand(
            profile.countedBatch(scenario.step),
          );
          await readStarted.promise;
          const second = secondHandle.completeCommand(
            profile.countedBatch(scenario.step + 1),
          );
          releaseRead.resolve();
          return Promise.all([first, second]);
        }

        const [pairA, pairB] = await Promise.all([
          runConcurrentPair(storeA, profileA),
          runConcurrentPair(storeB, profileB),
        ]);

        assert.deepEqual(pairA, pairB);
        assert.equal(pairA[0].state.uses, scenario.initialUses + 1);
        assert.equal(pairA[0].message, scenario.firstMessage);
        assert.equal(pairA[1].state.uses, scenario.initialUses + 2);
        assert.equal(pairA[1].message, null);

        assert.equal(storeA.counts.maxActiveLocks, 1);
        assert.equal(storeB.counts.maxActiveLocks, 1);
        assert.equal(storeA.replacements.length, 2);
        assert.deepEqual(storeA.replacements, storeB.replacements);
        assert.equal(storeA.text, storeB.text);

        const tokens = new Set([...profileA.tokens, ...profileB.tokens]);
        assertPrivateStarReplacement(
          storeA.replacements[0],
          { ...newStarState, uses: scenario.initialUses + 1 },
          tokens,
          `concurrent use ${scenario.initialUses + 1}`,
        );
        assertPrivateStarReplacement(
          storeA.replacements[1],
          { ...newStarState, uses: scenario.initialUses + 2 },
          tokens,
          `concurrent use ${scenario.initialUses + 2}`,
        );
      }
    },
  );
});
