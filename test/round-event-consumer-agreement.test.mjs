import test from "node:test";
import assert from "node:assert/strict";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { addedItems } from "../packages/core/src/save-question-timing.ts";
import {
  countCommand,
  newStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createEventFiles() {
  const contents = new Map();
  const locks = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      contents.set(path, (contents.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      contents.set(
        path,
        Buffer.from(contents.get(path) ?? "")
          .subarray(0, byteLength)
          .toString(),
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
    serialized() {
      return [...contents.values()].join("");
    },
  };
}

function commandRecorder(events) {
  const recorder = createCommandEventRecorder(events);
  return (outcome) => recorder.recordOutcome(outcome);
}

test("save and reminder consumers agree on recorded round history", async () => {
  const files = createEventFiles();
  let nowMs = Date.parse("2026-12-30T12:00:00.000Z");
  const options = {
    root: "/isolated/session-events",
    sessionId: "synthetic-session",
    files,
    now: () => new Date(nowMs++),
  };
  const events = await openSessionEvents(options);
  const record = commandRecorder(events);
  const batches = [];

  batches.push(
    await record({
      command: "load",
      status: "loaded",
      name: "starter",
      cause: "user",
      isBelt: true,
      items: [
        { kind: "skill", name: "belt-skill" },
        { kind: "tool", server: "belt-server", name: "search" },
      ],
      conversation: "PRIVATE_FIXTURE_CONVERSATION_TEXT",
    }),
  );
  batches.push(
    await record({
      command: "load",
      status: "loaded",
      name: "pinned-tools",
      cause: "automatic",
      items: [{ kind: "skill", name: "automatic-skill" }],
      output: "PRIVATE_FIXTURE_CONVERSATION_TEXT",
    }),
  );
  batches.push(
    await record({
      command: "load",
      status: "loaded",
      name: "personal-skill",
      cause: "user",
      items: [{ kind: "skill", name: "personal-skill" }],
    }),
  );
  batches.push(
    await record({
      command: "load",
      status: "loaded",
      name: "personal-tool",
      cause: "user",
      items: [{ kind: "tool", server: "personal", name: "format" }],
    }),
  );
  batches.push([await events.record({ type: "round-end" })]);
  batches.push(
    await record({
      command: "read_skill",
      status: "ok",
      name: "belt-skill",
      instructions: "PRIVATE_FIXTURE_CONVERSATION_TEXT",
    }),
  );
  batches.push(
    await record({
      command: "run_tool",
      status: "ok",
      server: "personal",
      name: "format",
      args: "PRIVATE_FIXTURE_CONVERSATION_TEXT",
    }),
  );
  batches.push([await events.record({ type: "round-end" })]);
  batches.push(
    await record({
      command: "unload",
      status: "unloaded",
      removed: [{ kind: "tool", server: "personal", name: "format" }],
    }),
  );

  let reminderState = { ...newStarState };
  const counted = [];
  for (const batch of batches) {
    const result = countCommand(reminderState, batch);
    reminderState = result.state;
    counted.push(result.counted);
  }
  assert.deepEqual(counted, [
    true,
    false,
    true,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
  assert.equal(reminderState.uses, 3);

  const history = events.list();
  const beltItems = [
    { kind: "skill", id: "skill:belt-skill" },
    { kind: "tool", id: "tool:belt-server/search" },
  ];
  const expectedAdded = [{ kind: "skill", id: "skill:personal-skill" }];
  assert.deepEqual(addedItems(history, beltItems), expectedAdded);

  const serialized = files.serialized();
  assert.equal(serialized.includes("PRIVATE_FIXTURE_CONVERSATION_TEXT"), false);
  assert.equal(serialized.includes("conversation"), false);
  assert.equal(serialized.includes("instructions"), false);
  assert.equal(serialized.includes("args"), false);

  const reopened = await openSessionEvents(options);
  assert.deepEqual(reopened.list(), history);
  assert.deepEqual(addedItems(reopened.list(), beltItems), expectedAdded);
  assert.deepEqual(
    reopened
      .list()
      .filter((event) => event.type === "round-end")
      .map((event) => event.round),
    [1, 2],
  );
  assert.equal(
    reminderState.uses,
    3,
    "reopening the log does not count commands again",
  );
});
