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
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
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
  const raw = await mkdtemp(join(tmpdir(), "save-project-round-boundary-"));
  const root = await realpath(raw);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const refs = Object.fromEntries(
  ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"].map((name) => [
    name,
    { kind: "skill", id: `skill:${name}` },
  ]),
);
const candidates = Object.entries(refs).map(([name, ref]) => ({
  ref,
  item: {
    kind: "skill",
    name: `${name}-skill`,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  },
}));

test("project memory shares asked sets while completed rounds stay in each session history", async () => {
  await withTempDir(async (root) => {
    const files = createDiskEventFiles();
    const memory = openSaveMemory(
      createDiskCacheFile(join(root, "project-memory.json")),
    );
    const presented = [];

    async function openSession(sessionId) {
      const events = await openSessionEvents({
        root: join(root, "event-histories"),
        sessionId,
        files,
        now: () => new Date("2026-12-30T12:00:00.000Z"),
      });
      const coordinator = createRoundSaveCoordinator({
        project: "/projects/shared",
        events,
        memory,
        beltItems: () => [],
        candidates: () => candidates,
        present(_question, items) {
          presented.push({ sessionId, items });
          return { choice: "not-now" };
        },
      });
      return { coordinator, events };
    }

    async function add(coordinator, names) {
      for (const name of names) {
        await coordinator.record({
          type: "load",
          item: refs[name],
          cause: "user",
        });
      }
    }

    const first = await openSession("first-session");
    const second = await openSession("second-session");
    await add(first.coordinator, ["alpha", "beta"]);
    await add(second.coordinator, ["gamma", "delta"]);
    await first.coordinator.record({ type: "round-end" });
    await second.coordinator.record({ type: "round-end" });
    assert.deepEqual(presented, []);

    // Only the first history reaches its second round and asks about its set.
    await first.coordinator.record({ type: "round-end" });
    assert.deepEqual(presented, [
      {
        sessionId: "first-session",
        items: [refs.alpha, refs.beta],
      },
    ]);

    // The second session switches to that already asked set before its own
    // second round, so shared project memory suppresses a duplicate question.
    for (const name of ["gamma", "delta"]) {
      await second.coordinator.record({ type: "unload", item: refs[name] });
    }
    await add(second.coordinator, ["alpha", "beta"]);
    await second.coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 1);

    // A different set remains eligible for its own question at its threshold.
    const third = await openSession("third-session");
    await add(third.coordinator, ["epsilon", "zeta"]);
    await third.coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 1);
    await third.coordinator.record({ type: "round-end" });
    assert.deepEqual(presented[1], {
      sessionId: "third-session",
      items: [refs.epsilon, refs.zeta],
    });

    // Project memory contains decisions, not another session's elapsed rounds.
    const fresh = await openSession("fresh-session");
    await add(fresh.coordinator, ["alpha", "beta"]);
    await fresh.coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 2);
    assert.equal(
      fresh.events.list().filter((event) => event.type === "round-end").length,
      1,
    );
  });
});
