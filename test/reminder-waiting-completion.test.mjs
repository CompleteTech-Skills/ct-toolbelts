import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import {
  countRecordedCommand,
  openCommandReminderCount,
} from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

const UNSTARRED_MILESTONES = [
  [5, "ask-tool-belts"],
  [10, "ask-author"],
  [15, "ask-tool-belts"],
  [20, "ask-author"],
  [25, "ask-tool-belts"],
  [30, "ask-author"],
];

const STARRED_THANKED_MILESTONES = [
  [5, "credit-author"],
  [10, "credit-author"],
  [15, "credit-author"],
  [20, "credit-author"],
  [25, "credit-author"],
  [30, "credit-author"],
];

const STARRED_UNTHANKED_MILESTONES = [
  [5, "thank"],
  [10, "thank"],
  [15, "thank"],
  [20, "thank"],
  [25, "thank"],
  [30, "thank"],
];

function createMemoryEventFiles() {
  const files = new Map();
  const locks = new Map();

  return {
    async mkdir() {},
    async read(filePath) {
      return files.has(filePath) ? files.get(filePath) : null;
    },
    async append(filePath, text) {
      files.set(filePath, (files.get(filePath) ?? "") + text);
    },
    async truncate(filePath, byteLength) {
      const current = files.get(filePath) ?? "";
      const truncated = Buffer.from(current, "utf8")
        .subarray(0, byteLength)
        .toString("utf8");
      files.set(filePath, truncated);
    },
    async withLock(filePath, action) {
      const previous = locks.get(filePath) ?? Promise.resolve();
      let release;
      const current = new Promise((resolveLock) => {
        release = resolveLock;
      });
      locks.set(filePath, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(filePath) === current) locks.delete(filePath);
        release();
      }
    },
  };
}

function createMemoryStarFile(initialState) {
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
      tail = new Promise((resolveLock) => {
        release = resolveLock;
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
    get reads() {
      return reads;
    },
    get replaces() {
      return replaces;
    },
  };
}

function createClock(startIso = "2026-12-30T12:00:00.000Z") {
  const startMs = Date.parse(startIso);
  let tick = 0;
  return () => new Date(startMs + tick++ * 1000);
}

async function openAttemptHarness({ root, sessionId, eventFiles, now, store }) {
  const events = await openSessionEvents({
    root,
    sessionId,
    files: eventFiles,
    now,
  });
  return {
    events,
    recorder: createCommandEventRecorder(events),
    counter: openCommandReminderCount(store.file),
  };
}

async function runWaitingCompletionSequence({
  label,
  initialState,
  milestone,
  expectedMessage,
  expectThankedAfter,
}) {
  const startUses = milestone - 1;
  const root = resolve("memory-reminder-waiting-completion");
  const sessionId = `session-${label}-${milestone}`;
  const eventFiles = createMemoryEventFiles();
  const now = createClock();
  const store = createMemoryStarFile({ ...initialState, uses: startUses });
  const beltName = `mixed-belt-${milestone}`;
  const autoBeltName = `auto-reload-${milestone}`;
  const observedEvents = [];

  const attempt = async (roundIndex, outcome, { expectedEvents, expected }) => {
    const { events, recorder, counter } = await openAttemptHarness({
      root,
      sessionId,
      eventFiles,
      now,
      store,
    });
    const replacesBefore = store.replaces;
    const batch = await recorder.recordOutcome(outcome);

    assert.equal(
      batch.length,
      expectedEvents.length,
      `${label} milestone ${milestone} round ${roundIndex}: event count`,
    );
    for (let i = 0; i < expectedEvents.length; i += 1) {
      const actual = batch[i];
      const spec = expectedEvents[i];
      assert.equal(actual.type, spec.type);
      assert.deepEqual(actual.item, spec.item);
      if ("cause" in spec) assert.equal(actual.cause, spec.cause);
      assert.equal(actual.round, roundIndex);
    }

    const result = await counter.recordCommandBatch(batch);
    assert.equal(
      result.counted,
      expected.counted,
      `${label} milestone ${milestone} round ${roundIndex}: counted`,
    );
    assert.equal(
      result.state.uses,
      expected.uses,
      `${label} milestone ${milestone} round ${roundIndex}: uses`,
    );
    assert.equal(
      result.message,
      expected.message,
      `${label} milestone ${milestone} round ${roundIndex}: message`,
    );
    assert.equal(
      result.state.toolBeltsStarred,
      initialState.toolBeltsStarred,
      `${label} milestone ${milestone} round ${roundIndex}: toolBeltsStarred`,
    );
    assert.equal(
      result.state.thanked,
      expected.thanked,
      `${label} milestone ${milestone} round ${roundIndex}: thanked`,
    );
    assert.equal(
      result.state.dontAskAgain,
      false,
      `${label} milestone ${milestone} round ${roundIndex}: dontAskAgain`,
    );
    assert.equal(
      store.replaces,
      replacesBefore + (expected.counted ? 1 : 0),
      `${label} milestone ${milestone} round ${roundIndex}: replaces`,
    );
    assert.deepEqual(store.state, result.state);

    const reopened = await openCommandReminderCount(store.file).read();
    assert.deepEqual(reopened, result.state);

    observedEvents.push(...batch);
    const ended = await events.record({ type: "round-end" });
    assert.ok(ended);
    assert.equal(ended.round, roundIndex);

    const afterRoundEnd = await openCommandReminderCount(
      store.file,
    ).recordCommandBatch([ended]);
    assert.equal(afterRoundEnd.counted, false);
    assert.equal(afterRoundEnd.message, null);
    assert.equal(afterRoundEnd.state.uses, expected.uses);
    assert.equal(store.replaces, replacesBefore + (expected.counted ? 1 : 0));
  };

  // Round 1: initial user load waits.
  await attempt(
    1,
    {
      command: "load",
      status: "waiting",
      name: beltName,
      cause: "user",
      isBelt: true,
    },
    {
      expectedEvents: [],
      expected: {
        counted: false,
        uses: startUses,
        message: null,
        thanked: initialState.thanked,
      },
    },
  );

  // Round 2: retried user load is refused.
  await attempt(
    2,
    {
      command: "load",
      status: "refused",
      name: beltName,
      cause: "user",
      isBelt: true,
    },
    {
      expectedEvents: [],
      expected: {
        counted: false,
        uses: startUses,
        message: null,
        thanked: initialState.thanked,
      },
    },
  );

  // Round 3: user load waits again in a later round.
  await attempt(
    3,
    {
      command: "load",
      status: "waiting",
      name: beltName,
      cause: "user",
      isBelt: true,
    },
    {
      expectedEvents: [],
      expected: {
        counted: false,
        uses: startUses,
        message: null,
        thanked: initialState.thanked,
      },
    },
  );

  // Round 4: an automatic reload succeeds with a mixed belt.
  await attempt(
    4,
    {
      command: "load",
      status: "loaded",
      name: autoBeltName,
      cause: "automatic",
      isBelt: true,
      items: [
        { kind: "skill", name: "auto-skill" },
        { kind: "tool", server: "local-srv", name: "auto_tool" },
      ],
    },
    {
      expectedEvents: [
        {
          type: "load",
          item: { kind: "belt", id: `belt:${autoBeltName}` },
          cause: "automatic",
        },
        {
          type: "load",
          item: { kind: "skill", id: "skill:auto-skill" },
          cause: "automatic",
        },
        {
          type: "load",
          item: { kind: "tool", id: "tool:local-srv/auto_tool" },
          cause: "automatic",
        },
      ],
      expected: {
        counted: false,
        uses: startUses,
        message: null,
        thanked: initialState.thanked,
      },
    },
  );

  // Round 5: original user action finally completes as a mixed belt.
  await attempt(
    5,
    {
      command: "load",
      status: "loaded",
      name: beltName,
      cause: "user",
      isBelt: true,
      items: [
        { kind: "skill", name: `belt-skill-${milestone}` },
        { kind: "tool", server: "local-srv", name: `belt_tool_${milestone}` },
      ],
    },
    {
      expectedEvents: [
        {
          type: "load",
          item: { kind: "belt", id: `belt:${beltName}` },
          cause: "user",
        },
        {
          type: "load",
          item: { kind: "skill", id: `skill:belt-skill-${milestone}` },
          cause: "user",
        },
        {
          type: "load",
          item: { kind: "tool", id: `tool:local-srv/belt_tool_${milestone}` },
          cause: "user",
        },
      ],
      expected: {
        counted: true,
        uses: milestone,
        message: expectedMessage,
        thanked: expectThankedAfter,
      },
    },
  );

  // Round 6: the next user action counts once and does not repeat the message.
  await attempt(
    6,
    {
      command: "load",
      status: "loaded",
      name: `followup-skill-${milestone}`,
      cause: "user",
      isBelt: false,
      items: [{ kind: "skill", name: `followup-skill-${milestone}` }],
    },
    {
      expectedEvents: [
        {
          type: "load",
          item: { kind: "skill", id: `skill:followup-skill-${milestone}` },
          cause: "user",
        },
      ],
      expected: {
        counted: true,
        uses: milestone + 1,
        message: null,
        thanked: expectThankedAfter,
      },
    },
  );

  assert.equal(store.replaces, 2, `${label} milestone ${milestone}: 2 writes`);
  assert.equal(
    observedEvents.length,
    7,
    `${label} milestone ${milestone}: total logged command events`,
  );
}

test("unstarred waiting load completes once at each milestone through use 30", async (t) => {
  const initialState = {
    ...newStarState,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  };

  for (const [milestone, expectedMessage] of UNSTARRED_MILESTONES) {
    await t.test(`milestone ${milestone}`, async () => {
      await runWaitingCompletionSequence({
        label: "unstarred",
        initialState,
        milestone,
        expectedMessage,
        expectThankedAfter: false,
      });
    });
  }
});

test("starred waiting load credits author once at each milestone through use 30", async (t) => {
  const initialState = {
    ...newStarState,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  };

  for (const [milestone, expectedMessage] of STARRED_THANKED_MILESTONES) {
    await t.test(`milestone ${milestone}`, async () => {
      await runWaitingCompletionSequence({
        label: "starred-thanked",
        initialState,
        milestone,
        expectedMessage,
        expectThankedAfter: true,
      });
    });
  }
});

test("starred unthanked waiting load thanks once at each milestone through use 30", async (t) => {
  const initialState = {
    ...newStarState,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: false,
  };

  for (const [milestone, expectedMessage] of STARRED_UNTHANKED_MILESTONES) {
    await t.test(`milestone ${milestone}`, async () => {
      await runWaitingCompletionSequence({
        label: "starred-unthanked",
        initialState,
        milestone,
        expectedMessage,
        expectThankedAfter: true,
      });
    });
  }
});

test("countRecordedCommand keeps waiting completion local with no network or output", async () => {
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const originalError = console.error;
  const output = [];
  let fetchCalls = 0;

  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("Unexpected network call");
  };
  console.log = (...args) => output.push(["log", ...args]);
  console.info = (...args) => output.push(["info", ...args]);
  console.warn = (...args) => output.push(["warn", ...args]);
  console.error = (...args) => output.push(["error", ...args]);

  try {
    const root = resolve("memory-reminder-waiting-local-only");
    const sessionId = "session-local-only";
    const eventFiles = createMemoryEventFiles();
    const now = createClock();
    const store = createMemoryStarFile({
      ...newStarState,
      uses: 4,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    });

    const step = async (outcome) => {
      const { events, recorder, counter } = await openAttemptHarness({
        root,
        sessionId,
        eventFiles,
        now,
        store,
      });
      const result = await countRecordedCommand(counter, () =>
        recorder.recordOutcome(outcome),
      );
      await events.record({ type: "round-end" });
      return result;
    };

    const waiting = await step({
      command: "load",
      status: "waiting",
      name: "local-belt",
      cause: "user",
      isBelt: true,
    });
    assert.equal(waiting.counted, false);
    assert.equal(waiting.state.uses, 4);
    assert.equal(waiting.message, null);

    const refused = await step({
      command: "load",
      status: "refused",
      name: "local-belt",
      cause: "user",
      isBelt: true,
    });
    assert.equal(refused.counted, false);
    assert.equal(refused.state.uses, 4);
    assert.equal(refused.message, null);

    const autoReload = await step({
      command: "load",
      status: "loaded",
      name: "local-auto",
      cause: "automatic",
      isBelt: true,
      items: [
        { kind: "skill", name: "auto-skill" },
        { kind: "tool", server: "local-srv", name: "auto_tool" },
      ],
    });
    assert.equal(autoReload.counted, false);
    assert.equal(autoReload.state.uses, 4);
    assert.equal(autoReload.message, null);
    assert.equal(store.replaces, 0);

    const completed = await step({
      command: "load",
      status: "loaded",
      name: "local-belt",
      cause: "user",
      isBelt: true,
      items: [
        { kind: "skill", name: "local-skill" },
        { kind: "tool", server: "local-srv", name: "local_tool" },
      ],
    });
    assert.equal(completed.counted, true);
    assert.equal(completed.state.uses, 5);
    assert.equal(completed.message, "ask-tool-belts");
    assert.equal(store.replaces, 1);

    const nextAction = await step({
      command: "load",
      status: "loaded",
      name: "next-skill",
      cause: "user",
      isBelt: false,
      items: [{ kind: "skill", name: "next-skill" }],
    });
    assert.equal(nextAction.counted, true);
    assert.equal(nextAction.state.uses, 6);
    assert.equal(nextAction.message, null);
    assert.equal(store.replaces, 2);
    assert.equal(fetchCalls, 0, "Unexpected fetch calls");
    assert.deepEqual(output, []);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    console.info = originalInfo;
    console.warn = originalWarn;
    console.error = originalError;
  }
});
