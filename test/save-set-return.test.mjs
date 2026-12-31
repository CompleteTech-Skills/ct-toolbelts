import assert from "node:assert/strict";
import {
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

function createEventStore() {
  const events = [];
  let round = 1;
  let sequence = 0;
  return {
    async record(input) {
      sequence += 1;
      const stored = Object.freeze({
        ...input,
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, sequence)).toISOString(),
        round,
      });
      events.push(stored);
      if (input.type === "round-end") round += 1;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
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

const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "skill", id: "skill:beta" };
const gamma = { kind: "skill", id: "skill:gamma" };
const delta = { kind: "tool", id: "tool:delta" };
const refs = [alpha, beta, gamma, delta];
const candidates = refs.map((ref) => ({
  ref,
  item:
    ref.kind === "skill"
      ? {
          kind: "skill",
          name: ref.id.replace(/^[^:]+:/u, ""),
          repo: "github.com/example/skills",
          path: `items/${ref.id.replace(/^[^:]+:/u, "")}`,
          commit: "a".repeat(40),
        }
      : {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [{ name: "delta", fingerprint: `sha256:${"b".repeat(64)}` }],
        },
}));

test("asked item sets stay silent on return after save memory is reopened", async () => {
  const raw = await mkdtemp(join(tmpdir(), "save-set-return-"));
  const root = await realpath(raw);
  try {
    const memoryPath = join(root, "save-memory.json");
    let memory = openSaveMemory(createDiskCacheFile(memoryPath));
    const events = createEventStore();
    const presented = [];
    const project = "project-save-set-return";
    const coordinator = createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => [],
      candidates: () => candidates,
      present(_question, eligibleItems) {
        presented.push(eligibleItems.map((item) => ({ ...item })));
        return { choice: "not-now" };
      },
    });
    const record = (type, item) =>
      coordinator.record(
        type === "load"
          ? { type, item, cause: "user" }
          : type === "unload"
            ? { type, item }
            : { type },
      );

    await record("load", alpha);
    await record("load", beta);
    await record("round-end");
    assert.deepEqual(presented, []);
    await record("round-end");
    assert.deepEqual(presented, [[alpha, beta]]);

    await record("unload", beta);
    await record("load", gamma);
    await record("round-end");
    assert.deepEqual(presented, [
      [alpha, beta],
      [alpha, gamma],
    ]);

    memory = openSaveMemory(createDiskCacheFile(memoryPath));
    const reopenedCoordinator = createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => [],
      candidates: () => candidates,
      present(_question, eligibleItems) {
        presented.push(eligibleItems.map((item) => ({ ...item })));
        return { choice: "not-now" };
      },
    });
    const reopenRecord = (type, item) =>
      reopenedCoordinator.record(
        type === "load"
          ? { type, item, cause: "user" }
          : type === "unload"
            ? { type, item }
            : { type },
      );

    // Restore the first set in reverse load order and confirm it stays silent.
    await reopenRecord("unload", gamma);
    await reopenRecord("unload", alpha);
    await reopenRecord("load", beta);
    await reopenRecord("load", alpha);
    await reopenRecord("round-end");
    assert.deepEqual(presented, [
      [alpha, beta],
      [alpha, gamma],
    ]);

    // Return to the second set after another memory reopen; it stays silent too.
    memory = openSaveMemory(createDiskCacheFile(memoryPath));
    const secondReopenCoordinator = createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => [],
      candidates: () => candidates,
      present(_question, eligibleItems) {
        presented.push(eligibleItems.map((item) => ({ ...item })));
        return { choice: "not-now" };
      },
    });
    await secondReopenCoordinator.record({ type: "unload", item: beta });
    await secondReopenCoordinator.record({ type: "unload", item: alpha });
    await secondReopenCoordinator.record({
      type: "load",
      item: alpha,
      cause: "user",
    });
    await secondReopenCoordinator.record({
      type: "load",
      item: gamma,
      cause: "user",
    });
    await secondReopenCoordinator.record({ type: "round-end" });
    assert.deepEqual(presented, [
      [alpha, beta],
      [alpha, gamma],
    ]);

    // A third, genuinely different set still qualifies.
    await secondReopenCoordinator.record({
      type: "load",
      item: delta,
      cause: "user",
    });
    await secondReopenCoordinator.record({ type: "round-end" });
    assert.deepEqual(presented, [
      [alpha, beta],
      [alpha, gamma],
      [alpha, gamma, delta],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
