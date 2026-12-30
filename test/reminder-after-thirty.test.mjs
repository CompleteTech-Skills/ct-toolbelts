import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function createMemoryStateFile(initialState = newStarState) {
  let text = writeStarState(initialState);
  let tail = Promise.resolve();
  let writes = 0;

  const file = {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
      writes += 1;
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
      return text;
    },
    get state() {
      return readStarState(text);
    },
    get writes() {
      return writes;
    },
  };
}

const ts = (step) =>
  new Date(Date.UTC(2026, 11, 30, 12, 0, step)).toISOString();

const userLoad = (kind, id, step, round = 1) => ({
  type: "load",
  item: { kind, id },
  cause: "user",
  time: ts(step),
  round,
});

const autoLoad = (kind, id, step, round = 1) => ({
  type: "load",
  item: { kind, id },
  cause: "automatic",
  time: ts(step),
  round,
});

const unload = (kind, id, step, round = 1) => ({
  type: "unload",
  item: { kind, id },
  time: ts(step),
  round,
});

const useItem = (kind, id, step, round = 1) => ({
  type: "use",
  item: { kind, id },
  time: ts(step),
  round,
});

const roundEnd = (step, round = 1) => ({
  type: "round-end",
  time: ts(step),
  round,
});

/**
 * Alternates individual loads, multi-item commands, automatic reloads, and
 * unrelated activity so each counted use advances by exactly one while
 * interspersing non-counted commands.
 */
async function advanceUses(store, fromUse, toUse, reopenAt = new Set()) {
  let command = openStarCommandState(store.file);
  const recorded = [];
  let step = fromUse * 10;

  for (let use = fromUse + 1; use <= toUse; use++) {
    // Intersperse non-counted activity before each counted command.
    const writesBeforeNoise = store.writes;
    const noiseKind = use % 3;
    const noiseBatch =
      noiseKind === 0
        ? [autoLoad("belt", `auto-${use}`, step++, use)]
        : noiseKind === 1
          ? [
              unload("skill", `old-${use}`, step++, use),
              useItem("tool", `existing-${use}`, step++, use),
              roundEnd(step++, use),
            ]
          : [];
    const noiseResult = await command.completeCommand(noiseBatch);
    assert.equal(noiseResult.counted, false);
    assert.equal(noiseResult.message, null);
    assert.equal(noiseResult.state.uses, use - 1);
    assert.equal(store.writes, writesBeforeNoise);

    // Alternate individual user load and multi-item user load command.
    const loadBatch =
      use % 2 === 0
        ? [userLoad("skill", `single-${use}`, step++, use)]
        : [
            autoLoad("belt", `reloaded-${use}`, step++, use),
            userLoad("belt", `bundle-${use}`, step++, use),
            userLoad("tool", `helper-${use}`, step++, use),
          ];
    const result = await command.completeCommand(loadBatch);
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    recorded.push([use, result.message]);

    if (reopenAt.has(use)) {
      command = openStarCommandState(store.file);
      assert.deepEqual(await command.read(), store.state);
    }
  }

  return { command, recorded };
}

test("unstarred schedule ends after use 30 across mixed commands and reopens", async () => {
  const store = createMemoryStateFile({ ...newStarState, uses: 23 });
  const { recorded } = await advanceUses(
    store,
    23,
    36,
    new Set([24, 25, 29, 30, 31, 35, 36]),
  );

  assert.deepEqual(
    recorded.filter(([, message]) => message !== null),
    [
      [25, "ask-tool-belts"],
      [30, "ask-author"],
    ],
  );
  assert.deepEqual(store.state, {
    version: 1,
    uses: 36,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });
  assert.deepEqual(Object.keys(JSON.parse(store.text)), [
    "version",
    "uses",
    "toolBeltsStarred",
    "thanked",
    "dontAskAgain",
  ]);
});

test("first star after use 30 with straight-away timing thanks once then credits every fifth use", async () => {
  const store = createMemoryStateFile({ ...newStarState, uses: 23 });
  await advanceUses(store, 23, 37, new Set([25, 30, 35, 37]));

  let command = openStarCommandState(store.file);
  const firstNotice = await command.recordStar("straight-away");
  assert.equal(firstNotice.message, "thank");
  assert.deepEqual(firstNotice.state, {
    version: 1,
    uses: 37,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });

  // Repeated observations after reopen must stay silent and avoid writes.
  command = openStarCommandState(store.file);
  const writesAfterFirstNotice = store.writes;
  const repeatStraight = await command.recordStar("straight-away");
  const repeatDelayed = await command.recordStar("next-fifth-use");
  assert.equal(repeatStraight.message, null);
  assert.equal(repeatDelayed.message, null);
  assert.equal(store.state.thanked, true);
  assert.equal(store.writes, writesAfterFirstNotice);

  const { recorded } = await advanceUses(store, 37, 50, new Set([40, 45, 50]));
  assert.deepEqual(
    recorded.filter(([, message]) => message !== null),
    [
      [40, "credit-author"],
      [45, "credit-author"],
      [50, "credit-author"],
    ],
  );
  const allMessages = [
    firstNotice.message,
    repeatStraight.message,
    repeatDelayed.message,
    ...recorded.map(([, message]) => message),
  ];
  assert.equal(allMessages.filter((m) => m === "thank").length, 1);
  assert.equal(store.state.uses, 50);
  assert.equal(store.state.toolBeltsStarred, true);
  assert.equal(store.state.thanked, true);
});

test("first star after use 30 with next-fifth-use timing delays thanks once then credits every fifth use", async () => {
  const store = createMemoryStateFile({ ...newStarState, uses: 23 });
  await advanceUses(store, 23, 37, new Set([25, 30, 35, 37]));

  let command = openStarCommandState(store.file);
  const firstNotice = await command.recordStar("next-fifth-use");
  assert.equal(firstNotice.message, null);
  assert.deepEqual(firstNotice.state, {
    version: 1,
    uses: 37,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: false,
  });

  // Repeated delayed observation before the fifth use must not thank or write.
  command = openStarCommandState(store.file);
  const writesAfterFirstNotice = store.writes;
  const repeatBeforeFifth = await command.recordStar("next-fifth-use");
  assert.equal(repeatBeforeFifth.message, null);
  assert.equal(repeatBeforeFifth.state.thanked, false);
  assert.equal(store.writes, writesAfterFirstNotice);

  // Automatic reload and unrelated activity must not trigger the delayed thanks.
  const noise = await command.completeCommand([
    autoLoad("belt", "reload-37", 999, 37),
    unload("skill", "done-37", 1000, 37),
    roundEnd(1001, 37),
  ]);
  assert.equal(noise.counted, false);
  assert.equal(noise.message, null);
  assert.equal(store.state.thanked, false);
  assert.equal(store.writes, writesAfterFirstNotice);

  const { recorded } = await advanceUses(
    store,
    37,
    50,
    new Set([39, 40, 45, 50]),
  );
  assert.deepEqual(
    recorded.filter(([, message]) => message !== null),
    [
      [40, "thank"],
      [45, "credit-author"],
      [50, "credit-author"],
    ],
  );

  // Repeated observations after the delayed thanks must stay silent.
  command = openStarCommandState(store.file);
  const writesAfterFifty = store.writes;
  assert.equal((await command.recordStar("straight-away")).message, null);
  assert.equal((await command.recordStar("next-fifth-use")).message, null);
  assert.equal(store.writes, writesAfterFifty);
  assert.equal(recorded.filter(([, m]) => m === "thank").length, 1);
  assert.equal(store.state.thanked, true);
  assert.equal(store.state.uses, 50);
});

test("opting out before a delayed thanks suppresses thank-you and later credits across reopens", async () => {
  const store = createMemoryStateFile({ ...newStarState, uses: 23 });
  await advanceUses(store, 23, 37, new Set([25, 30, 35, 37]));

  let command = openStarCommandState(store.file);
  const notice = await command.recordStar("next-fifth-use");
  assert.equal(notice.message, null);
  assert.equal(notice.state.toolBeltsStarred, true);
  assert.equal(notice.state.thanked, false);

  await advanceUses(store, 37, 38, new Set([38]));

  command = openStarCommandState(store.file);
  const optedOut = await command.setDontAskAgain();
  assert.deepEqual(optedOut, {
    version: 1,
    uses: 38,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: true,
  });

  // Reopen and verify repeated star observations do not thank or write.
  command = openStarCommandState(store.file);
  const writesAfterOptOut = store.writes;
  assert.equal((await command.recordStar("straight-away")).message, null);
  assert.equal((await command.recordStar("next-fifth-use")).message, null);
  assert.equal(store.writes, writesAfterOptOut);

  const { recorded } = await advanceUses(store, 38, 50, new Set([40, 45, 50]));
  assert.deepEqual(
    recorded.filter(([, message]) => message !== null),
    [],
  );
  assert.deepEqual(store.state, {
    version: 1,
    uses: 50,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: true,
  });
});
