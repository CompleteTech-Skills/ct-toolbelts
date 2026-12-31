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
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { createCommandEventDelivery } from "../packages/server/src/command-event-delivery.ts";

function isolatedFiles() {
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
    async truncate(path, length) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(length);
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

const state = (loads) => ({ loads, inContext: {} });
const response = (status, prose) => ({
  content: [{ type: "text", text: JSON.stringify({ status, prose }) }],
});
const unloadResponse = (prose) => ({
  content: [
    { type: "text", text: JSON.stringify({ unloaded: "writing", prose }) },
  ],
});

async function recordHistory(t, variant) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-text-independent-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = isolatedFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const sessionId = "synthetic-history";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const delivery = createCommandEventDelivery(events);
  const skill = {
    kind: "skill",
    name: "writer",
    shown: `Skill description ${variant} UNIQUE-SKILL-${variant}`,
  };
  const tool = {
    kind: "tool",
    server: "fixture-server",
    name: "format",
    shown: `Tool description ${variant} UNIQUE-TOOL-${variant}`,
  };
  const empty = state({});
  const manual = state({ writing: [skill, tool] });

  await delivery.record({
    command: "load",
    name: "writing",
    cause: "user",
    isBelt: true,
    before: empty,
    after: manual,
    result: response("loaded", `Manual load prose UNIQUE-MANUAL-${variant}`),
  });
  await delivery.record({
    command: "read_skill",
    name: "writer",
    result: {
      content: [{ type: "text", text: `First use UNIQUE-READ-${variant}` }],
    },
  });
  const withoutTool = state({ writing: [skill] });
  await delivery.record({
    command: "unload",
    name: "fixture-server/format",
    before: manual,
    after: withoutTool,
    result: unloadResponse(`Unload prose UNIQUE-UNLOAD-${variant}`),
  });
  const reloaded = state({ writing: [skill, tool] });
  await delivery.record({
    command: "load",
    name: "writing",
    cause: "automatic",
    isBelt: true,
    before: withoutTool,
    after: reloaded,
    result: response("loaded", `Automatic reload UNIQUE-RELOAD-${variant}`),
  });
  await delivery.record({
    command: "run_tool",
    server: "fixture-server",
    name: "format",
    result: {
      content: [{ type: "text", text: `Tool use UNIQUE-RUN-${variant}` }],
    },
  });
  await delivery.record({
    command: "unload",
    name: "writing",
    belts: ["writing"],
    before: reloaded,
    after: empty,
    result: unloadResponse(`Final unload UNIQUE-FINAL-${variant}`),
  });
  await events.record({ type: "round-end" });

  const journalPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const journal = await readFile(journalPath, "utf8");
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  return { journal, reopened: reopened.list() };
}

test("event history is independent of skill, tool, and command prose", async (t) => {
  const first = await recordHistory(t, "ALPHA-731");
  const second = await recordHistory(t, "OMEGA-942");

  assert.equal(first.journal, second.journal);
  assert.deepEqual(first.reopened, second.reopened);
  for (const uniqueText of [
    "UNIQUE-SKILL-ALPHA-731",
    "UNIQUE-TOOL-ALPHA-731",
    "UNIQUE-MANUAL-ALPHA-731",
    "UNIQUE-READ-ALPHA-731",
    "UNIQUE-UNLOAD-ALPHA-731",
    "UNIQUE-RELOAD-ALPHA-731",
    "UNIQUE-RUN-ALPHA-731",
    "UNIQUE-FINAL-ALPHA-731",
    "UNIQUE-SKILL-OMEGA-942",
    "UNIQUE-TOOL-OMEGA-942",
    "UNIQUE-MANUAL-OMEGA-942",
    "UNIQUE-READ-OMEGA-942",
    "UNIQUE-UNLOAD-OMEGA-942",
    "UNIQUE-RELOAD-OMEGA-942",
    "UNIQUE-RUN-OMEGA-942",
    "UNIQUE-FINAL-OMEGA-942",
  ]) {
    assert.equal(
      first.journal.includes(uniqueText),
      false,
      `journal contains ${uniqueText}`,
    );
    assert.equal(JSON.stringify(first.reopened).includes(uniqueText), false);
  }

  assert.deepEqual(
    first.reopened.map(({ type, item, cause, time, round }) => ({
      type,
      ...(item ? { item } : {}),
      ...(cause ? { cause } : {}),
      time,
      round,
    })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:writing" },
        cause: "user",
        time: "2026-12-30T12:00:00.000Z",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:writer" },
        cause: "user",
        time: "2026-12-30T12:00:01.000Z",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:fixture-server/format" },
        cause: "user",
        time: "2026-12-30T12:00:02.000Z",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:writer" },
        time: "2026-12-30T12:00:03.000Z",
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "tool", id: "tool:fixture-server/format" },
        time: "2026-12-30T12:00:04.000Z",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "belt", id: "belt:writing" },
        cause: "automatic",
        time: "2026-12-30T12:00:05.000Z",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:writer" },
        cause: "automatic",
        time: "2026-12-30T12:00:06.000Z",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:fixture-server/format" },
        cause: "automatic",
        time: "2026-12-30T12:00:07.000Z",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:fixture-server/format" },
        time: "2026-12-30T12:00:08.000Z",
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "belt", id: "belt:writing" },
        time: "2026-12-30T12:00:09.000Z",
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "skill", id: "skill:writer" },
        time: "2026-12-30T12:00:10.000Z",
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "tool", id: "tool:fixture-server/format" },
        time: "2026-12-30T12:00:11.000Z",
        round: 1,
      },
      { type: "round-end", time: "2026-12-30T12:00:12.000Z", round: 1 },
    ],
  );
});
