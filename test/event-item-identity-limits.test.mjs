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
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  beltItemRef,
  createCommandEventRecorder,
  toItemRef,
} from "../packages/server/src/command-event-records.ts";

function createFiles() {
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

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-item-identity-limits-"));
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

test("maximum length belt, skill, server, and tool names keep distinct event identities across reopen", async (t) => {
  const root = await createTempRoot(t);
  const files = createFiles();
  const now = createClock();
  const sessionId = "synthetic-long-identifiers";
  const longName = (length, final) => `${"a".repeat(length - 1)}${final}`;
  const beltNames = [longName(64, "a"), longName(64, "b")];
  const skillNames = [longName(64, "a"), longName(64, "b")];
  const servers = [longName(64, "a"), longName(64, "b")];
  const toolNames = [longName(128, "a"), longName(128, "b")];
  const skills = skillNames.map((name) => ({ kind: "skill", name }));
  const tools = servers.flatMap((server) =>
    toolNames.map((name) => ({ kind: "tool", server, name })),
  );
  const items = [...skills, ...tools];
  const refs = items.map(toItemRef);
  const belts = beltNames.map(beltItemRef);

  assert.deepEqual(
    beltNames.map((name) => name.length),
    [64, 64],
  );
  assert.deepEqual(
    skillNames.map((name) => name.length),
    [64, 64],
  );
  assert.deepEqual(
    servers.map((name) => name.length),
    [64, 64],
  );
  assert.deepEqual(
    toolNames.map((name) => name.length),
    [128, 128],
  );
  assert.notEqual(refs[0].id, refs[1].id);
  assert.notEqual(toItemRef(tools[0]).id, toItemRef(tools[1]).id);
  assert.notEqual(toItemRef(tools[0]).id, toItemRef(tools[2]).id);
  assert.ok(refs.every((ref) => ref.id.length <= 300));

  const firstLog = await openSessionEvents({ root, sessionId, files, now });
  const firstRecorder = createCommandEventRecorder(firstLog);
  for (const name of beltNames) {
    await firstRecorder.recordOutcome({
      command: "load",
      status: "loaded",
      name,
      isBelt: true,
      items: [],
    });
  }
  await firstRecorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "synthetic-items",
    items,
  });

  const reopenedLog = await openSessionEvents({ root, sessionId, files, now });
  const reopenedRecorder = createCommandEventRecorder(reopenedLog);
  const loaded = reopenedLog.list().filter((event) => event.type === "load");
  assert.deepEqual(
    loaded.map((event) => event.item),
    [...belts, ...refs],
  );
  const firstSkillUse = await reopenedRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: skillNames[0],
  });
  assert.equal(firstSkillUse.length, 1);
  assert.deepEqual(firstSkillUse[0].item, refs[0]);
  assert.equal(firstSkillUse[0].round, 1);
  assert.ok(Number.isFinite(Date.parse(firstSkillUse[0].time)));
  for (const item of tools) {
    const outcome =
      item.kind === "skill"
        ? { command: "read_skill", status: "ok", name: item.name }
        : {
            command: "run_tool",
            status: "ok",
            server: item.server,
            name: item.name,
          };
    assert.equal((await reopenedRecorder.recordOutcome(outcome)).length, 1);
  }
  assert.deepEqual(
    await reopenedRecorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: skillNames[0],
    }),
    [],
  );

  await reopenedLog.record({ type: "round-end" });
  const nextRoundUse = await reopenedRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: skillNames[0],
  });
  assert.deepEqual(nextRoundUse, []);
  const nextSimilarUse = await reopenedRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: skillNames[1],
  });
  assert.equal(nextSimilarUse.length, 1);
  assert.deepEqual(nextSimilarUse[0].item, toItemRef(skills[1]));
  assert.equal(nextSimilarUse[0].round, 2);

  const unloadLog = await openSessionEvents({ root, sessionId, files, now });
  const unloadRecorder = createCommandEventRecorder(unloadLog);
  const unloaded = await unloadRecorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    belts: beltNames,
    removed: items,
  });
  assert.deepEqual(
    unloaded.map((event) => event.item),
    [...belts, ...refs],
  );
  const persisted = unloadLog.list();
  assert.ok(persisted.every((event) => !("description" in event)));
  assert.ok(persisted.every((event) => !("content" in event)));
  assert.ok(persisted.every((event) => !("conversation" in event)));
});
