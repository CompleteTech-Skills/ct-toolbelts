import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const firstItem = { kind: "skill", id: "synthetic-first" };
const secondItem = { kind: "tool", id: "synthetic-second" };
const root = resolve("synthetic-session-events");
const eventText = new Map();

const files = {
  async mkdir() {},
  async read(path) {
    return eventText.get(path) ?? null;
  },
  async append(path, text) {
    eventText.set(path, `${eventText.get(path) ?? ""}${text}`);
  },
  async truncate(path, byteLength) {
    const text = eventText.get(path) ?? "";
    eventText.set(
      path,
      Buffer.from(text, "utf8").subarray(0, byteLength).toString("utf8"),
    );
  },
  async withLock(_path, action) {
    return action();
  },
};

function eventPath(sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock(failure) {
  let armed = false;
  let failed = false;
  return {
    arm() {
      armed = true;
    },
    now() {
      if (armed && !failed) {
        failed = true;
        if (failure === "throw") throw new Error("synthetic clock failure");
        return new Date(Number.NaN);
      }
      return new Date("2026-01-01T00:00:00.000Z");
    },
  };
}

async function open(sessionId, now) {
  return openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });
}

async function persisted(sessionId) {
  const text = eventText.get(eventPath(sessionId)) ?? "";
  return text
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function assertConversationFree(history, raw) {
  for (const event of history) {
    assert.deepEqual(
      Object.keys(event).sort(),
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"],
    );
  }
  for (const text of [
    "SYNTHETIC_PROMPT",
    "SYNTHETIC_RESPONSE",
    "SYNTHETIC_TOOL_OUTPUT",
  ])
    assert.equal(raw.includes(text), false);
}

async function setup(sessionId, failure) {
  const clock = createClock(failure);
  const writer = await open(sessionId, clock.now);
  const reader = await open(sessionId, clock.now);
  await writer.record({ type: "load", item: firstItem, cause: "user" });
  return { clock, writer, reader };
}

async function performFailureCase(failure, point) {
  const sessionId = `${failure}-${point}`;
  const { clock, writer, reader } = await setup(sessionId, failure);
  const expectedFailure =
    failure === "throw" ? /synthetic clock failure/u : /Invalid session event/u;
  let failedCall;
  let queuedCall;
  let retryCall;

  if (point === "first-use") {
    clock.arm();
    failedCall = writer.record({ type: "use", item: firstItem });
    queuedCall = writer.record({
      type: "load",
      item: secondItem,
      cause: "automatic",
    });
    await assert.rejects(failedCall, expectedFailure);
    const queued = await queuedCall;
    assert.equal(queued.round, 1);
    assert.deepEqual(await reader.refresh(), [
      {
        type: "load",
        item: firstItem,
        cause: "user",
        time: "2026-01-01T00:00:00.000Z",
        round: 1,
      },
      queued,
    ]);
    retryCall = writer.record({ type: "use", item: firstItem });
    const used = await retryCall;
    assert.equal(used.round, 1);
    assert.equal(await writer.record({ type: "use", item: firstItem }), null);
  } else if (point === "round-close") {
    clock.arm();
    failedCall = writer.record({ type: "round-end" });
    queuedCall = writer.record({ type: "unload", item: firstItem });
    await assert.rejects(failedCall, expectedFailure);
    const unloaded = await queuedCall;
    assert.equal(unloaded.round, 1);
    assert.deepEqual(
      (await reader.refresh()).map(({ type, round }) => [type, round]),
      [
        ["load", 1],
        ["unload", 1],
      ],
    );
    retryCall = writer.record({ type: "round-end" });
    assert.equal((await retryCall).round, 1);
  } else {
    await writer.record({ type: "unload", item: firstItem });
    clock.arm();
    failedCall = writer.record({
      type: "load",
      item: firstItem,
      cause: "automatic",
    });
    queuedCall = writer.record({
      type: "load",
      item: secondItem,
      cause: "user",
    });
    await assert.rejects(failedCall, expectedFailure);
    assert.equal((await queuedCall).round, 1);
    assert.deepEqual(
      (await reader.refresh()).map(({ type, round }) => [type, round]),
      [
        ["load", 1],
        ["unload", 1],
        ["load", 1],
      ],
    );
    retryCall = writer.record({
      type: "load",
      item: firstItem,
      cause: "automatic",
    });
    assert.equal((await retryCall).round, 1);
  }

  const fromWriter = await writer.refresh();
  const fromReader = await reader.refresh();
  const raw = eventText.get(eventPath(sessionId)) ?? "";
  const rows = await persisted(sessionId);
  assert.deepEqual(rows, fromWriter);
  assert.deepEqual(fromReader, fromWriter);
  assertConversationFree(fromWriter, raw);

  const cleanId = `${sessionId}-clean`;
  const cleanClock = createClock("none");
  const clean = await open(cleanId, cleanClock.now);
  await clean.record({ type: "load", item: firstItem, cause: "user" });
  if (point === "first-use") {
    await clean.record({ type: "load", item: secondItem, cause: "automatic" });
    await clean.record({ type: "use", item: firstItem });
  } else if (point === "round-close") {
    await clean.record({ type: "unload", item: firstItem });
    await clean.record({ type: "round-end" });
  } else {
    await clean.record({ type: "unload", item: firstItem });
    await clean.record({ type: "load", item: secondItem, cause: "user" });
    await clean.record({ type: "load", item: firstItem, cause: "automatic" });
  }
  assert.deepEqual(await persisted(sessionId), await persisted(cleanId));
  assert.deepEqual(fromWriter, clean.list());
  assert.deepEqual(fromReader, clean.list());
}

test("clock failures at first use, round close, and automatic reload recover across refresh", async (t) => {
  eventText.clear();
  for (const failure of ["throw", "invalid-date"]) {
    for (const point of ["first-use", "round-close", "automatic-reload"]) {
      await t.test(`${failure} at ${point}`, async () => {
        await performFailureCase(failure, point);
      });
    }
  }
});
