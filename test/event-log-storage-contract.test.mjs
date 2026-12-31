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
      const current = new Promise((resolve) => (release = resolve));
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

async function createFixture(t, sessionId) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "event-contract-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = isolatedFiles();
  const now = () => new Date("2026-12-30T12:34:56.000Z");
  const events = await openSessionEvents({ root, sessionId, files, now });
  return {
    root,
    files,
    now,
    events,
    delivery: createCommandEventDelivery(events),
    journalPath: join(
      root,
      `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
    ),
  };
}

const response = (body) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});
const state = (loads) => ({ loads, inContext: {} });

test("stores only minimal command event data for a complete working round", async (t) => {
  const f = await createFixture(t, "synthetic-storage-contract");
  const skill = {
    kind: "skill",
    name: "fixture-skill",
    shown: "Distinctive skill paragraph: SAPPHIRE-SKILL-PROSE-7192.",
  };
  const tool = {
    kind: "tool",
    server: "fixture-server",
    name: "fixture-tool",
    shown: "Distinctive tool description: AMBER-TOOL-DESCRIPTION-8301.",
  };
  const empty = state({});
  const loaded = state({
    "fixture-belt": [skill, tool],
  });

  await f.delivery.record({
    command: "load",
    name: "fixture-belt",
    cause: "user",
    isBelt: true,
    before: empty,
    after: loaded,
    result: response({
      status: "loaded",
      description: "Distinctive load response: VIOLET-LOAD-RESULT-9413.",
      content: "Distinctive load body: COPPER-LOAD-BODY-1524.",
    }),
  });
  await f.delivery.record({
    command: "read_skill",
    name: "fixture-skill",
    result: {
      content: [
        {
          type: "text",
          text: "Distinctive skill result: TEAL-SKILL-RESULT-2635.",
        },
      ],
    },
  });
  await f.delivery.record({
    command: "read_skill",
    name: "fixture-skill",
    result: {
      content: [
        {
          type: "text",
          text: "Distinctive repeated result: PINK-REPEATED-SKILL-3746.",
        },
      ],
    },
  });
  await f.delivery.record({
    command: "run_tool",
    server: "fixture-server",
    name: "fixture-tool",
    result: {
      content: [
        {
          type: "text",
          text: "Distinctive tool result: LIME-TOOL-RESULT-4857.",
        },
      ],
      metadata: { private: "Distinctive metadata: GRAY-METADATA-5968." },
    },
  });
  await f.delivery.record({
    command: "run_tool",
    server: "fixture-server",
    name: "fixture-tool",
    result: {
      isError: true,
      content: [
        {
          type: "text",
          text: "Distinctive failed result: WHITE-FAILED-TOOL-6079.",
        },
      ],
    },
  });
  await f.delivery.record({
    command: "load",
    name: "refused-belt",
    cause: "user",
    isBelt: true,
    before: loaded,
    after: loaded,
    result: response({
      status: "refused",
      description: "Distinctive refusal: BLACK-REFUSAL-7180.",
    }),
  });
  await f.events.record({ type: "round-end" });

  const journal = await readFile(f.journalPath, "utf8");
  const rawRecords = journal
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    rawRecords.map((record) => Object.keys(record).sort()),
    [
      ["cause", "item", "round", "time", "type"],
      ["cause", "item", "round", "time", "type"],
      ["cause", "item", "round", "time", "type"],
      ["item", "round", "time", "type"],
      ["item", "round", "time", "type"],
      ["round", "time", "type"],
    ].map((keys) => keys.sort()),
  );
  assert.deepEqual(
    rawRecords.map(({ type, item, cause, round }) => ({
      type,
      ...(item ? { item } : {}),
      ...(cause ? { cause } : {}),
      round,
    })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:fixture-belt" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:fixture-skill" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:fixture-server/fixture-tool" },
        cause: "user",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:fixture-skill" },
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:fixture-server/fixture-tool" },
        round: 1,
      },
      { type: "round-end", round: 1 },
    ],
  );

  const reopened = await openSessionEvents({
    root: f.root,
    sessionId: "synthetic-storage-contract",
    files: f.files,
    now: f.now,
  });
  assert.deepEqual(reopened.list(), rawRecords);
  assert.equal((await reopened.record({ type: "round-end" })).round, 2);

  for (const prose of [
    skill.shown,
    tool.shown,
    "VIOLET-LOAD-RESULT-9413",
    "COPPER-LOAD-BODY-1524",
    "TEAL-SKILL-RESULT-2635",
    "PINK-REPEATED-SKILL-3746",
    "LIME-TOOL-RESULT-4857",
    "GRAY-METADATA-5968",
    "WHITE-FAILED-TOOL-6079",
    "BLACK-REFUSAL-7180",
  ]) {
    assert.equal(journal.includes(prose), false, `journal contains ${prose}`);
  }
});

async function runResponseFixture(t, sessionId, bodyText) {
  const f = await createFixture(t, sessionId);
  const item = { kind: "tool", server: "stable-server", name: "stable-tool" };
  const loaded = state({
    one: [{ ...item, shown: "FIXTURE-DESCRIPTION-DO-NOT-STORE." }],
  });
  await f.delivery.record({
    command: "load",
    name: "one",
    cause: "automatic",
    isBelt: false,
    before: state({}),
    after: loaded,
    result: response({ status: "loaded", detail: bodyText }),
  });
  await f.delivery.record({
    command: "run_tool",
    ...item,
    result: { content: [{ type: "text", text: bodyText }] },
  });
  return (
    await openSessionEvents({
      root: f.root,
      sessionId,
      files: f.files,
      now: f.now,
    })
  ).list();
}

test("long and short response bodies persist equivalent event data", async (t) => {
  const short = await runResponseFixture(t, "short-body", "brief output");
  const long = await runResponseFixture(
    t,
    "long-body",
    `Distinctive long response: ${"LONG-BODY-PROSE-9281 ".repeat(1000)}`,
  );
  assert.deepEqual(long, short);
  assert.deepEqual(long, [
    {
      type: "load",
      item: { kind: "tool", id: "tool:stable-server/stable-tool" },
      cause: "automatic",
      time: "2026-12-30T12:34:56.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:stable-server/stable-tool" },
      time: "2026-12-30T12:34:56.000Z",
      round: 1,
    },
  ]);
});
