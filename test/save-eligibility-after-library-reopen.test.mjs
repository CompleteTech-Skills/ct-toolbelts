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
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const beltText = [
  "format_version: 1",
  "name: fixture-belt",
  "version: 1.0.0",
  'description: "Fixture belt for reopen eligibility"',
  "category: testing-and-quality",
  "tasks:",
  '  - "exercise saved belt membership"',
  "items:",
  "  - kind: skill",
  "    name: belt-skill",
  "    repo: github.com/example/skills",
  "    path: skills/belt-skill",
  `    commit: ${"a".repeat(40)}`,
  "  - kind: tool",
  "    server: alpha-tools",
  "    package: npm:@example/alpha-tools@1.0.0",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"b".repeat(64)}`,
  "  - kind: tool",
  "    server: beta-tools",
  "    package: npm:@example/beta-tools@1.0.0",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"c".repeat(64)}`,
].join("\n");

function diskEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const current = await readFile(file);
      await writeFile(file, current.subarray(0, byteLength));
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

function diskCacheFile(file) {
  let lock = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, "utf8");
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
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

function fixedClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 10, 0, tick++));
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });
}

async function resolveBeltItems(library) {
  const listing = await library.list();
  const refs = [];
  for (const entry of listing.entries) {
    const parsed = readBelt(entry.text, "local");
    assert.equal(parsed.ok, true);
    for (const item of parsed.belt.items) {
      if (item.kind === "skill") {
        refs.push({ kind: "skill", id: `skill:${item.name}` });
      } else {
        for (const tool of item.tools) {
          refs.push({ kind: "tool", id: `tool:${item.server}/${tool.name}` });
        }
      }
    }
  }
  return refs;
}

function candidate(ref) {
  if (ref.kind === "skill") {
    return {
      ref,
      item: {
        kind: "skill",
        name: ref.id.slice("skill:".length),
        repo: "github.com/example/skills",
        path: `skills/${ref.id.slice("skill:".length)}`,
        commit: "d".repeat(40),
      },
    };
  }
  const [, server, name] = ref.id.match(/^tool:([^/]+)\/(.+)$/u) ?? [];
  return {
    ref,
    item: {
      kind: "tool",
      server,
      package: `npm:@example/${server}@1.0.0`,
      tools: [{ name, fingerprint: `sha256:${"e".repeat(64)}` }],
    },
  };
}

test("reopened project save timing resolves saved belt membership from the library", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "save-eligibility-reopen-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = path.join(root, "library");
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const files = diskEventFiles();
  const now = fixedClock();
  const openEvents = (sessionId) =>
    openSessionEvents({ root: eventsRoot, sessionId, files, now });
  const openMemory = () => openSaveMemory(diskCacheFile(memoryPath));
  const projectA = "project-after-library-reopen";
  const projectB = "unrelated-opted-out-project";
  const sessionId = "project-a-session";

  // A different library client saves the belt before this project is reopened.
  const fixtureClient = openLibrary(libraryRoot);
  assert.equal((await fixtureClient.put(beltText, "saved")).status, "stored");
  const projectLibrary = openLibrary(libraryRoot);
  const beltItems = await resolveBeltItems(projectLibrary);
  assert.deepEqual(beltItems, [
    { kind: "skill", id: "skill:belt-skill" },
    { kind: "tool", id: "tool:alpha-tools/lookup" },
    { kind: "tool", id: "tool:beta-tools/lookup" },
  ]);

  let events = await openEvents(sessionId);
  let memory = openMemory();
  const individualA = { kind: "skill", id: "skill:individual-a" };
  const individualB = { kind: "tool", id: "tool:personal-tools/lookup" };
  const alphaTool = { kind: "tool", id: "tool:alpha-tools/lookup" };
  const betaTool = { kind: "tool", id: "tool:beta-tools/lookup" };
  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project: projectA,
    events,
    memory,
    beltItems: () => resolveBeltItems(projectLibrary),
    candidates: () =>
      [individualA, individualB, alphaTool, betaTool].map(candidate),
    present(_question, eligibleItems) {
      presented.push(eligibleItems);
      return { choice: "not-now" };
    },
  });

  await coordinator.record({ type: "load", item: individualA, cause: "user" });
  await coordinator.record({ type: "load", item: alphaTool, cause: "user" });
  await coordinator.record({ type: "load", item: betaTool, cause: "user" });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });
  assert.deepEqual(presented, []);
  assert.deepEqual(
    (
      await memory.shouldAsk({
        project: projectA,
        events: events.list(),
        beltItems,
      })
    ).items,
    [individualA],
  );

  // Reopen the project after its belt-provided items were loaded. They remain
  // in recorded history, but membership from the library excludes them.
  events = await openEvents(sessionId);
  memory = openMemory();
  const reopenedCoordinator = createRoundSaveCoordinator({
    project: projectA,
    events,
    memory,
    beltItems: () => resolveBeltItems(projectLibrary),
    candidates: () =>
      [individualA, individualB, alphaTool, betaTool].map(candidate),
    present(_question, eligibleItems) {
      presented.push(eligibleItems);
      return { choice: "not-now" };
    },
  });
  await reopenedCoordinator.record({
    type: "load",
    item: individualB,
    cause: "user",
  });
  await reopenedCoordinator.record({ type: "round-end" });
  assert.deepEqual(presented, [[individualA, individualB]]);

  // The two same-named tools on different servers remain distinct identities;
  // neither leaks into the individual set as a false same-name match.
  const decision = await memory.shouldAsk({
    project: projectA,
    events: events.list(),
    beltItems: await resolveBeltItems(projectLibrary),
  });
  assert.deepEqual(decision.items, [individualA, individualB]);

  // An opt-out in another project is isolated, while this project's claimed
  // set remains claimed after a further project and memory reopen.
  await memory.optOut(projectB);
  events = await openEvents(sessionId);
  memory = openMemory();
  const afterSecondReopen = createRoundSaveCoordinator({
    project: projectA,
    events,
    memory,
    beltItems: () => resolveBeltItems(projectLibrary),
    candidates: () =>
      [individualA, individualB, alphaTool, betaTool].map(candidate),
    present(_question, eligibleItems) {
      presented.push(eligibleItems);
      return { choice: "not-now" };
    },
  });
  await afterSecondReopen.record({ type: "round-end" });
  assert.deepEqual(presented, [[individualA, individualB]]);
  assert.equal(
    (
      await memory.shouldAsk({
        project: projectB,
        events: events.list(),
        beltItems: await resolveBeltItems(projectLibrary),
      })
    ).reason,
    "opted-out",
  );
  assert.equal(
    (
      await memory.shouldAsk({
        project: projectA,
        events: events.list(),
        beltItems: await resolveBeltItems(projectLibrary),
      })
    ).reason,
    "already-asked",
  );
});
