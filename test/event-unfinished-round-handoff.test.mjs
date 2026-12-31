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
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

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

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-unfinished-round-handoff-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function sessionPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 31, 12, 0, 0, tick++));
}

async function runScenario({ root, sessionId, firstUseWriter, handoff }) {
  const files = createEventFiles();
  const now = createClock();
  const open = () => openSessionEvents({ root, sessionId, files, now });
  let writerA = await open();
  let writerB = handoff ? await open() : writerA;
  const item = { kind: "skill", id: "same-item" };

  assert.ok(await writerA.record({ type: "load", item, cause: "user" }));
  const first = firstUseWriter === "A" ? writerA : writerB;
  const other = firstUseWriter === "A" ? writerB : writerA;
  assert.ok(await first.record({ type: "use", item }));
  assert.equal(await other.record({ type: "use", item }), null);

  // Reopen from the bytes written so far, then alternate which handle unloads.
  if (handoff) {
    writerA = await open();
    writerB = await open();
  }
  assert.ok(
    await (firstUseWriter === "A" ? writerB : writerA).record({
      type: "unload",
      item,
    }),
  );
  assert.ok(await writerA.record({ type: "load", item, cause: "automatic" }));

  // A reload does not reset the session-wide first-use lifetime.
  const reloadFirst = firstUseWriter === "A" ? writerB : writerA;
  const reloadOther = firstUseWriter === "A" ? writerA : writerB;
  assert.equal(await reloadFirst.record({ type: "use", item }), null);
  assert.equal(await reloadOther.record({ type: "use", item }), null);

  if (handoff) {
    writerA = await open();
    writerB = await open();
  }
  assert.ok(
    await (firstUseWriter === "A" ? writerA : writerB).record({
      type: "round-end",
    }),
  );
  await open();
  const restarted = await open();
  return {
    events: restarted.list(),
    activity: projectRoundActivity(restarted.list()),
  };
}

test("unfinished round handoffs preserve first-use lifetimes and round activity", async (t) => {
  const root = await createRoot(t);
  for (const firstUseWriter of ["A", "B"]) {
    const baseline = await runScenario({
      root,
      sessionId: `baseline-${firstUseWriter}`,
      firstUseWriter,
      handoff: false,
    });
    const handedOff = await runScenario({
      root,
      sessionId: `handoff-${firstUseWriter}`,
      firstUseWriter,
      handoff: true,
    });

    assert.deepEqual(handedOff.events, baseline.events);
    assert.deepEqual(handedOff.activity, baseline.activity);
    assert.deepEqual(
      handedOff.events.map(({ type, round, cause }) => [
        type,
        round,
        cause ?? null,
      ]),
      [
        ["load", 1, "user"],
        ["use", 1, null],
        ["unload", 1, null],
        ["load", 1, "automatic"],
        ["round-end", 1, null],
      ],
    );
    assert.deepEqual(handedOff.activity, [
      {
        round: 1,
        completed: true,
        userLoads: [{ kind: "skill", id: "same-item" }],
        automaticLoads: [{ kind: "skill", id: "same-item" }],
        unloads: [{ kind: "skill", id: "same-item" }],
        firstUses: [{ kind: "skill", id: "same-item" }],
      },
      {
        round: 2,
        completed: false,
        userLoads: [],
        automaticLoads: [],
        unloads: [],
        firstUses: [],
      },
    ]);

    // Identical item IDs in a separate session get an independent first use.
    const independent = await runScenario({
      root,
      sessionId: `independent-${firstUseWriter}`,
      firstUseWriter: firstUseWriter === "A" ? "B" : "A",
      handoff: true,
    });
    assert.deepEqual(independent.events, handedOff.events);
    assert.deepEqual(independent.activity, handedOff.activity);
  }
});
