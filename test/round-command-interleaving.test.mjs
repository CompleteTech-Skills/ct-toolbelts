import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeAdapter() {
  const listeners = new Set();
  let unsubscribes = 0;
  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.add(onEnd);
          return () => {
            unsubscribes += 1;
            listeners.delete(onEnd);
          };
        },
      },
    },
    emit(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount() {
      return listeners.size;
    },
    unsubscribeCount() {
      return unsubscribes;
    },
  };
}

function createIsolatedFiles({ beforeAppend, afterAppend } = {}) {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      if (beforeAppend) await beforeAppend(path, text);
      await appendFile(path, text, "utf8");
      if (afterAppend) await afterAppend(path, text);
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "round-cmd-interleave-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function readJsonLines(path) {
  const text = await readFile(path, "utf8");
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function assertMinimalEventShape(event) {
  if (event.type === "round-end") {
    assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    return;
  }
  if (event.type === "load") {
    assert.deepEqual(Object.keys(event).sort(), [
      "cause",
      "item",
      "round",
      "time",
      "type",
    ]);
  } else {
    assert.ok(event.type === "use" || event.type === "unload");
    assert.deepEqual(Object.keys(event).sort(), [
      "item",
      "round",
      "time",
      "type",
    ]);
  }
  assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
}

test("places one completed round between individual load and first use, suppresses second use after reopen, and records unload", async (t) => {
  const root = await createTempRoot(t);
  const sessionId = "session-round-interleave";
  const logPath = sessionFilePath(root, sessionId);
  const now = createClock();
  const fake = createFakeAdapter();

  const roundAppendStarted = createDeferred();
  const releaseRoundAppend = createDeferred();
  const roundAppendDone = createDeferred();

  const files = createIsolatedFiles({
    async beforeAppend(path, text) {
      if (path !== logPath) return;
      const entry = JSON.parse(text.trim());
      if (entry.type === "round-end" && entry.round === 1) {
        roundAppendStarted.resolve();
        await releaseRoundAppend.promise;
      }
    },
    async afterAppend(path, text) {
      if (path !== logPath) return;
      const entry = JSON.parse(text.trim());
      if (entry.type === "round-end" && entry.round === 1) {
        roundAppendDone.resolve();
      }
    },
  });

  const sentinels = [
    "SECRET_USER_PROMPT_ALPHA",
    "SECRET_ASSISTANT_RESPONSE_ALPHA",
    "SECRET_TOOL_OUTPUT_ALPHA",
    "SECRET_TOOL_ARGS_ALPHA",
    "SECRET_SKILL_INSTRUCTIONS_ALPHA",
    sessionId,
  ];

  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);
  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId,
    events,
  });
  assert.equal(sub.subscribed, true);

  const loadedSkill = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "notes",
    cause: "user",
    items: [{ kind: "skill", name: "notes" }],
    conversation: "SECRET_USER_PROMPT_ALPHA",
    instructions: "SECRET_SKILL_INSTRUCTIONS_ALPHA",
  });
  const loadedTool = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "browser/snapshot",
    cause: "automatic",
    items: [{ kind: "tool", server: "browser", name: "snapshot" }],
    args: "SECRET_TOOL_ARGS_ALPHA",
    output: "SECRET_TOOL_OUTPUT_ALPHA",
  });

  assert.equal(loadedSkill.length, 1);
  assert.equal(loadedSkill[0].round, 1);
  assert.equal(loadedSkill[0].cause, "user");
  assert.equal(loadedTool.length, 1);
  assert.equal(loadedTool[0].round, 1);
  assert.equal(loadedTool[0].cause, "automatic");

  // Emit round-end with extra conversation/output fields and wait until it is in flight.
  fake.emit({
    sessionId,
    prompt: "SECRET_USER_PROMPT_ALPHA",
    response: "SECRET_ASSISTANT_RESPONSE_ALPHA",
    toolCalls: [{ name: "snapshot", output: "SECRET_TOOL_OUTPUT_ALPHA" }],
  });
  await roundAppendStarted.promise;

  // Release round-end write and wait for completion barrier before issuing first use.
  releaseRoundAppend.resolve();
  await roundAppendDone.promise;

  const firstSkillUse = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "notes",
    instructions: "SECRET_SKILL_INSTRUCTIONS_ALPHA",
    output: "SECRET_TOOL_OUTPUT_ALPHA",
  });
  const firstToolUse = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "browser",
    name: "snapshot",
    args: "SECRET_TOOL_ARGS_ALPHA",
    output: "SECRET_TOOL_OUTPUT_ALPHA",
  });

  assert.equal(firstSkillUse.length, 1);
  assert.equal(firstSkillUse[0].round, 2);
  assert.equal(firstToolUse.length, 1);
  assert.equal(firstToolUse[0].round, 2);

  await sub.dispose();
  assert.equal(fake.listenerCount(), 0);

  const rawBeforeReopen = await readFile(logPath, "utf8");

  // Reopen the same session log before a second use and unload.
  const reopenedEvents = await openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });
  const reopenedRecorder = createCommandEventRecorder(reopenedEvents);

  const secondSkillUse = await reopenedRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "notes",
    conversation: "SECRET_USER_PROMPT_ALPHA",
  });
  const secondToolUse = await reopenedRecorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "browser",
    name: "snapshot",
    output: "SECRET_TOOL_OUTPUT_ALPHA",
  });

  assert.deepEqual(secondSkillUse, []);
  assert.deepEqual(secondToolUse, []);
  assert.equal(await readFile(logPath, "utf8"), rawBeforeReopen);

  const unloaded = await reopenedRecorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: [
      { kind: "skill", name: "notes" },
      { kind: "tool", server: "browser", name: "snapshot" },
    ],
    response: "SECRET_ASSISTANT_RESPONSE_ALPHA",
  });
  assert.equal(unloaded.length, 2);
  assert.equal(unloaded[0].round, 2);
  assert.equal(unloaded[1].round, 2);

  const rawFinal = await readFile(logPath, "utf8");
  for (const sentinel of sentinels) {
    assert.equal(rawFinal.includes(sentinel), false);
  }

  const stored = await readJsonLines(logPath);
  assert.equal(stored.length, 7);
  for (const event of stored) {
    assertMinimalEventShape(event);
  }

  assert.deepEqual(
    stored.map((event) =>
      event.type === "round-end"
        ? [event.type, event.round]
        : event.type === "load"
          ? [
              event.type,
              event.item.kind,
              event.item.id,
              event.cause,
              event.round,
            ]
          : [event.type, event.item.kind, event.item.id, event.round],
    ),
    [
      ["load", "skill", "skill:notes", "user", 1],
      ["load", "tool", "tool:browser/snapshot", "automatic", 1],
      ["round-end", 1],
      ["use", "skill", "skill:notes", 2],
      ["use", "tool", "tool:browser/snapshot", 2],
      ["unload", "skill", "skill:notes", 2],
      ["unload", "tool", "tool:browser/snapshot", 2],
    ],
  );
});

test("keeps interleaved histories independent across two sessions with identical item names", async (t) => {
  const root = await createTempRoot(t);
  const sessionAlpha = "session-alpha";
  const sessionBeta = "session-beta";
  const pathAlpha = sessionFilePath(root, sessionAlpha);
  const pathBeta = sessionFilePath(root, sessionBeta);
  const now = createClock();
  const fake = createFakeAdapter();

  const waitForRound = new Map();
  const keyFor = (path, round) => `${path}#${round}`;
  const expectRoundWrite = (path, round) => {
    const deferred = createDeferred();
    waitForRound.set(keyFor(path, round), deferred);
    return deferred.promise;
  };

  const files = createIsolatedFiles({
    async afterAppend(path, text) {
      const entry = JSON.parse(text.trim());
      if (entry.type === "round-end") {
        const deferred = waitForRound.get(keyFor(path, entry.round));
        if (deferred) {
          waitForRound.delete(keyFor(path, entry.round));
          deferred.resolve();
        }
      }
    },
  });

  const eventsAlpha = await openSessionEvents({
    root,
    sessionId: sessionAlpha,
    files,
    now,
  });
  const eventsBeta = await openSessionEvents({
    root,
    sessionId: sessionBeta,
    files,
    now,
  });

  const recorderAlpha = createCommandEventRecorder(eventsAlpha);
  const recorderBeta = createCommandEventRecorder(eventsBeta);
  const subAlpha = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: sessionAlpha,
    events: eventsAlpha,
  });
  const subBeta = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: sessionBeta,
    events: eventsBeta,
  });

  const sharedItems = [
    { kind: "skill", name: "shared-skill" },
    { kind: "tool", server: "shared-server", name: "shared-tool" },
  ];

  // Alpha loads in round 1 with user cause, then completes round 1.
  const alphaLoad = await recorderAlpha.recordOutcome({
    command: "load",
    status: "loaded",
    name: "shared-load",
    cause: "user",
    items: sharedItems,
    prompt: "ALPHA_PRIVATE_TEXT",
  });
  assert.deepEqual(
    alphaLoad.map((e) => [e.cause, e.round]),
    [
      ["user", 1],
      ["user", 1],
    ],
  );

  const alphaRound1Done = expectRoundWrite(pathAlpha, 1);
  fake.emit({ sessionId: sessionAlpha, response: "ALPHA_ROUND_1_OUTPUT" });
  await alphaRound1Done;

  // Unrelated and malformed round events must not affect either session.
  fake.emit({ sessionId: "session-unrelated" });
  fake.emit(null);
  fake.emit({});

  // Beta loads identical items in its own round 1 with automatic cause.
  const betaLoad = await recorderBeta.recordOutcome({
    command: "load",
    status: "loaded",
    name: "shared-load",
    cause: "automatic",
    items: sharedItems,
    prompt: "BETA_PRIVATE_TEXT",
  });
  assert.deepEqual(
    betaLoad.map((e) => [e.cause, e.round]),
    [
      ["automatic", 1],
      ["automatic", 1],
    ],
  );

  // Alpha records first use in round 2.
  const alphaUseSkill = await recorderAlpha.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "shared-skill",
  });
  const alphaUseTool = await recorderAlpha.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "shared-server",
    name: "shared-tool",
  });
  assert.equal(alphaUseSkill[0].round, 2);
  assert.equal(alphaUseTool[0].round, 2);

  // Beta completes round 1 and records its own first use in round 2 (not suppressed by Alpha).
  const betaRound1Done = expectRoundWrite(pathBeta, 1);
  fake.emit({ sessionId: sessionBeta, response: "BETA_ROUND_1_OUTPUT" });
  await betaRound1Done;

  const betaUseSkill = await recorderBeta.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "shared-skill",
  });
  const betaUseTool = await recorderBeta.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "shared-server",
    name: "shared-tool",
  });
  assert.equal(betaUseSkill.length, 1);
  assert.equal(betaUseSkill[0].round, 2);
  assert.equal(betaUseTool.length, 1);
  assert.equal(betaUseTool[0].round, 2);

  // Alpha reopens before a second use and unloads in round 2.
  await subAlpha.dispose();
  const reopenedAlpha = await openSessionEvents({
    root,
    sessionId: sessionAlpha,
    files,
    now,
  });
  const reopenedAlphaRecorder = createCommandEventRecorder(reopenedAlpha);
  assert.deepEqual(
    await reopenedAlphaRecorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: "shared-skill",
    }),
    [],
  );
  assert.deepEqual(
    await reopenedAlphaRecorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: "shared-server",
      name: "shared-tool",
    }),
    [],
  );
  const alphaUnload = await reopenedAlphaRecorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: sharedItems,
  });
  assert.deepEqual(
    alphaUnload.map((e) => e.round),
    [2, 2],
  );

  // Beta advances to round 3, reopens, sees second use suppressed, and unloads in round 3.
  const betaRound2Done = expectRoundWrite(pathBeta, 2);
  fake.emit({ sessionId: sessionBeta, response: "BETA_ROUND_2_OUTPUT" });
  await betaRound2Done;
  await subBeta.dispose();

  const reopenedBeta = await openSessionEvents({
    root,
    sessionId: sessionBeta,
    files,
    now,
  });
  const reopenedBetaRecorder = createCommandEventRecorder(reopenedBeta);
  assert.deepEqual(
    await reopenedBetaRecorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: "shared-skill",
    }),
    [],
  );
  assert.deepEqual(
    await reopenedBetaRecorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: "shared-server",
      name: "shared-tool",
    }),
    [],
  );
  const betaUnload = await reopenedBetaRecorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: sharedItems,
  });
  assert.deepEqual(
    betaUnload.map((e) => e.round),
    [3, 3],
  );

  const rawAlpha = await readFile(pathAlpha, "utf8");
  const rawBeta = await readFile(pathBeta, "utf8");
  assert.equal(rawAlpha.includes("ALPHA_PRIVATE_TEXT"), false);
  assert.equal(rawAlpha.includes("ALPHA_ROUND_1_OUTPUT"), false);
  assert.equal(rawAlpha.includes(sessionAlpha), false);
  assert.equal(rawAlpha.includes(sessionBeta), false);
  assert.equal(rawBeta.includes("BETA_PRIVATE_TEXT"), false);
  assert.equal(rawBeta.includes("BETA_ROUND_1_OUTPUT"), false);
  assert.equal(rawBeta.includes("BETA_ROUND_2_OUTPUT"), false);
  assert.equal(rawBeta.includes(sessionAlpha), false);
  assert.equal(rawBeta.includes(sessionBeta), false);

  const storedAlpha = await readJsonLines(pathAlpha);
  const storedBeta = await readJsonLines(pathBeta);
  for (const event of [...storedAlpha, ...storedBeta]) {
    assertMinimalEventShape(event);
  }

  assert.deepEqual(
    storedAlpha.map((event) =>
      event.type === "round-end"
        ? [event.type, event.round]
        : event.type === "load"
          ? [event.type, event.item.id, event.cause, event.round]
          : [event.type, event.item.id, event.round],
    ),
    [
      ["load", "skill:shared-skill", "user", 1],
      ["load", "tool:shared-server/shared-tool", "user", 1],
      ["round-end", 1],
      ["use", "skill:shared-skill", 2],
      ["use", "tool:shared-server/shared-tool", 2],
      ["unload", "skill:shared-skill", 2],
      ["unload", "tool:shared-server/shared-tool", 2],
    ],
  );
  assert.deepEqual(
    storedBeta.map((event) =>
      event.type === "round-end"
        ? [event.type, event.round]
        : event.type === "load"
          ? [event.type, event.item.id, event.cause, event.round]
          : [event.type, event.item.id, event.round],
    ),
    [
      ["load", "skill:shared-skill", "automatic", 1],
      ["load", "tool:shared-server/shared-tool", "automatic", 1],
      ["round-end", 1],
      ["use", "skill:shared-skill", 2],
      ["use", "tool:shared-server/shared-tool", 2],
      ["round-end", 2],
      ["unload", "skill:shared-skill", 3],
      ["unload", "tool:shared-server/shared-tool", 3],
    ],
  );
});

test("ignores non-success outcomes across a round boundary without suppressing later first use", async (t) => {
  const root = await createTempRoot(t);
  const sessionId = "session-non-success";
  const logPath = sessionFilePath(root, sessionId);
  const now = createClock();
  const fake = createFakeAdapter();

  const roundDone = createDeferred();
  const files = createIsolatedFiles({
    async afterAppend(path, text) {
      if (path !== logPath) return;
      const entry = JSON.parse(text.trim());
      if (entry.type === "round-end" && entry.round === 1) {
        roundDone.resolve();
      }
    },
  });

  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);
  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId,
    events,
  });

  assert.deepEqual(
    await recorder.recordOutcome({
      command: "load",
      status: "refused",
      name: "blocked-skill",
      cause: "user",
      output: "REFUSED_DETAIL_SENTINEL",
    }),
    [],
  );

  // Default cause when omitted is "user".
  const loaded = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "reader",
    items: [{ kind: "skill", name: "reader" }],
  });
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].cause, "user");
  assert.equal(loaded[0].round, 1);

  assert.deepEqual(
    await recorder.recordOutcome({
      command: "read_skill",
      status: "error",
      output: "ERROR_OUTPUT_SENTINEL",
    }),
    [],
  );

  fake.emit({ sessionId, response: "ROUND_END_TEXT_SENTINEL" });
  await roundDone.promise;

  // Prior error outcome must not suppress the real first use in round 2.
  const firstUse = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "reader",
  });
  assert.equal(firstUse.length, 1);
  assert.equal(firstUse[0].round, 2);

  await sub.dispose();

  const raw = await readFile(logPath, "utf8");
  assert.equal(raw.includes("REFUSED_DETAIL_SENTINEL"), false);
  assert.equal(raw.includes("ERROR_OUTPUT_SENTINEL"), false);
  assert.equal(raw.includes("ROUND_END_TEXT_SENTINEL"), false);
  assert.equal(raw.includes(sessionId), false);

  const stored = await readJsonLines(logPath);
  for (const event of stored) {
    assertMinimalEventShape(event);
  }
  assert.deepEqual(
    stored.map((event) => [event.type, event.round]),
    [
      ["load", 1],
      ["round-end", 1],
      ["use", 2],
    ],
  );
});
