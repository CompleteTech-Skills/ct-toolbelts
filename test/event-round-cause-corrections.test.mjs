import test from "node:test";
import assert from "node:assert/strict";
import { addedItems } from "../packages/core/src/save-question-timing.ts";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  newStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const item = { kind: "skill", id: "synthetic-round-cause-item" };
const time = "2026-12-30T12:00:00.000Z";

function memoryEventFiles() {
  const contents = new Map();
  const locks = new Map();

  return {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      contents.set(path, `${contents.get(path) ?? ""}${text}`);
    },
    async truncate(path, byteLength) {
      const text = contents.get(path) ?? "";
      contents.set(
        path,
        Buffer.from(text, "utf8").subarray(0, byteLength).toString(),
      );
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

function memoryStarFile() {
  let contents = writeStarState(newStarState);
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
  };
}

function candidateIds(events) {
  return addedItems(events, []).map(({ id }) => id);
}

async function replay(sessionId, reopenAfterUnload) {
  const files = memoryEventFiles();
  const root = "/synthetic/event-round-cause";
  const reminders = openCommandReminderCount(memoryStarFile());
  const now = () => new Date(time);
  let events = await openSessionEvents({ root, sessionId, files, now });
  const history = [];

  async function command(event) {
    const recorded = await events.record(event);
    assert.ok(recorded);
    const result = await reminders.recordCommandBatch([recorded]);
    history.push(recorded);
    return result;
  }

  async function checkCandidates(expected) {
    assert.deepEqual(candidateIds(events.list()), expected);
  }

  assert.equal(
    (await command({ type: "load", item, cause: "automatic" })).counted,
    false,
  );
  await checkCandidates([]);

  await command({ type: "use", item });
  await command({ type: "unload", item });
  await checkCandidates([]);

  if (reopenAfterUnload) {
    events = await openSessionEvents({ root, sessionId, files, now });
    assert.deepEqual(events.list(), history);
  }

  assert.equal(
    (await command({ type: "load", item, cause: "user" })).counted,
    true,
  );
  await checkCandidates([item.id]);
  await command({ type: "round-end" });

  assert.equal(
    (await command({ type: "load", item, cause: "user" })).counted,
    true,
  );
  await checkCandidates([item.id]);
  await command({ type: "unload", item });
  await checkCandidates([]);
  assert.equal(
    (await command({ type: "load", item, cause: "automatic" })).counted,
    false,
  );
  await checkCandidates([]);
  await command({ type: "round-end" });

  return {
    history,
    finalEvents: events.list(),
    reminderState: await reminders.read(),
  };
}

test("alternating load causes preserve command counts and current save eligibility after reopen", async () => {
  const uninterrupted = await replay("synthetic-uninterrupted", false);
  const reopened = await replay("synthetic-reopened", true);

  const summarize = (events) =>
    events.map((event) => [
      event.type,
      event.item?.id ?? null,
      event.cause ?? null,
      event.round,
    ]);
  assert.deepEqual(
    summarize(reopened.finalEvents),
    summarize(uninterrupted.finalEvents),
  );
  assert.deepEqual(reopened.history, reopened.finalEvents);
  assert.deepEqual(uninterrupted.history, uninterrupted.finalEvents);
  assert.deepEqual(reopened.reminderState, {
    ...newStarState,
    uses: 2,
  });
  assert.deepEqual(uninterrupted.reminderState, reopened.reminderState);
  assert.deepEqual(candidateIds(reopened.finalEvents), []);
});
