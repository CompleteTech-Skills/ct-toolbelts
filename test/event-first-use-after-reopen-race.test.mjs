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

const sharedId = "synthetic-shared-item";
const skill = { kind: "skill", id: sharedId };
const tool = { kind: "tool", id: sharedId };
const belt = { kind: "belt", id: sharedId };
const sessionId = "synthetic-first-use-after-reopen-race";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sessionFilePath(root, id) {
  return join(root, `${createHash("sha256").update(id).digest("hex")}.jsonl`);
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function createScheduledEventFiles() {
  const locks = new Map();
  let appendCount = 0;
  let hook = null;

  function withHook(nextHook) {
    hook = nextHook;
  }

  function clearHook() {
    hook = null;
  }

  function resetAppendCount() {
    appendCount = 0;
  }

  function getAppendCount() {
    return appendCount;
  }

  const files = {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      if (hook?.onRead) await hook.onRead(file);
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      if (hook?.onAppend) await hook.onAppend(file, text);
      appendCount++;
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      const waited = locks.has(file);
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      if (waited && hook?.onLockContend) hook.onLockContend(file);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };

  return {
    files,
    withHook,
    clearHook,
    resetAppendCount,
    getAppendCount,
  };
}

async function readPersistedEvents(root, id) {
  const raw = await readFile(sessionFilePath(root, id), "utf8");
  assert.equal(raw.endsWith("\n") || raw.endsWith("\r\n"), true);
  return {
    raw,
    events: raw
      .split(/\r?\n/u)
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line)),
  };
}

function assertAllowedEventSchema(events) {
  const validKinds = new Set(["skill", "tool", "belt"]);
  const validCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(validCauses.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(event.item.kind), true);
      assert.equal(event.item.id, sharedId);
    }

    assert.equal(typeof event.time, "string");
    assert.equal(Number.isFinite(Date.parse(event.time)), true);
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

function summarize(events) {
  return events.map((event) => [
    event.type,
    event.item?.kind ?? null,
    event.item?.id ?? null,
    event.cause ?? null,
    event.round,
  ]);
}

async function raceTwoUseCalls({
  store,
  firstWriter,
  secondWriter,
  item,
  expectAppend,
}) {
  const firstEntered = createDeferred();
  const secondContended = createDeferred();
  const releaseFirst = createDeferred();

  let readPaused = false;
  store.resetAppendCount();
  store.withHook({
    async onAppend() {
      firstEntered.resolve();
      await releaseFirst.promise;
    },
    async onRead() {
      if (!expectAppend && !readPaused) {
        readPaused = true;
        firstEntered.resolve();
        await releaseFirst.promise;
      }
    },
    onLockContend() {
      secondContended.resolve();
    },
  });

  const settled = [];
  const firstPromise = firstWriter.record({ type: "use", item }).then(
    (value) => {
      settled.push("first");
      return value;
    },
    (error) => {
      settled.push("first");
      throw error;
    },
  );
  const secondPromise = secondWriter.record({ type: "use", item }).then(
    (value) => {
      settled.push("second");
      return value;
    },
    (error) => {
      settled.push("second");
      throw error;
    },
  );

  await firstEntered.promise;
  await secondContended.promise;
  assert.deepEqual(settled, []);

  releaseFirst.resolve();
  const results = await Promise.all([firstPromise, secondPromise]);
  store.clearHook();
  assert.equal(store.getAppendCount(), expectAppend ? 1 : 0);
  return results;
}

test("two reopened writers racing on first use persist one use, preserve load cause, separate kinds, and replay cleanly after automatic reload", async () => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "event-first-use-reopen-race-")),
  );
  const root = join(temp, "events");
  const store = createScheduledEventFiles();
  const now = createClock();

  async function reopen() {
    return openSessionEvents({
      root,
      sessionId,
      files: store.files,
      now,
    });
  }

  try {
    // Round 1: seed user load for skill and automatic load for tool sharing the same ID.
    const setup = await reopen();
    assert.deepEqual(
      await setup.record({ type: "load", item: skill, cause: "user" }),
      {
        type: "load",
        item: skill,
        cause: "user",
        time: setup.list()[0].time,
        round: 1,
      },
    );
    await setup.record({ type: "load", item: tool, cause: "automatic" });

    // Reopen two writers that both observe skill as loaded and unused.
    const writerA = await reopen();
    const writerB = await reopen();
    assert.equal(writerA.list().length, 2);
    assert.equal(writerB.list().length, 2);

    const skillRace = await raceTwoUseCalls({
      store,
      firstWriter: writerA,
      secondWriter: writerB,
      item: skill,
      expectAppend: true,
    });

    const skillWritten = skillRace.filter((result) => result !== null);
    assert.equal(skillWritten.length, 1);
    assert.equal(skillRace[1], null);
    assert.deepEqual(Object.keys(skillWritten[0]).sort(), [
      "item",
      "round",
      "time",
      "type",
    ]);
    assert.equal(skillWritten[0].type, "use");
    assert.deepEqual(skillWritten[0].item, skill);
    assert.equal(skillWritten[0].round, 1);
    assert.deepEqual(writerA.list(), writerB.list());

    // A different kind sharing the same ID records its own single first use.
    const toolRace = await raceTwoUseCalls({
      store,
      firstWriter: writerB,
      secondWriter: writerA,
      item: tool,
      expectAppend: true,
    });

    const toolWritten = toolRace.filter((result) => result !== null);
    assert.equal(toolWritten.length, 1);
    assert.equal(toolRace[1], null);
    assert.equal(toolWritten[0].type, "use");
    assert.deepEqual(toolWritten[0].item, tool);
    assert.equal(toolWritten[0].round, 1);
    assert.deepEqual(writerA.list(), writerB.list());

    const afterRound1 = await readPersistedEvents(root, sessionId);
    assertAllowedEventSchema(afterRound1.events);
    assert.deepEqual(summarize(afterRound1.events), [
      ["load", "skill", sharedId, "user", 1],
      ["load", "tool", sharedId, "automatic", 1],
      ["use", "skill", sharedId, null, 1],
      ["use", "tool", sharedId, null, 1],
    ]);

    // End round 1, unload skill and tool, then reload both automatically in round 2.
    // Also load a belt sharing the same ID automatically in round 2.
    const maintainer = await reopen();
    assert.equal((await maintainer.record({ type: "round-end" })).round, 1);
    await maintainer.record({ type: "unload", item: skill });
    await maintainer.record({ type: "load", item: skill, cause: "automatic" });
    await maintainer.record({ type: "unload", item: tool });
    await maintainer.record({ type: "load", item: tool, cause: "automatic" });
    await maintainer.record({ type: "load", item: belt, cause: "automatic" });

    // Reopen two fresh writers after automatic reload and repeat the race.
    const writerC = await reopen();
    const writerD = await reopen();
    const beforeRepeatRace = await readPersistedEvents(root, sessionId);

    const repeatSkillRace = await raceTwoUseCalls({
      store,
      firstWriter: writerC,
      secondWriter: writerD,
      item: skill,
      expectAppend: false,
    });
    assert.deepEqual(repeatSkillRace, [null, null]);

    const afterRepeatSkillRace = await readPersistedEvents(root, sessionId);
    assert.equal(afterRepeatSkillRace.raw, beforeRepeatRace.raw);
    assert.deepEqual(writerC.list(), writerD.list());

    // The newly loaded belt kind with the same ID still gets a single first use.
    const beltRace = await raceTwoUseCalls({
      store,
      firstWriter: writerD,
      secondWriter: writerC,
      item: belt,
      expectAppend: true,
    });

    const beltWritten = beltRace.filter((result) => result !== null);
    assert.equal(beltWritten.length, 1);
    assert.equal(beltRace[1], null);
    assert.equal(beltWritten[0].type, "use");
    assert.deepEqual(beltWritten[0].item, belt);
    assert.equal(beltWritten[0].round, 2);
    assert.deepEqual(writerC.list(), writerD.list());

    // End round 2 and reopen for a final replay.
    const round2End = await writerC.record({ type: "round-end" });
    assert.equal(round2End.round, 2);

    const finalReplay = await reopen();
    const persisted = await readPersistedEvents(root, sessionId);
    assertAllowedEventSchema(persisted.events);
    assertAllowedEventSchema(finalReplay.list());
    assert.deepEqual(finalReplay.list(), persisted.events);

    const expectedSummary = [
      ["load", "skill", sharedId, "user", 1],
      ["load", "tool", sharedId, "automatic", 1],
      ["use", "skill", sharedId, null, 1],
      ["use", "tool", sharedId, null, 1],
      ["round-end", null, null, null, 1],
      ["unload", "skill", sharedId, null, 2],
      ["load", "skill", sharedId, "automatic", 2],
      ["unload", "tool", sharedId, null, 2],
      ["load", "tool", sharedId, "automatic", 2],
      ["load", "belt", sharedId, "automatic", 2],
      ["use", "belt", sharedId, null, 2],
      ["round-end", null, null, null, 2],
    ];
    assert.deepEqual(summarize(persisted.events), expectedSummary);

    // Repeating use on the final replayed handle writes nothing.
    store.resetAppendCount();
    assert.equal(await finalReplay.record({ type: "use", item: skill }), null);
    assert.equal(await finalReplay.record({ type: "use", item: tool }), null);
    assert.equal(await finalReplay.record({ type: "use", item: belt }), null);
    assert.equal(store.getAppendCount(), 0);
    assert.equal(
      (await readPersistedEvents(root, sessionId)).raw,
      persisted.raw,
    );

    // Verify no conversation text or extra fields were persisted.
    assert.equal(
      /conversation|message|prompt|transcript|content|body/iu.test(
        persisted.raw,
      ),
      false,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
