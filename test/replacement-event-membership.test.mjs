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
import { addedItems } from "../packages/core/src/save-question-timing.ts";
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

async function createFixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "replacement-event-membership-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = localFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 0, 0, tick++));
  const sessionId = "synthetic-replacement-membership";
  const openLog = () => openSessionEvents({ root, sessionId, files, now });
  return { root, files, now, sessionId, openLog };
}

const jsonResult = (body) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});

const snapshot = (loads) => ({ loads, inContext: {} });

test("automatic belt reload preserves shared and retained membership across reopen", async (t) => {
  const f = await createFixture(t);
  const shared = {
    kind: "skill",
    name: "shared-guide",
    shown: "synthetic private shared skill text",
  };
  const outgoingExclusive = {
    kind: "skill",
    name: "old-helper",
    shown: "synthetic private outgoing skill text",
  };
  const retained = {
    kind: "tool",
    server: "core-srv",
    name: "check",
    shown: "synthetic private retained tool definition",
  };
  const arrival = {
    kind: "tool",
    server: "fresh-srv",
    name: "lint",
    shown: "synthetic private arrival tool definition",
  };
  const otherOnly = {
    kind: "skill",
    name: "other-only",
    shown: "synthetic private other-belt skill text",
  };
  const extraUser = {
    kind: "skill",
    name: "extra-user",
    shown: "synthetic private standalone user skill text",
  };

  const initialLog = await f.openLog();
  const initialDelivery = createCommandEventDelivery(initialLog);

  const afterOther = snapshot({ "other-belt": [shared, otherOnly] });
  await initialDelivery.record({
    command: "load",
    name: "other-belt",
    cause: "user",
    isBelt: true,
    before: snapshot({}),
    after: afterOther,
    result: jsonResult({ status: "loaded", detail: "private initial load" }),
  });

  const beforeReload = snapshot({
    "other-belt": [shared, otherOnly],
    "target-belt": [shared, outgoingExclusive, retained],
  });
  await initialDelivery.record({
    command: "load",
    name: "target-belt",
    cause: "user",
    isBelt: true,
    before: afterOther,
    after: beforeReload,
    result: jsonResult({ status: "loaded", detail: "private target load" }),
  });

  const withExtra = snapshot({
    "other-belt": [shared, otherOnly],
    "target-belt": [shared, outgoingExclusive, retained],
    "extra-user": [extraUser],
  });
  await initialDelivery.record({
    command: "load",
    name: "extra-user",
    cause: "user",
    isBelt: false,
    before: beforeReload,
    after: withExtra,
    result: jsonResult({ status: "loaded", detail: "private extra load" }),
  });

  await initialDelivery.record({
    command: "read_skill",
    name: "shared-guide",
    result: { content: [{ type: "text", text: "private skill body" }] },
  });
  await initialDelivery.record({
    command: "run_tool",
    server: "core-srv",
    name: "check",
    result: { content: [{ type: "text", text: "private tool output" }] },
  });

  const beforeReloadCount = initialLog.list().length;
  const afterReload = snapshot({
    "other-belt": [shared, otherOnly],
    "target-belt": [shared, retained, arrival],
    "extra-user": [extraUser],
  });

  await initialDelivery.record({
    command: "load",
    name: "target-belt",
    cause: "automatic",
    isBelt: true,
    before: withExtra,
    after: afterReload,
    result: jsonResult({
      status: "loaded",
      detail: "private automatic reload response",
    }),
  });

  const reopened = await f.openLog();
  const reopenedDelivery = createCommandEventDelivery(reopened);

  const reloadEvents = reopened.list().slice(beforeReloadCount);
  assert.deepEqual(
    reloadEvents.map(({ type, item, cause }) => ({
      type,
      item,
      ...(cause ? { cause } : {}),
    })),
    [
      { type: "unload", item: { kind: "skill", id: "skill:old-helper" } },
      {
        type: "load",
        item: { kind: "belt", id: "belt:target-belt" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:core-srv/check" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:fresh-srv/lint" },
        cause: "automatic",
      },
    ],
  );

  // Only the genuinely lost exclusive member receives an unload event.
  const unloadEvents = reloadEvents.filter((event) => event.type === "unload");
  assert.equal(unloadEvents.length, 1);
  assert.deepEqual(unloadEvents[0].item, {
    kind: "skill",
    id: "skill:old-helper",
  });

  // New arrivals (and all loads produced by the automatic reload) carry cause "automatic".
  const reloadLoads = reloadEvents.filter((event) => event.type === "load");
  assert.ok(reloadLoads.every((event) => event.cause === "automatic"));
  assert.ok(
    reloadLoads.some(
      (event) =>
        event.item.kind === "tool" &&
        event.item.id === "tool:fresh-srv/lint" &&
        event.cause === "automatic",
    ),
  );

  const countBeforeFollowupUses = reopened.list().length;

  // Shared and retained items remain usable without repeating first-use events.
  await reopenedDelivery.record({
    command: "read_skill",
    name: "shared-guide",
    result: { content: [{ type: "text", text: "second private skill body" }] },
  });
  await reopenedDelivery.record({
    command: "run_tool",
    server: "core-srv",
    name: "check",
    result: { content: [{ type: "text", text: "second private output" }] },
  });
  assert.equal(
    await reopened.record({
      type: "use",
      item: { kind: "skill", id: "skill:shared-guide" },
    }),
    null,
  );

  // First use of the new arrival is recorded once.
  await reopenedDelivery.record({
    command: "run_tool",
    server: "fresh-srv",
    name: "lint",
    result: { content: [{ type: "text", text: "arrival private output" }] },
  });
  await reopenedDelivery.record({
    command: "run_tool",
    server: "fresh-srv",
    name: "lint",
    result: {
      content: [{ type: "text", text: "arrival duplicate private output" }],
    },
  });

  const followupEvents = reopened.list().slice(countBeforeFollowupUses);
  assert.deepEqual(
    followupEvents.map(({ type, item }) => ({ type, item })),
    [{ type: "use", item: { kind: "tool", id: "tool:fresh-srv/lint" } }],
  );

  // Individual save candidates exclude automatic additions and unloaded items.
  const beltItems = [
    { kind: "skill", id: "skill:shared-guide" },
    { kind: "skill", id: "skill:other-only" },
    { kind: "skill", id: "skill:old-helper" },
    { kind: "tool", id: "tool:core-srv/check" },
  ];
  assert.deepEqual(addedItems(reopened.list(), beltItems), [
    { kind: "skill", id: "skill:extra-user" },
  ]);
  assert.deepEqual(addedItems(reopened.list(), []), [
    { kind: "skill", id: "skill:extra-user" },
    { kind: "skill", id: "skill:other-only" },
    { kind: "skill", id: "skill:shared-guide" },
    { kind: "tool", id: "tool:core-srv/check" },
  ]);

  // Verify stored event file stays local and omits private text and tool outputs.
  const raw = await readFile(
    join(
      f.root,
      `${createHash("sha256").update(f.sessionId).digest("hex")}.jsonl`,
    ),
    "utf8",
  );
  for (const secret of [
    "synthetic private shared skill text",
    "synthetic private outgoing skill text",
    "synthetic private retained tool definition",
    "synthetic private arrival tool definition",
    "synthetic private other-belt skill text",
    "synthetic private standalone user skill text",
    "private initial load",
    "private target load",
    "private extra load",
    "private automatic reload response",
    "private skill body",
    "private tool output",
    "second private skill body",
    "second private output",
    "arrival private output",
    "arrival duplicate private output",
  ]) {
    assert.equal(raw.includes(secret), false, `log contains ${secret}`);
  }
});

test("failed or waiting automatic reload emits no unload or load events", async (t) => {
  const f = await createFixture(t);
  const shared = { kind: "skill", name: "shared-guide", shown: "shared text" };
  const outgoing = { kind: "skill", name: "old-helper", shown: "old text" };
  const arrival = {
    kind: "tool",
    server: "fresh-srv",
    name: "lint",
    shown: "lint def",
  };

  const log = await f.openLog();
  const delivery = createCommandEventDelivery(log);

  const before = snapshot({
    "other-belt": [shared],
    "target-belt": [shared, outgoing],
  });
  await delivery.record({
    command: "load",
    name: "other-belt",
    cause: "user",
    isBelt: true,
    before: snapshot({}),
    after: snapshot({ "other-belt": [shared] }),
    result: jsonResult({ status: "loaded" }),
  });
  await delivery.record({
    command: "load",
    name: "target-belt",
    cause: "user",
    isBelt: true,
    before: snapshot({ "other-belt": [shared] }),
    after: before,
    result: jsonResult({ status: "loaded" }),
  });
  const countBefore = log.list().length;

  const after = snapshot({
    "other-belt": [shared],
    "target-belt": [shared, arrival],
  });
  await delivery.record({
    command: "load",
    name: "target-belt",
    cause: "automatic",
    isBelt: true,
    before,
    after,
    result: jsonResult({ status: "waiting", message: "blocked text" }),
  });
  await delivery.record({
    command: "load",
    name: "target-belt",
    cause: "automatic",
    isBelt: true,
    before,
    after,
    result: {
      isError: true,
      content: [{ type: "text", text: "error text" }],
    },
  });

  const reopened = await f.openLog();
  assert.equal(reopened.list().length, countBefore);
  assert.deepEqual(addedItems(reopened.list(), []), [
    { kind: "skill", id: "skill:old-helper" },
    { kind: "skill", id: "skill:shared-guide" },
  ]);
});
