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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import {
  createRoundSaveCoordinator,
  SAVE_QUESTION_NOT_DISPLAYED,
} from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "skill", id: "skill:beta" };
const removed = { kind: "skill", id: "skill:removed" };
const refs = [alpha, beta, removed];
const candidates = refs.map((ref) => ({
  ref,
  item: {
    kind: "skill",
    name: ref.id.slice("skill:".length),
    repo: "github.com/example/skills",
    path: `skills/${ref.id.slice("skill:".length)}`,
    commit: "a".repeat(40),
  },
}));

async function fixture(t, project) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "save-checkpoint-rebuild-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const locks = new Map();
  const files = {
    mkdir: (path) => mkdir(path, { recursive: true }),
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    append: (path, text) => appendFile(path, text, "utf8"),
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
  let time = 0;
  const openEvents = (sessionId) =>
    openSessionEvents({
      root: join(root, "events"),
      sessionId,
      files,
      now: () => new Date(Date.UTC(2026, 11, 31, 12, 0, time++)),
    });
  const memory = openSaveMemory(nodeCacheFile(join(root, "save-memory.json")));
  const makeCoordinator = (events, present) =>
    createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => [],
      candidates: () => candidates,
      present,
    });
  return { root, openEvents, makeCoordinator };
}

async function makeHistory(coordinator) {
  for (const item of refs)
    await coordinator.record({ type: "load", item, cause: "user" });
  await coordinator.record({ type: "use", item: alpha });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "unload", item: removed });
  await coordinator.record({ type: "load", item: removed, cause: "automatic" });
  await coordinator.record({ type: "round-end" });
}

async function replaceUseHistory(
  root,
  sessionId,
  events,
  checkpoint,
  replacement,
) {
  const file = join(
    root,
    "events",
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  await writeFile(
    file,
    `${replacement.map((event) => JSON.stringify(event)).join("\n")}\n`,
  );
  return catchUpSessionEvents({ events, checkpoint });
}

test("checkpoint rebuild retries only an undisplayed save question", async (t) => {
  await t.test(
    "not displayed retries once for the rebuilt eligible set",
    async (t) => {
      const fx = await fixture(t, "retry-project");
      const sessionId = "not-displayed";
      const events = await fx.openEvents(sessionId);
      const presentations = [];
      const questions = [];
      const coordinator = fx.makeCoordinator(events, (question, eligible) => {
        questions.push(question);
        presentations.push({
          eligible: eligible.map(({ id }) => id),
          checked: question.items
            .filter(({ checked }) => checked)
            .map(({ ref }) => ref.id),
        });
        return presentations.length === 1
          ? SAVE_QUESTION_NOT_DISPLAYED
          : { choice: "not-now" };
      });

      for (const item of refs)
        await coordinator.record({ type: "load", item, cause: "user" });
      await coordinator.record({ type: "use", item: alpha });
      await coordinator.record({ type: "round-end" });
      await coordinator.record({ type: "unload", item: removed });
      await coordinator.record({
        type: "load",
        item: removed,
        cause: "automatic",
      });
      const outcome = await coordinator.record({ type: "round-end" });
      assert.equal(outcome?.type, "round-end");
      assert.deepEqual(presentations, [
        { eligible: [alpha.id, beta.id], checked: [alpha.id] },
      ]);

      const checkpoint = events.list();
      const replacement = checkpoint.map((event) =>
        event.type === "use" ? { ...event, item: beta } : event,
      );
      const caughtUp = await replaceUseHistory(
        fx.root,
        sessionId,
        events,
        checkpoint,
        replacement,
      );
      assert.equal(caughtUp.rebuildRequired, true);
      assert.deepEqual(caughtUp.newEvents, []);
      assert.deepEqual(caughtUp.checkpoint, replacement);

      // The original coordinator retains the fact that its first prompt was not shown.
      assert.deepEqual(await coordinator.check(), {
        status: "presented",
        items: [alpha, beta],
        optedOut: false,
      });
      // Retry deliberately reuses the original question and its alpha tick,
      // even though the rebuilt history now records beta as used.
      assert.equal(questions[0], questions[1]);
      assert.deepEqual(presentations, [
        { eligible: [alpha.id, beta.id], checked: [alpha.id] },
        { eligible: [alpha.id, beta.id], checked: [alpha.id] },
      ]);
    },
  );

  await t.test(
    "a displayed prompt remains claimed after checkpoint rebuild",
    async (t) => {
      const fx = await fixture(t, "claimed-project");
      const sessionId = "claimed";
      const events = await fx.openEvents(sessionId);
      const calls = [];
      const coordinator = fx.makeCoordinator(events, (_question, eligible) => {
        calls.push(eligible.map(({ id }) => id));
        return { choice: "not-now" };
      });
      await makeHistory(coordinator);
      assert.deepEqual(calls, [[alpha.id, beta.id]]);

      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      assert.deepEqual(calls, [[alpha.id, beta.id]]);

      const checkpoint = events.list();
      const replacement = checkpoint.map((event) =>
        event.type === "use" ? { ...event, item: beta } : event,
      );
      const caughtUp = await replaceUseHistory(
        fx.root,
        sessionId,
        events,
        checkpoint,
        replacement,
      );
      assert.equal(caughtUp.rebuildRequired, true);

      const rebuiltCoordinator = fx.makeCoordinator(
        events,
        (_question, eligible) => {
          calls.push(eligible.map(({ id }) => id));
          return { choice: "not-now" };
        },
      );
      assert.deepEqual(await rebuiltCoordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      assert.deepEqual(calls, [[alpha.id, beta.id]]);
    },
  );

  await t.test(
    "a displayed prompt stays claimed and opt-out suppresses a later distinct set",
    async (t) => {
      const fx = await fixture(t, "displayed-project");
      const sessionId = "displayed";
      const events = await fx.openEvents(sessionId);
      const calls = [];
      const coordinator = fx.makeCoordinator(events, (_question, eligible) => {
        calls.push(eligible.map(({ id }) => id));
        return { choice: "never-in-project" };
      });
      await makeHistory(coordinator);
      assert.deepEqual(calls, [[alpha.id, beta.id]]);
      const checkpoint = events.list();
      const replacement = checkpoint.map((event) =>
        event.type === "use" ? { ...event, item: beta } : event,
      );
      const caughtUp = await replaceUseHistory(
        fx.root,
        sessionId,
        events,
        checkpoint,
        replacement,
      );
      assert.equal(caughtUp.rebuildRequired, true);

      const rebuiltCoordinator = fx.makeCoordinator(
        events,
        (_question, eligible) => {
          calls.push(eligible.map(({ id }) => id));
          return { choice: "not-now" };
        },
      );
      assert.deepEqual(await rebuiltCoordinator.check(), {
        status: "skipped",
        reason: "opted-out",
      });
      assert.deepEqual(calls, [[alpha.id, beta.id]]);

      await rebuiltCoordinator.record({ type: "unload", item: removed });
      await rebuiltCoordinator.record({ type: "unload", item: beta });
      await rebuiltCoordinator.record({
        type: "load",
        item: removed,
        cause: "user",
      });
      await rebuiltCoordinator.record({ type: "round-end" });
      assert.deepEqual(calls, [[alpha.id, beta.id]]);
      assert.deepEqual(await rebuiltCoordinator.check(), {
        status: "skipped",
        reason: "opted-out",
      });
    },
  );
});
