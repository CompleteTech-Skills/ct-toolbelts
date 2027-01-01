import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  truncate,
} from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";

function createDiskFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, { encoding: "utf8", mode: 0o600 });
    },
    async truncate(path, byteLength) {
      await truncate(path, byteLength);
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
  };
}

test("rounds, first use, and reload causes follow append order across clock corrections", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "event-round-clock-corrections-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const files = createDiskFiles();
  const sessionId = "synthetic-clock-correction";
  const skill = { kind: "skill", id: "clock-test-skill" };
  const tool = { kind: "tool", id: "clock-test-tool" };
  const marker = "synthetic-conversation-content-must-not-be-written";
  const timestamps = [
    "2026-12-30T12:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
    "2026-12-30T11:59:00.000Z",
    "2026-12-30T11:59:00.000Z",
    "2026-12-30T12:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
    "2026-12-30T11:58:00.000Z",
  ];
  let clockIndex = 0;
  const now = () => new Date(timestamps[clockIndex++]);
  const open = () =>
    openSessionEvents({ root: resolve(root), sessionId, files, now });
  let writer = await open();
  let reader = await open();
  const expected = [];
  const rounds = () => createEventLogRoundSeek(expected);
  const check = async () => {
    const refreshed = await reader.refresh();
    assert.deepEqual(refreshed, expected);
    assert.deepEqual(reader.list(), expected);
    const seek = rounds();
    const completedRounds = expected.filter(
      (event) => event.type === "round-end",
    ).length;
    for (let round = 1; round <= 4; round++) {
      const found = seek.getRound(round);
      if (round <= completedRounds) {
        const events = expected.filter((event) => event.round === round);
        assert.deepEqual(found, { status: "completed", events });
      } else if (round === completedRounds + 1) {
        assert.deepEqual(found, {
          status: "unfinished",
          events: expected.filter((event) => event.round === round),
        });
      } else {
        assert.deepEqual(found, { status: "missing" });
      }
    }
    writer = await open();
    reader = await open();
    assert.deepEqual(reader.list(), expected);
  };
  const record = async (event, time, round) => {
    assert.equal(timestamps[clockIndex], time);
    const stored = await writer.record(event);
    assert.ok(stored);
    expected.push({ ...event, time, round });
    await check();
    return stored;
  };

  await record({ type: "load", item: skill, cause: "user" }, timestamps[0], 1);
  await record({ type: "use", item: skill }, timestamps[1], 1);
  const duplicateFirstUse = await writer.record({ type: "use", item: skill });
  assert.equal(duplicateFirstUse, null);
  assert.equal(clockIndex, 2, "a duplicate use does not consume a timestamp");
  await record({ type: "round-end" }, timestamps[2], 1);

  await record({ type: "unload", item: skill }, timestamps[3], 2);
  await record(
    { type: "load", item: tool, cause: "automatic" },
    timestamps[4],
    2,
  );
  // The clock moves backwards during this new item lifetime.
  await record({ type: "use", item: tool }, timestamps[5], 2);
  const duplicateReloadUse = await writer.record({ type: "use", item: tool });
  assert.equal(duplicateReloadUse, null);
  assert.equal(
    clockIndex,
    6,
    "duplicate use stays suppressed within its lifetime",
  );
  await record({ type: "round-end" }, timestamps[6], 2);

  await record({ type: "unload", item: tool }, timestamps[7], 3);
  // A user load after another reopen starts a fresh lifetime in the unfinished round.
  const userLoad = await writer.record({
    type: "load",
    item: tool,
    cause: "user",
  });
  assert.ok(userLoad);
  expected.push({
    type: "load",
    item: tool,
    cause: "user",
    time: timestamps[8],
    round: 3,
  });
  await check();
  await assert.rejects(
    writer.record({ type: "use", item: tool, text: marker }),
    /Invalid session event/u,
  );
  const diskPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const disk = await readFile(diskPath, "utf8");
  assert.doesNotMatch(disk, new RegExp(marker));
  assert.doesNotMatch(disk, /conversation/iu);
  assert.match(disk, /"cause":"automatic"/u);
  assert.match(disk, /"cause":"user"/u);
  assert.equal(clockIndex, timestamps.length);
});
