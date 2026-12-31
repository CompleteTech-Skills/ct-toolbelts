import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const candidates = [
  {
    ref: { kind: "skill", id: "skill:alpha" },
    item: {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: "a".repeat(40),
    },
  },
  {
    ref: { kind: "tool", id: "tool:check_links" },
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
    },
  },
  {
    ref: { kind: "skill", id: "skill:gamma" },
    item: {
      kind: "skill",
      name: "release-notes",
      repo: "github.com/example/skills",
      path: "skills/release-notes",
      commit: "b".repeat(40),
    },
  },
];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const cacheLocks = new Map();

function diskCacheFile(filePath) {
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
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp`;
      await writeFile(tempPath, text, "utf8");
      await rename(tempPath, filePath);
    },
    async withLock(operation) {
      let queue = cacheLocks.get(filePath) ?? Promise.resolve();
      const previous = queue;
      let release;
      queue = new Promise((resolve) => {
        release = resolve;
      });
      cacheLocks.set(filePath, queue);
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

async function createFixture(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "project-opt-out-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const baseEventFiles = nodeEventFiles();
  const eventFiles =
    process.platform === "win32"
      ? {
          ...baseEventFiles,
          mkdir: (directory) => mkdir(directory, { recursive: true }),
        }
      : baseEventFiles;
  const now = (() => {
    let second = 0;
    return () => new Date(Date.UTC(2026, 11, 30, 10, 0, second++));
  })();
  const openEvents = (sessionId) =>
    openSessionEvents({ root: eventsRoot, sessionId, files: eventFiles, now });
  const memory = () => openSaveMemory(diskCacheFile(memoryPath));
  return { root, openEvents, memory, memoryPath };
}

async function prepareRound(coordinator, items = candidates.slice(0, 2)) {
  for (const candidate of items) {
    await coordinator.record({
      type: "load",
      item: candidate.ref,
      cause: "user",
    });
  }
  await coordinator.record({ type: "round-end" });
}

test("opt-out during candidate preparation suppresses the stale claim and stays project-scoped", async (t) => {
  const fixture = await createFixture(t);
  const memA = fixture.memory();
  const memB = fixture.memory();
  const eventsA = await fixture.openEvents("session-alpha");
  const candidateEntered = deferred();
  const resumeCandidate = deferred();
  let presentedAlpha = 0;
  let writesAlpha = 0;
  const alpha = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: eventsA,
    memory: memA,
    beltItems: () => [],
    async candidates() {
      candidateEntered.resolve();
      await resumeCandidate.promise;
      return candidates;
    },
    present() {
      presentedAlpha++;
      return { choice: "save" };
    },
    async onAnswer() {
      writesAlpha++;
    },
  });

  // The second round-end invokes check and pauses after shouldAsk returned true.
  await prepareRound(alpha);
  const pendingCheck = alpha.record({ type: "round-end" });
  await candidateEntered.promise;
  await memB.optOut("/projects/alpha");
  resumeCandidate.resolve();
  await pendingCheck;

  assert.equal(presentedAlpha, 0);
  assert.equal(writesAlpha, 0);

  // A reopened handle sees the opt-out even for a changed item set.
  const reopenedMemory = fixture.memory();
  const reopenedEvents = await fixture.openEvents("session-alpha-reopen");
  let reopenedPresentations = 0;
  const reopened = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: reopenedEvents,
    memory: reopenedMemory,
    beltItems: () => [],
    candidates: () => candidates,
    present() {
      reopenedPresentations++;
    },
  });
  await prepareRound(reopened, [candidates[1], candidates[2]]);
  await reopened.record({ type: "round-end" });
  const reopenedOutcome = await reopened.check();
  assert.deepEqual(reopenedOutcome, { status: "skipped", reason: "opted-out" });
  assert.equal(reopenedPresentations, 0);

  // The same persisted opt-out does not suppress another project's question.
  const eventsBeta = await fixture.openEvents("session-beta");
  let betaPresentations = 0;
  const beta = createRoundSaveCoordinator({
    project: "/projects/beta",
    events: eventsBeta,
    memory: fixture.memory(),
    beltItems: () => [],
    candidates: () => candidates,
    present() {
      betaPresentations++;
      return { choice: "not-now" };
    },
  });
  await prepareRound(beta);
  await beta.record({ type: "round-end" });
  assert.equal(betaPresentations, 1);

  const stored = JSON.parse(await readFile(fixture.memoryPath, "utf8"));
  assert.equal(
    Object.values(stored.projects).filter((entry) => entry.optedOut).length,
    1,
  );
});
