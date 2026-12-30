import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { subscribeRoundSave } from "../packages/adapters/src/round-save-subscription.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createDiskEventFiles() {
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
      const current = await readFile(path);
      await writeFile(path, current.subarray(0, byteLength));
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

function createDiskCacheFile(filePath) {
  let lock = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, text, "utf8");
    },
    async withLock(operation) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

async function withTempDir(run) {
  const raw = await mkdtemp(join(tmpdir(), "save-threshold-replay-"));
  const root = await realpath(raw);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const candidates = ["alpha", "beta", "gamma"].map((name) => ({
  ref: { kind: "skill", id: `skill:${name}` },
  item: {
    kind: "skill",
    name: `${name}-skill`,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  },
}));

async function openRun(root, sessionId, project, afterRounds, presented) {
  const events = await openSessionEvents({
    root: join(root, "events"),
    sessionId,
    files: createDiskEventFiles(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const adapter = {
    rounds: {
      supported: true,
      use() {
        return () => {};
      },
    },
  };
  const subscription = subscribeRoundSave({
    adapter,
    sessionId,
    project,
    events,
    memory: openSaveMemory(createDiskCacheFile(join(root, "save-memory.json"))),
    afterRounds,
    beltItems: () => [],
    candidates: () => candidates,
    present(question, items) {
      presented.push({ question, items });
      return { choice: "not-now" };
    },
  });
  return {
    events,
    coordinator: subscription.coordinator,
    dispose: subscription.dispose,
  };
}

test("replays persisted rounds at configurable save thresholds", async (t) => {
  for (const threshold of [1, 2, 4]) {
    await t.test(`threshold ${threshold}`, async () => {
      await withTempDir(async (root) => {
        const sessionId = `session-${threshold}`;
        const project = `project-${threshold}`;
        const presented = [];
        const run = await openRun(
          root,
          sessionId,
          project,
          threshold,
          presented,
        );

        await run.coordinator.record({
          type: "load",
          item: { kind: "skill", id: "skill:alpha" },
          cause: "user",
        });
        await run.coordinator.record({
          type: "load",
          item: { kind: "skill", id: "skill:alpha" },
          cause: "automatic",
        });
        // Complete a round while only one user-added item is present.
        await run.coordinator.record({ type: "round-end" });
        assert.equal(presented.length, 0);

        await run.coordinator.record({
          type: "load",
          item: { kind: "skill", id: "skill:beta" },
          cause: "user",
        });
        await run.coordinator.record({
          type: "use",
          item: { kind: "skill", id: "skill:alpha" },
        });
        await run.coordinator.record({
          type: "use",
          item: { kind: "skill", id: "skill:beta" },
        });
        assert.equal(
          run.events.list().filter((event) => event.type === "use").length,
          2,
        );
        if (threshold === 1) {
          await run.coordinator.check();
          assert.equal(presented.length, 1);
        } else {
          for (let completed = 2; completed <= threshold; completed += 1) {
            await run.coordinator.record({ type: "round-end" });
            assert.equal(presented.length, completed === threshold ? 1 : 0);
          }
        }
        assert.equal(presented.length, 1);
        assert.deepEqual(presented[0].items, [
          { kind: "skill", id: "skill:alpha" },
          { kind: "skill", id: "skill:beta" },
        ]);

        const changedThreshold = threshold === 4 ? 2 : 4;
        await run.dispose();
        const reopened = await openRun(
          root,
          sessionId,
          project,
          changedThreshold,
          presented,
        );
        const roundsAtReopen = reopened.events
          .list()
          .filter((event) => event.type === "round-end").length;
        const remembered = await reopened.coordinator.check();
        assert.deepEqual(remembered, {
          status: "skipped",
          reason:
            changedThreshold > roundsAtReopen ? "too-early" : "already-asked",
        });
        assert.equal(presented.length, 1);

        await reopened.coordinator.record({
          type: "load",
          item: { kind: "skill", id: "skill:gamma" },
          cause: "user",
        });
        const roundsAfterNewItem = reopened.events
          .list()
          .filter((event) => event.type === "round-end").length;
        if (changedThreshold > roundsAfterNewItem) {
          const early = await reopened.coordinator.check();
          assert.deepEqual(early, { status: "skipped", reason: "too-early" });
          await reopened.coordinator.record({
            type: "unload",
            item: { kind: "skill", id: "skill:gamma" },
          });
          while (
            reopened.events.list().filter((event) => event.type === "round-end")
              .length < changedThreshold
          ) {
            await reopened.coordinator.record({ type: "round-end" });
          }
          const rememberedAtThreshold = await reopened.coordinator.check();
          assert.deepEqual(rememberedAtThreshold, {
            status: "skipped",
            reason: "already-asked",
          });
          await reopened.coordinator.record({
            type: "load",
            item: { kind: "skill", id: "skill:gamma" },
            cause: "user",
          });
        }
        await reopened.coordinator.check();
        assert.equal(presented.length, 2);
        assert.deepEqual(presented[1].items, [
          { kind: "skill", id: "skill:alpha" },
          { kind: "skill", id: "skill:beta" },
          { kind: "skill", id: "skill:gamma" },
        ]);
        await reopened.dispose();
      });
    });
  }
});
