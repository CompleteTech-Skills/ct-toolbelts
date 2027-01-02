import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { addedItems } from "../packages/core/src/save-question-timing.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const first = { kind: "skill", id: "synthetic-branch-first" };
const second = { kind: "tool", id: "synthetic-branch-second" };
const initial = { kind: "skill", id: "synthetic-prefix-item" };
const sessionId = "synthetic-identical-prefix";

function eventFiles() {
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

function reminderFile() {
  let contents = writeStarState({ ...newStarState, uses: 4 });
  let locked = Promise.resolve();
  return {
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
    async withLock(action) {
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
    state() {
      return readStarState(contents);
    },
  };
}

function eventPath(root) {
  const digest = createHash("sha256").update(sessionId).digest("hex");
  return join(root, `${digest}.jsonl`);
}

function summarize(events) {
  return events.map(({ type, item, cause, round }) => [
    type,
    item?.id ?? null,
    cause ?? null,
    round,
  ]);
}

function candidateIds(events) {
  return addedItems(events, []).map(({ id }) => id);
}

test("identical completed prefixes branch independently for save candidates and command reminders", async (t) => {
  const raw = await mkdtemp(join(tmpdir(), "event-history-branch-consumers-"));
  const root = await realpath(raw);
  t.after(async () => rm(root, { recursive: true, force: true }));

  const time = "2026-12-30T12:00:00.000Z";
  const now = () => new Date(time);
  const sourceRoot = join(root, "fixture");
  const fixture = await openSessionEvents({
    root: sourceRoot,
    sessionId,
    files: eventFiles(),
    now,
  });
  const prefixLoad = await fixture.record({
    type: "load",
    item: initial,
    cause: "user",
  });
  const prefixEnd = await fixture.record({ type: "round-end" });
  assert.deepEqual([prefixLoad?.round, prefixEnd?.round], [1, 1]);

  const fixturePath = eventPath(sourceRoot);
  const fixtureBytes = await readFile(fixturePath);
  const branches = {};
  for (const name of ["user", "automatic"]) {
    const branchRoot = join(root, name);
    await mkdir(branchRoot, { recursive: true });
    await copyFile(fixturePath, eventPath(branchRoot));
    assert.deepEqual(await readFile(eventPath(branchRoot)), fixtureBytes);
    const files = eventFiles();
    const events = await openSessionEvents({
      root: branchRoot,
      sessionId,
      files,
      now,
    });
    const memory = reminderFile();
    branches[name] = {
      root: branchRoot,
      files,
      events,
      memory,
      counter: openCommandReminderCount(memory),
      batches: [],
    };
  }

  assert.deepEqual(summarize(branches.user.events.list()), [
    ["load", initial.id, "user", 1],
    ["round-end", null, null, 1],
  ]);
  assert.deepEqual(
    summarize(branches.automatic.events.list()),
    summarize(branches.user.events.list()),
  );

  for (const [name, branch] of Object.entries(branches)) {
    const cause = name === "user" ? "user" : "automatic";
    const loadBatch = [];
    for (const item of [first, second]) {
      const recorded = await branch.events.record({
        type: "load",
        item,
        cause,
      });
      assert.ok(recorded);
      loadBatch.push(recorded);
    }
    branch.batches.push(loadBatch);
    const loadResult = await branch.counter.recordCommandBatch(loadBatch);
    assert.equal(
      loadBatch.length,
      2,
      "two event records belong to one load command",
    );
    assert.equal(loadResult.counted, name === "user");
    assert.equal(loadResult.state.uses, name === "user" ? 5 : 4);

    const useBatch = [await branch.events.record({ type: "use", item: first })];
    assert.ok(useBatch[0]);
    branch.batches.push(useBatch);
    const useResult = await branch.counter.recordCommandBatch(useBatch);
    assert.equal(useResult.counted, false);
    assert.equal(useResult.state.uses, name === "user" ? 5 : 4);

    const endBatch = [await branch.events.record({ type: "round-end" })];
    assert.ok(endBatch[0]);
    branch.batches.push(endBatch);
    const endResult = await branch.counter.recordCommandBatch(endBatch);
    assert.equal(endResult.counted, false);
    assert.equal(endResult.state.uses, name === "user" ? 5 : 4);
  }

  assert.deepEqual(candidateIds(branches.user.events.list()), [
    first.id,
    initial.id,
    second.id,
  ]);
  assert.deepEqual(candidateIds(branches.automatic.events.list()), [
    initial.id,
  ]);

  const reopened = {};
  for (const [name, branch] of Object.entries(branches)) {
    const events = await openSessionEvents({
      root: branch.root,
      sessionId,
      files: branch.files,
      now,
    });
    reopened[name] = events;
    assert.deepEqual(events.list(), [
      { type: "load", item: initial, cause: "user", time, round: 1 },
      { type: "round-end", time, round: 1 },
      { type: "load", item: first, cause: name, time, round: 2 },
      { type: "load", item: second, cause: name, time, round: 2 },
      { type: "use", item: first, time, round: 2 },
      { type: "round-end", time, round: 2 },
    ]);
    assert.deepEqual(
      candidateIds(events.list()),
      candidateIds(branch.events.list()),
    );
    assert.equal(branch.memory.state().uses, name === "user" ? 5 : 4);
    assert.deepEqual(
      branch.batches.map((batch) => batch.length),
      [2, 1, 1],
    );
  }
  assert.deepEqual(candidateIds(reopened.user.list()), [
    first.id,
    initial.id,
    second.id,
  ]);
  assert.deepEqual(candidateIds(reopened.automatic.list()), [initial.id]);
});
