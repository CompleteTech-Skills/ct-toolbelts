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

function localFiles() {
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

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "event-delivery-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = localFiles();
  const now = () => new Date("2026-12-30T00:00:00.000Z");
  const sessionId = "synthetic-command-exchanges";
  const eventLog = await openSessionEvents({ root, sessionId, files, now });
  const delivery = createCommandEventDelivery(eventLog);
  return { root, files, now, sessionId, eventLog, delivery };
}

const response = (body) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});
const state = (loads) => ({ loads, inContext: {} });

test("records completed fixed-tool exchanges from results and snapshots only", async (t) => {
  const f = await fixture(t);
  const shared = { kind: "skill", name: "shared", shown: "private skill text" };
  const alpha = {
    kind: "tool",
    server: "alpha-server",
    name: "lookup",
    shown: "private tool definition",
  };
  const beta = {
    kind: "tool",
    server: "beta-server",
    name: "lookup",
    shown: "another private definition",
  };
  const empty = state({});
  const first = state({ first: [shared, alpha] });
  await f.delivery.record({
    command: "load",
    name: "first",
    cause: "user",
    isBelt: true,
    before: empty,
    after: first,
    result: response({ status: "loaded", content: "private response" }),
  });
  const second = state({ first: [shared, alpha], auto: [shared, beta] });
  await f.delivery.record({
    command: "load",
    name: "auto",
    cause: "automatic",
    isBelt: true,
    before: first,
    after: second,
    result: response({ status: "loaded", content: "private response" }),
  });

  await f.delivery.record({
    command: "run_tool",
    server: "alpha-server",
    name: "lookup",
    result: { content: [{ type: "text", text: "returned secret" }] },
  });
  await f.delivery.record({
    command: "run_tool",
    server: "alpha-server",
    name: "lookup",
    result: { content: [{ type: "text", text: "repeat secret" }] },
  });
  await f.delivery.record({
    command: "run_tool",
    server: "beta-server",
    name: "lookup",
    result: {
      isError: true,
      content: [{ type: "text", text: "failure secret" }],
    },
  });
  await f.delivery.record({
    command: "read_skill",
    name: "shared",
    result: { content: [{ type: "text", text: "instruction secret" }] },
  });

  const remaining = state({ auto: [shared, beta] });
  await f.delivery.record({
    command: "unload",
    name: "first",
    belts: ["first"],
    before: second,
    after: remaining,
    result: response({ unloaded: "first", content: "private unload response" }),
  });
  await f.delivery.record({
    command: "load",
    name: "waiting",
    cause: "user",
    isBelt: true,
    before: remaining,
    after: state({ ...remaining.loads, waiting: [] }),
    result: response({ status: "waiting", message: "private approval detail" }),
  });
  await f.delivery.record({
    command: "unload",
    before: remaining,
    after: state({}),
    result: {
      isError: true,
      content: [{ type: "text", text: "refused secret" }],
    },
  });

  const reopened = await openSessionEvents({
    root: f.root,
    sessionId: f.sessionId,
    files: f.files,
    now: f.now,
  });
  const persisted = reopened.list();
  assert.deepEqual(
    persisted.map(({ type, item, cause }) => ({
      type,
      item,
      ...(cause ? { cause } : {}),
    })),
    [
      { type: "load", item: { kind: "belt", id: "belt:first" }, cause: "user" },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:alpha-server/lookup" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "belt", id: "belt:auto" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:beta-server/lookup" },
        cause: "automatic",
      },
      { type: "use", item: { kind: "tool", id: "tool:alpha-server/lookup" } },
      { type: "use", item: { kind: "skill", id: "skill:shared" } },
      { type: "unload", item: { kind: "belt", id: "belt:first" } },
      {
        type: "unload",
        item: { kind: "tool", id: "tool:alpha-server/lookup" },
      },
    ],
  );
  assert.equal(persisted.length, 10);
  const raw = await readFile(
    join(
      f.root,
      `${createHash("sha256").update(f.sessionId).digest("hex")}.jsonl`,
    ),
    "utf8",
  );
  for (const secret of [
    "private skill text",
    "private tool definition",
    "another private definition",
    "private response",
    "returned secret",
    "failure secret",
    "instruction secret",
    "private unload response",
    "private approval detail",
    "refused secret",
  ]) {
    assert.equal(raw.includes(secret), false, `log contains ${secret}`);
  }
});

test("preserves explicit unload identity and removes members lost on replacement", async (t) => {
  const f = await fixture(t);
  const oldMember = { kind: "skill", name: "old", shown: "old text" };
  const shared = { kind: "skill", name: "shared", shown: "shared text" };
  const newMember = { kind: "skill", name: "new", shown: "new text" };
  const empty = state({});
  const initial = state({ bundle: [oldMember, shared] });
  await f.delivery.record({
    command: "load",
    name: "bundle",
    cause: "user",
    isBelt: true,
    before: empty,
    after: initial,
    result: response({ status: "loaded" }),
  });
  const replaced = state({ bundle: [shared, newMember] });
  await f.delivery.record({
    command: "load",
    name: "bundle",
    cause: "user",
    isBelt: true,
    before: initial,
    after: replaced,
    result: response({ status: "loaded" }),
  });
  const standalone = state({ notes: [oldMember] });
  await f.delivery.record({
    command: "load",
    name: "notes",
    cause: "user",
    isBelt: false,
    before: empty,
    after: standalone,
    result: response({ status: "loaded" }),
  });
  await f.delivery.record({
    command: "unload",
    name: "notes",
    before: standalone,
    after: empty,
    result: response({ unloaded: "notes" }),
  });

  assert.deepEqual(
    f.eventLog.list().map(({ type, item }) => ({ type, item })),
    [
      { type: "load", item: { kind: "belt", id: "belt:bundle" } },
      { type: "load", item: { kind: "skill", id: "skill:old" } },
      { type: "load", item: { kind: "skill", id: "skill:shared" } },
      { type: "unload", item: { kind: "skill", id: "skill:old" } },
      { type: "load", item: { kind: "belt", id: "belt:bundle" } },
      { type: "load", item: { kind: "skill", id: "skill:shared" } },
      { type: "load", item: { kind: "skill", id: "skill:new" } },
      { type: "load", item: { kind: "skill", id: "skill:old" } },
      { type: "unload", item: { kind: "skill", id: "skill:old" } },
    ],
  );
});
