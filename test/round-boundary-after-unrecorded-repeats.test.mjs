import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const root = resolve(join(tmpdir(), "round-boundary-after-unrecorded-repeats"));
const sessionId = "repeat-boundary-session";
const filePath = join(
  root,
  `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
);

const primarySkill = { kind: "skill", id: "primary-skill" };
const secondaryTool = { kind: "tool", id: "secondary-tool" };
const freshBelt = { kind: "belt", id: "fresh-belt" };

function memoryFiles() {
  const files = new Map();
  const locks = new Map();
  let appendCount = 0;

  return {
    files,
    getAppendCount: () => appendCount,
    api: {
      async mkdir() {},
      async read(path) {
        return files.get(path) ?? null;
      },
      async append(path, text) {
        appendCount++;
        files.set(path, (files.get(path) ?? "") + text);
      },
      async truncate(path, byteLength) {
        const current = files.get(path) ?? "";
        files.set(
          path,
          Buffer.from(current, "utf8").subarray(0, byteLength).toString("utf8"),
        );
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolveLock) => {
          release = resolveLock;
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
    },
  };
}

function createClock(startMs = Date.UTC(2026, 0, 1, 0, 0, 0)) {
  let tick = 0;
  return {
    now: () => new Date(startMs + tick++ * 1000),
    ticks: () => tick,
  };
}

function openLog(files, now) {
  return openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });
}

function expectedKeys(type) {
  if (type === "round-end") return ["round", "time", "type"];
  if (type === "load") return ["cause", "item", "round", "time", "type"];
  if (type === "use" || type === "unload")
    return ["item", "round", "time", "type"];
  throw new Error(`Unexpected event type: ${type}`);
}

function assertSerializedMetadataOnly(rawText, expectedEvents) {
  assert.ok(rawText.endsWith("\n"), "serialized JSONL must end with newline");
  const lines = rawText.slice(0, -1).split("\n");
  assert.equal(lines.length, expectedEvents.length);

  for (let i = 0; i < lines.length; i++) {
    const parsed = JSON.parse(lines[i]);
    const expected = expectedEvents[i];
    assert.deepEqual(Object.keys(parsed).sort(), expectedKeys(expected.type));
    if ("item" in parsed) {
      assert.deepEqual(Object.keys(parsed.item).sort(), ["id", "kind"]);
    }
    assert.deepEqual(parsed, expected);
  }
}

const steps = [
  // Round 1: initial user load, first use, suppressed repeats at boundary.
  { event: { type: "load", item: primarySkill, cause: "user" }, accept: true },
  { event: { type: "use", item: primarySkill }, accept: true },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "round-end" }, accept: true, boundary: true },

  // Round 2: repeats only.
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "round-end" }, accept: true, boundary: true },

  // Round 3: unload and automatic reload, ending with suppressed repeat.
  { event: { type: "unload", item: primarySkill }, accept: true },
  {
    event: { type: "load", item: primarySkill, cause: "automatic" },
    accept: true,
  },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "round-end" }, accept: true, boundary: true },

  // Round 4: repeat-heavy round including another item's first use.
  {
    event: { type: "load", item: secondaryTool, cause: "automatic" },
    accept: true,
  },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "use", item: secondaryTool }, accept: true },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "use", item: secondaryTool }, accept: false },
  { event: { type: "round-end" }, accept: true, boundary: true },

  // Round 5: repeats only.
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "use", item: secondaryTool }, accept: false },
  { event: { type: "round-end" }, accept: true, boundary: true },

  // Round 6: fresh user load, then unload/automatic reload and trailing repeats.
  { event: { type: "load", item: freshBelt, cause: "user" }, accept: true },
  { event: { type: "use", item: freshBelt }, accept: true },
  { event: { type: "unload", item: secondaryTool }, accept: true },
  {
    event: { type: "load", item: secondaryTool, cause: "automatic" },
    accept: true,
  },
  { event: { type: "use", item: secondaryTool }, accept: false },
  { event: { type: "use", item: freshBelt }, accept: false },
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "round-end" }, accept: true, boundary: true },

  // Round 7: trailing suppressed repeats followed by a fresh accepted unload.
  { event: { type: "use", item: primarySkill }, accept: false },
  { event: { type: "use", item: secondaryTool }, accept: false },
  { event: { type: "use", item: freshBelt }, accept: false },
  { event: { type: "unload", item: primarySkill }, accept: true },
];

const expectedSequence = [
  {
    type: "load",
    item: primarySkill,
    cause: "user",
    time: "2026-01-01T00:00:00.000Z",
    round: 1,
  },
  {
    type: "use",
    item: primarySkill,
    time: "2026-01-01T00:00:01.000Z",
    round: 1,
  },
  {
    type: "round-end",
    time: "2026-01-01T00:00:02.000Z",
    round: 1,
  },
  {
    type: "round-end",
    time: "2026-01-01T00:00:03.000Z",
    round: 2,
  },
  {
    type: "unload",
    item: primarySkill,
    time: "2026-01-01T00:00:04.000Z",
    round: 3,
  },
  {
    type: "load",
    item: primarySkill,
    cause: "automatic",
    time: "2026-01-01T00:00:05.000Z",
    round: 3,
  },
  {
    type: "round-end",
    time: "2026-01-01T00:00:06.000Z",
    round: 3,
  },
  {
    type: "load",
    item: secondaryTool,
    cause: "automatic",
    time: "2026-01-01T00:00:07.000Z",
    round: 4,
  },
  {
    type: "use",
    item: secondaryTool,
    time: "2026-01-01T00:00:08.000Z",
    round: 4,
  },
  {
    type: "round-end",
    time: "2026-01-01T00:00:09.000Z",
    round: 4,
  },
  {
    type: "round-end",
    time: "2026-01-01T00:00:10.000Z",
    round: 5,
  },
  {
    type: "load",
    item: freshBelt,
    cause: "user",
    time: "2026-01-01T00:00:11.000Z",
    round: 6,
  },
  {
    type: "use",
    item: freshBelt,
    time: "2026-01-01T00:00:12.000Z",
    round: 6,
  },
  {
    type: "unload",
    item: secondaryTool,
    time: "2026-01-01T00:00:13.000Z",
    round: 6,
  },
  {
    type: "load",
    item: secondaryTool,
    cause: "automatic",
    time: "2026-01-01T00:00:14.000Z",
    round: 6,
  },
  {
    type: "round-end",
    time: "2026-01-01T00:00:15.000Z",
    round: 6,
  },
  {
    type: "unload",
    item: primarySkill,
    time: "2026-01-01T00:00:16.000Z",
    round: 7,
  },
];

test("reopening around round boundaries after unrecorded repeats matches uninterrupted recording", async () => {
  const uninterruptedStore = memoryFiles();
  const reopenedStore = memoryFiles();
  const uninterruptedClock = createClock();
  const reopenedClock = createClock();

  const uninterrupted = await openLog(
    uninterruptedStore.api,
    uninterruptedClock.now,
  );
  let reopened = await openLog(reopenedStore.api, reopenedClock.now);

  const acceptedUninterrupted = [];
  const acceptedReopened = [];

  for (const step of steps) {
    if (step.boundary) {
      const beforeText = reopenedStore.files.get(filePath);
      const beforeAppends = reopenedStore.getAppendCount();
      reopened = await openLog(reopenedStore.api, reopenedClock.now);
      assert.equal(reopenedStore.files.get(filePath), beforeText);
      assert.equal(reopenedStore.getAppendCount(), beforeAppends);
      assert.deepEqual(reopened.list(), uninterrupted.list());
    }

    const appendsBeforeUninterrupted = uninterruptedStore.getAppendCount();
    const appendsBeforeReopened = reopenedStore.getAppendCount();
    const ticksBeforeUninterrupted = uninterruptedClock.ticks();
    const ticksBeforeReopened = reopenedClock.ticks();

    const resultUninterrupted = await uninterrupted.record(step.event);
    const resultReopened = await reopened.record(step.event);

    assert.deepEqual(resultReopened, resultUninterrupted);

    if (step.accept) {
      assert.notEqual(resultUninterrupted, null);
      assert.equal(
        uninterruptedStore.getAppendCount(),
        appendsBeforeUninterrupted + 1,
      );
      assert.equal(reopenedStore.getAppendCount(), appendsBeforeReopened + 1);
      assert.equal(uninterruptedClock.ticks(), ticksBeforeUninterrupted + 1);
      assert.equal(reopenedClock.ticks(), ticksBeforeReopened + 1);
      acceptedUninterrupted.push(resultUninterrupted);
      acceptedReopened.push(resultReopened);
    } else {
      assert.equal(resultUninterrupted, null);
      assert.equal(
        uninterruptedStore.getAppendCount(),
        appendsBeforeUninterrupted,
      );
      assert.equal(reopenedStore.getAppendCount(), appendsBeforeReopened);
      assert.equal(uninterruptedClock.ticks(), ticksBeforeUninterrupted);
      assert.equal(reopenedClock.ticks(), ticksBeforeReopened);
    }

    if (step.boundary) {
      const afterText = reopenedStore.files.get(filePath);
      const afterAppends = reopenedStore.getAppendCount();
      reopened = await openLog(reopenedStore.api, reopenedClock.now);
      assert.equal(reopenedStore.files.get(filePath), afterText);
      assert.equal(reopenedStore.getAppendCount(), afterAppends);
      assert.deepEqual(reopened.list(), uninterrupted.list());
    }
  }

  assert.deepEqual(acceptedUninterrupted, expectedSequence);
  assert.deepEqual(acceptedReopened, expectedSequence);
  assert.deepEqual(uninterrupted.list(), expectedSequence);
  assert.deepEqual(reopened.list(), expectedSequence);

  const uninterruptedRaw = uninterruptedStore.files.get(filePath);
  const reopenedRaw = reopenedStore.files.get(filePath);
  assert.equal(reopenedRaw, uninterruptedRaw);
  assertSerializedMetadataOnly(uninterruptedRaw, expectedSequence);
  assertSerializedMetadataOnly(reopenedRaw, expectedSequence);

  // Use of the item unloaded in round 7 is refused with no side effects.
  const rawBeforeRefusal = reopenedStore.files.get(filePath);
  const appendsBeforeRefusal = reopenedStore.getAppendCount();
  await assert.rejects(
    reopened.record({ type: "use", item: primarySkill }),
    /Cannot use an item that is not loaded/,
  );
  assert.equal(reopenedStore.files.get(filePath), rawBeforeRefusal);
  assert.equal(reopenedStore.getAppendCount(), appendsBeforeRefusal);
  assert.deepEqual(reopened.list(), expectedSequence);
});
