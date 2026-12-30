import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../../packages/core/src/belt-library.ts";
import { readBelt } from "../../packages/core/src/belt-reader.ts";
import { openSaveMemory } from "../../packages/core/src/save-question-timing.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../../packages/core/src/save-question.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../../packages/core/src/session-events.ts";
import { sampleBelt, tempDir } from "./samples.mjs";

const FIXED_TIME = "2026-12-30T10:00:00.000Z";

function fixedClock(startIso = FIXED_TIME) {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

function eventFilesForPlatform() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  // nodeEventFiles().mkdir refuses Windows because POSIX mode bits cannot be
  // verified there; reuse the real file and lock methods after creating dir.
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

function createDiskCacheFile(filePath, writes = []) {
  return {
    async read() {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp`;
      await writeFile(tempPath, text, "utf8");
      await rename(tempPath, filePath);
      writes.push({ target: filePath, text });
    },
  };
}

async function sampleCandidates() {
  const belt = await sampleBelt();
  const [alpha, beta, docsTool] = belt.items;
  return [
    { ref: { kind: "skill", id: alpha.name }, item: alpha },
    { ref: { kind: "skill", id: beta.name }, item: beta },
    { ref: { kind: "tool", id: docsTool.server }, item: docsTool },
  ];
}

async function openHarness(t, options = {}) {
  const root = await tempDir(t);
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const libraryRoot = path.join(root, "belts");
  const sessionId = options.sessionId ?? "release-check-04";
  const now = fixedClock();
  const eventFiles = eventFilesForPlatform();
  const memoryWrites = [];
  const beltWrites = [];

  const session = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFiles,
    now,
  });
  const memory = openSaveMemory(createDiskCacheFile(memoryPath, memoryWrites));
  const library = openBeltLibrary({
    root: libraryRoot,
    read: (text) => readBelt(text, "local"),
    now,
  });

  async function recordingPut(text, origin) {
    beltWrites.push({ text, origin });
    return library.put(text, origin);
  }

  async function reopen() {
    const nextSession = await openSessionEvents({
      root: eventsRoot,
      sessionId,
      files: eventFiles,
      now,
    });
    const nextMemory = openSaveMemory(
      createDiskCacheFile(memoryPath, memoryWrites),
    );
    return { session: nextSession, memory: nextMemory };
  }

  return {
    root,
    eventsRoot,
    memoryPath,
    libraryRoot,
    session,
    memory,
    library,
    memoryWrites,
    beltWrites,
    recordingPut,
    reopen,
  };
}

test("asks after several items and two finished rounds", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const project = path.join(harness.root, "project-alpha");

  await harness.session.record({
    type: "load",
    item: candidates[0].ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: candidates[2].ref,
    cause: "user",
  });

  // Zero finished rounds.
  const beforeRound = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(beforeRound.ask, false);
  assert.equal(beforeRound.reason, "too-early");

  // One finished round is still too early.
  await harness.session.record({ type: "round-end" });
  const afterOneRound = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(afterOneRound.ask, false);
  assert.equal(afterOneRound.reason, "too-early");

  // Second finished round triggers the question.
  await harness.session.record({ type: "round-end" });
  const afterTwoRounds = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(afterTwoRounds.ask, true);
  assert.equal(afterTwoRounds.reason, "ask");
  assert.deepEqual(afterTwoRounds.items, [
    candidates[0].ref,
    candidates[2].ref,
  ]);
  assert.equal(harness.beltWrites.length, 0);
});

test("asks only once", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const project = path.join(harness.root, "project-once");

  await harness.session.record({
    type: "load",
    item: candidates[0].ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: candidates[1].ref,
    cause: "user",
  });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const first = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(first.ask, true);
  await harness.memory.markAsked(project, first.items);
  assert.equal(harness.memoryWrites.length, 1);

  // Later rounds do not ask again.
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });
  const laterRound = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(laterRound.ask, false);
  assert.equal(laterRound.reason, "already-asked");

  // A restart reading the same event file and memory file does not ask again.
  const restarted = await harness.reopen();
  const afterRestart = await restarted.memory.shouldAsk({
    project,
    events: restarted.session.list(),
    beltItems: [],
  });
  assert.equal(afterRestart.ask, false);
  assert.equal(afterRestart.reason, "already-asked");
  assert.equal(harness.beltWrites.length, 0);
});

test("a single item does not ask", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const project = path.join(harness.root, "project-single");

  await harness.session.record({
    type: "load",
    item: candidates[0].ref,
    cause: "user",
  });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const decision = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(decision.ask, false);
  assert.equal(decision.reason, "too-few");
  assert.deepEqual(decision.items, [candidates[0].ref]);
});

test("an automatic load does not count as adding", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const project = path.join(harness.root, "project-auto");

  await harness.session.record({
    type: "load",
    item: candidates[0].ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: candidates[1].ref,
    cause: "automatic",
  });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const mixed = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(mixed.ask, false);
  assert.equal(mixed.reason, "too-few");
  assert.deepEqual(mixed.items, [candidates[0].ref]);

  await harness.session.record({
    type: "load",
    item: candidates[2].ref,
    cause: "automatic",
  });
  const withMoreAutomatic = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(withMoreAutomatic.ask, false);
  assert.equal(withMoreAutomatic.reason, "too-few");
  assert.deepEqual(withMoreAutomatic.items, [candidates[0].ref]);
});

test("used items are checked, unused ones are not", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const [alpha, beta, docsTool] = candidates;

  await harness.session.record({
    type: "load",
    item: alpha.ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: beta.ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: docsTool.ref,
    cause: "user",
  });
  await harness.session.record({ type: "use", item: alpha.ref });
  await harness.session.record({ type: "use", item: docsTool.ref });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const question = buildSaveQuestion({
    candidates,
    events: harness.session.list(),
    job: "Write release docs",
    takenNames: [],
  });

  const checkedById = new Map(
    question.items.map((item) => [item.ref.id, item.checked]),
  );
  assert.equal(checkedById.get(alpha.ref.id), true);
  assert.equal(checkedById.get(docsTool.ref.id), true);
  assert.equal(checkedById.get(beta.ref.id), false);
});

test("nothing is saved before the person chooses save", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const project = path.join(harness.root, "project-no-save");

  await harness.session.record({
    type: "load",
    item: candidates[0].ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: candidates[2].ref,
    cause: "user",
  });
  await harness.session.record({ type: "use", item: candidates[0].ref });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const decision = await harness.memory.shouldAsk({
    project,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(decision.ask, true);

  const question = buildSaveQuestion({
    candidates: [candidates[0], candidates[2]],
    events: harness.session.list(),
    job: "Docs release",
    takenNames: [],
  });

  // Asking alone writes nothing to the belt store.
  assert.equal(harness.beltWrites.length, 0);

  // "not now" writes nothing.
  const notNow = await answerSaveQuestion(
    question,
    { choice: "not-now" },
    harness.recordingPut,
  );
  assert.deepEqual(notNow, { status: "not-saved" });

  // Silence or malformed answers never count as a yes.
  for (const silence of [
    undefined,
    null,
    {},
    { choice: "" },
    { choice: "unknown" },
  ]) {
    const result = await answerSaveQuestion(
      question,
      silence,
      harness.recordingPut,
    );
    assert.deepEqual(result, { status: "not-saved" });
  }

  // Another approval existing does not authorize saving a belt.
  const unrelatedApproval = await answerSaveQuestion(
    question,
    {
      approved: true,
      scope: "always",
      choice: "approve",
      name: "docs-release",
      selected: [candidates[0].ref],
    },
    harness.recordingPut,
  );
  assert.deepEqual(unrelatedApproval, { status: "not-saved" });

  // "never in this project" writes nothing to the belt store.
  const optOut = await answerSaveQuestion(
    question,
    { choice: "never-in-project" },
    harness.recordingPut,
  );
  assert.deepEqual(optOut, { status: "opt-out" });

  assert.equal(harness.beltWrites.length, 0);
  const stored = await harness.library.list();
  assert.deepEqual(stored.entries, []);
  assert.deepEqual(stored.unreadable, []);
});

test("don't ask in this project holds for that project only", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const projectA = path.join(harness.root, "project-a");
  const projectB = path.join(harness.root, "project-b");

  await harness.session.record({
    type: "load",
    item: candidates[0].ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: candidates[1].ref,
    cause: "user",
  });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const question = buildSaveQuestion({
    candidates: [candidates[0], candidates[1]],
    events: harness.session.list(),
    job: "Project check",
    takenNames: [],
  });
  const answer = await answerSaveQuestion(
    question,
    { choice: "never-in-project" },
    harness.recordingPut,
  );
  assert.deepEqual(answer, { status: "opt-out" });
  await harness.memory.optOut(projectA);

  const decisionA = await harness.memory.shouldAsk({
    project: projectA,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(decisionA.ask, false);
  assert.equal(decisionA.reason, "opted-out");

  const decisionB = await harness.memory.shouldAsk({
    project: projectB,
    events: harness.session.list(),
    beltItems: [],
  });
  assert.equal(decisionB.ask, true);
  assert.equal(decisionB.reason, "ask");

  // Reopening memory preserves the per-project opt-out.
  const restarted = await harness.reopen();
  const decisionAAgain = await restarted.memory.shouldAsk({
    project: projectA,
    events: restarted.session.list(),
    beltItems: [],
  });
  const decisionBAgain = await restarted.memory.shouldAsk({
    project: projectB,
    events: restarted.session.list(),
    beltItems: [],
  });
  assert.equal(decisionAAgain.reason, "opted-out");
  assert.equal(decisionBAgain.reason, "ask");
  assert.equal(harness.beltWrites.length, 0);
});

test("save stores exactly the chosen items", async (t) => {
  const harness = await openHarness(t);
  const candidates = await sampleCandidates();
  const [alpha, beta, docsTool] = candidates;

  await harness.session.record({
    type: "load",
    item: alpha.ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: beta.ref,
    cause: "user",
  });
  await harness.session.record({
    type: "load",
    item: docsTool.ref,
    cause: "user",
  });
  await harness.session.record({ type: "use", item: alpha.ref });
  await harness.session.record({ type: "use", item: docsTool.ref });
  await harness.session.record({ type: "round-end" });
  await harness.session.record({ type: "round-end" });

  const question = buildSaveQuestion({
    candidates,
    events: harness.session.list(),
    job: "Docs release",
    takenNames: [],
  });

  const saved = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: "docs-session-belt",
      selected: [alpha.ref, docsTool.ref],
    },
    harness.recordingPut,
  );
  assert.equal(saved.status, "saved");
  assert.equal(harness.beltWrites.length, 1);
  assert.equal(harness.beltWrites[0].origin, "saved");

  const entry = await harness.library.get(saved.id);
  assert.ok(entry);
  assert.equal(entry.origin, "saved");
  assert.equal(entry.name, "docs-session-belt");

  const parsed = JSON.parse(entry.text);
  assert.equal(parsed.format_version, 1);
  assert.equal(parsed.name, "docs-session-belt");
  assert.equal(parsed.items.length, 2);
  assert.deepEqual(
    parsed.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    [`skill:${alpha.item.name}`, `tool:${docsTool.item.server}`],
  );
  assert.equal(
    parsed.items.some((item) => item.name === beta.item.name),
    false,
  );

  const listed = await harness.library.list();
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].id, saved.id);
  assert.deepEqual(listed.unreadable, []);
});
