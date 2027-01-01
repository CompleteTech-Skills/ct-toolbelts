import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const time = "2026-12-31T12:00:00.000Z";
const id = 'café"雪\\λ';
const skill = { kind: "skill", id };
const tool = { kind: "tool", id };
const useSkill = { type: "use", item: skill };
const useTool = { type: "use", item: tool };

function memorySession() {
  let bytes = Buffer.alloc(0);
  let splitEscape;
  const truncations = [];
  const files = {
    async mkdir() {},
    async withLock(_path, action) {
      return action();
    },
    async read() {
      return bytes.length ? bytes.toString("utf8") : null;
    },
    async append(_path, text) {
      const line = Buffer.from(text, "utf8");
      if (splitEscape) {
        const start = line.indexOf(splitEscape);
        assert.ok(start > 0, "expected the escape in the appended item ID");
        splitEscape = undefined;
        // Persist the escape's opening backslash but not its second byte.
        bytes = Buffer.concat([bytes, line.subarray(0, start + 1)]);
        throw new Error("interrupted append");
      }
      bytes = Buffer.concat([bytes, line]);
    },
    async truncate(_path, offset) {
      truncations.push(offset);
      bytes = bytes.subarray(0, offset);
    },
  };
  return {
    open: () =>
      openSessionEvents({
        root: resolve("memory-events"),
        sessionId: "escaped-id",
        files,
        now: () => new Date(time),
      }),
    bytes: () => bytes,
    truncations,
    interruptNextAppend(escape) {
      splitEscape = escape;
    },
  };
}

async function startRoundTwo(session) {
  const log = await session.open();
  await log.record({ type: "load", item: skill, cause: "user" });
  await log.record({ type: "load", item: tool, cause: "automatic" });
  await log.record({ type: "round-end" });
  await log.record(useSkill);
  return log;
}

async function finishRoundTwo(log) {
  assert.equal(await log.record(useSkill), null);
  assert.deepEqual(await log.record(useTool), { ...useTool, time, round: 2 });
  assert.equal(await log.record(useTool), null);
  await log.record({ type: "unload", item: skill });
  assert.equal((await log.record({ type: "round-end" })).round, 2);
}

async function startRoundThree(log) {
  assert.equal(await log.record(useTool), null);
  const reload = await log.record({
    type: "load",
    item: skill,
    cause: "automatic",
  });
  assert.equal(reload.round, 3);
  assert.equal(await log.record(useSkill), null);
}

test("a torn escape in a shared item ID preserves the round log on reopen", async (t) => {
  const clean = memorySession();
  const control = await startRoundTwo(clean);
  const prefix = clean.bytes();
  const before = control.list();
  assert.ok(prefix.length > prefix.toString("utf8").length);
  await finishRoundTwo(control);
  const completed = control.list();
  const completedBytes = clean.bytes();
  await startRoundThree(control);
  assert.deepEqual(clean.truncations, []);

  const lines = clean.bytes().toString("utf8").split(/\r?\n/);
  assert.equal(lines.pop(), "");
  const stored = lines.map((line) => JSON.parse(line));
  assert.deepEqual(stored, [
    { type: "load", item: skill, cause: "user", time, round: 1 },
    { type: "load", item: tool, cause: "automatic", time, round: 1 },
    { type: "round-end", time, round: 1 },
    { ...useSkill, time, round: 2 },
    { ...useTool, time, round: 2 },
    { type: "unload", item: skill, time, round: 2 },
    { type: "round-end", time, round: 2 },
    { type: "load", item: skill, cause: "automatic", time, round: 3 },
  ]);
  assert.deepEqual(control.list(), stored);

  for (const [name, escape] of [
    ["quote", '\\"'],
    ["backslash", "\\\\"],
  ]) {
    await t.test(name, async () => {
      const session = memorySession();
      const writer = await startRoundTwo(session);
      assert.deepEqual(session.bytes(), prefix);
      session.interruptNextAppend(escape);
      await assert.rejects(writer.record(useTool), /interrupted append/);
      assert.ok(session.bytes().toString("utf8").endsWith("\\"));
      assert.deepEqual(writer.list(), before);
      assert.deepEqual(session.truncations, []);

      const recovered = await session.open();
      assert.deepEqual(session.truncations, [prefix.length]);
      assert.deepEqual(session.bytes(), prefix);
      assert.deepEqual(recovered.list(), before);
      await finishRoundTwo(recovered);
      assert.deepEqual(recovered.list(), completed);

      const reopened = await session.open();
      assert.deepEqual(session.bytes(), completedBytes);
      assert.deepEqual(reopened.list(), completed);
      await startRoundThree(reopened);
      assert.deepEqual(reopened.list(), control.list());
      assert.deepEqual(session.bytes(), clean.bytes());
      assert.deepEqual(session.truncations, [prefix.length]);
    });
  }
});
