import test from "node:test";
import assert from "node:assert/strict";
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
import { createHash } from "node:crypto";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function createEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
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

function createRoundSource() {
  const listeners = new Set();
  return {
    adapter: {
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    emit(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
  };
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 31, 12, 0, tick++));
}

async function readRows(path) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return text
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((row) => JSON.parse(row));
}

test("rejected display fields leave event state and first use unchanged", async (t) => {
  const rawRoot = await mkdtemp(
    join(tmpdir(), "event-rejected-round-recovery-"),
  );
  const root = await realpath(rawRoot);
  t.after(async () => rm(root, { recursive: true, force: true }));

  const item = { kind: "skill", id: "synthetic-writer" };
  async function run(sessionId, rejectDisplayFields) {
    const files = createEventFiles();
    const now = createClock();
    const filePath = join(
      root,
      `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
    );
    let store = await openSessionEvents({ root, sessionId, files, now });

    async function record(input, malformed) {
      if (rejectDisplayFields) {
        await assert.rejects(store.record(malformed), /Invalid session event/u);
        assert.deepEqual(await readRows(filePath), store.list());
      }
      return store.record(input);
    }

    await record(
      { type: "load", item, cause: "user" },
      { type: "load", item: { ...item, display: "synthetic" }, cause: "user" },
    );
    await record(
      { type: "use", item },
      { type: "use", item: { ...item, display: "synthetic" } },
    );
    await record(
      { type: "unload", item },
      { type: "unload", item, display: "synthetic" },
    );

    const source = createRoundSource();
    const subscription = subscribeRoundEvents({
      adapter: source.adapter,
      sessionId,
      events: store,
    });
    if (rejectDisplayFields) {
      await assert.rejects(
        store.record({ type: "round-end", display: "synthetic" }),
        /Invalid session event/u,
      );
    }
    source.emit(sessionId);
    await subscription.dispose();
    const firstRound = store.list().at(-1);

    store = await openSessionEvents({ root, sessionId, files, now });
    const beforeSecondRound = summarizeUnusedLoadHistory(store.list());
    const secondSubscription = subscribeRoundEvents({
      adapter: source.adapter,
      sessionId,
      events: store,
    });
    source.emit(sessionId);
    await secondSubscription.dispose();

    return {
      rows: await readRows(filePath),
      list: store.list(),
      firstRound,
      summary: summarizeUnusedLoadHistory(store.list()),
      beforeSecondRound,
    };
  }

  const clean = await run("clean-session", false);
  const recovered = await run("recovered-session", true);
  assert.deepEqual(recovered.rows, clean.rows);
  assert.deepEqual(recovered.list, clean.list);
  assert.deepEqual(recovered.firstRound, {
    type: "round-end",
    time: "2026-12-31T12:00:03.000Z",
    round: 1,
  });
  assert.deepEqual(recovered.beforeSecondRound, clean.beforeSecondRound);
  assert.deepEqual(recovered.summary, clean.summary);
  assert.equal(recovered.summary.completedRounds, 2);
  assert.equal(recovered.summary.currentRound, 3);
  assert.equal(recovered.summary.lifetimes[0].usedRound, 1);
});
