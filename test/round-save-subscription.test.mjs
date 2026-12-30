import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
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

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const skillAlpha = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const skillBeta = {
  kind: "skill",
  name: "link-audit",
  repo: "github.com/example/skills",
  path: "skills/link-audit",
  commit: COMMIT_A,
};

const toolOne = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

const toolTwo = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "read_meta", fingerprint: FP_2 }],
};

const toolThree = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_headers", fingerprint: FP_3 }],
};

function createSyntheticAdapter(supported = true, reason = "no round hook") {
  const listeners = new Set();
  let unsubscribes = 0;
  return {
    adapter: {
      rounds: supported
        ? {
            supported: true,
            use(onEnd) {
              listeners.add(onEnd);
              return () => {
                unsubscribes += 1;
                listeners.delete(onEnd);
              };
            },
          }
        : { supported: false, reason },
    },
    emit(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount() {
      return listeners.size;
    },
    unsubscribeCount() {
      return unsubscribes;
    },
  };
}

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
        if (error && error.code === "ENOENT") return null;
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
        if (error && error.code === "ENOENT") return undefined;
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
  const raw = await mkdtemp(join(tmpdir(), "round-save-sub-"));
  const root = await realpath(raw);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function collectAllFileText(dir) {
  const chunks = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      chunks.push(await collectAllFileText(full));
    } else if (entry.isFile()) {
      chunks.push(await readFile(full, "utf8"));
    }
  }
  return chunks.join("\n");
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

test("shares one event store, reads dynamic local state, and stores no conversation text", async () => {
  await withTempDir(async (root) => {
    const eventsRoot = join(root, "events");
    const memoryPath = join(root, "save-memory.json");
    const eventFiles = createDiskEventFiles();
    const memoryFile = createDiskCacheFile(memoryPath);
    const now = createClock();
    const events = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-main",
      files: eventFiles,
      now,
    });
    const memory = openSaveMemory(memoryFile);
    const synthetic = createSyntheticAdapter();

    const conversationCanary = "PRIVATE_CONVERSATION_CANARY_98765";
    let currentTaken = ["check-site-links"];
    let currentBelt = [];
    let currentCandidates = [
      { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
    ];
    const presented = [];

    const sub = subscribeRoundSave({
      adapter: synthetic.adapter,
      sessionId: "sess-main",
      project: "/projects/alpha",
      events,
      memory,
      beltItems: () => currentBelt,
      candidates: () => currentCandidates,
      takenNames: () => currentTaken,
      job: () => `Check site links ${conversationCanary}`,
      present(question, items) {
        presented.push({ question, items });
        return { choice: "not-now" };
      },
    });

    assert.equal(sub.subscribed, true);

    await sub.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
    });
    await sub.coordinator.record({
      type: "use",
      item: { kind: "skill", id: "skill:alpha" },
    });
    await sub.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_links" },
      cause: "user",
    });

    // Two quick completions fired back-to-back without awaiting between them.
    synthetic.emit({ sessionId: "sess-main" });
    synthetic.emit({ sessionId: "sess-main" });

    await sub.dispose();
    // Disposing twice is idempotent and later emissions do not record.
    await sub.dispose();
    assert.equal(synthetic.listenerCount(), 0);
    assert.equal(synthetic.unsubscribeCount(), 1);
    synthetic.emit({ sessionId: "sess-main" });

    assert.equal(presented.length, 1);
    assert.match(presented[0].question.suggestedName, /^check-site-links/);
    assert.notEqual(presented[0].question.suggestedName, "check-site-links");
    assert.deepEqual(
      presented[0].question.items.map((item) => ({
        ref: item.ref,
        checked: item.checked,
      })),
      [
        { ref: { kind: "skill", id: "skill:alpha" }, checked: true },
        { ref: { kind: "tool", id: "tool:check_links" }, checked: false },
      ],
    );

    // Command events and completed rounds live in the exact same JSONL file.
    const sessionFile = join(
      eventsRoot,
      `${createHash("sha256").update("sess-main").digest("hex")}.jsonl`,
    );
    const lines = (await readFile(sessionFile, "utf8"))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      lines.map((entry) => ({ type: entry.type, round: entry.round })),
      [
        { type: "load", round: 1 },
        { type: "use", round: 1 },
        { type: "load", round: 1 },
        { type: "round-end", round: 1 },
        { type: "round-end", round: 2 },
      ],
    );
    assert.deepEqual(events.list(), sub.coordinator.list());

    // No conversation text is persisted anywhere in event or memory storage.
    const allStored = await collectAllFileText(root);
    assert.equal(allStored.includes(conversationCanary), false);
    assert.equal(allStored.includes("/projects/alpha"), false);
  });
});

test("reopens after dismissal and prompts again when the eligible set changes", async () => {
  await withTempDir(async (root) => {
    const eventsRoot = join(root, "events");
    const memoryPath = join(root, "save-memory.json");
    const eventFiles = createDiskEventFiles();
    const memoryFile = createDiskCacheFile(memoryPath);
    const now = createClock();
    const candidates = [
      { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
      { ref: { kind: "tool", id: "tool:read_meta" }, item: toolTwo },
    ];
    const presented = [];

    // First run: prompt once after two rounds, then dismiss.
    const events1 = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-reopen",
      files: eventFiles,
      now,
    });
    const memory1 = openSaveMemory(memoryFile);
    const synthetic1 = createSyntheticAdapter();
    const sub1 = subscribeRoundSave({
      adapter: synthetic1.adapter,
      sessionId: "sess-reopen",
      project: "/projects/reopen",
      events: events1,
      memory: memory1,
      beltItems: () => [],
      candidates: () => candidates,
      present(question, items) {
        presented.push(items);
        return { choice: "not-now" };
      },
    });

    await sub1.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
    });
    await sub1.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_links" },
      cause: "user",
    });
    synthetic1.emit({ sessionId: "sess-reopen" });
    synthetic1.emit({ sessionId: "sess-reopen" });
    await sub1.dispose();
    assert.equal(presented.length, 1);

    // Reopen both event store and save memory: same set stays silent.
    const events2 = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-reopen",
      files: eventFiles,
      now,
    });
    const memory2 = openSaveMemory(memoryFile);
    const synthetic2 = createSyntheticAdapter();
    const sub2 = subscribeRoundSave({
      adapter: synthetic2.adapter,
      sessionId: "sess-reopen",
      project: "/projects/reopen",
      events: events2,
      memory: memory2,
      beltItems: () => [],
      candidates: () => candidates,
      present(question, items) {
        presented.push(items);
        return { choice: "not-now" };
      },
    });

    synthetic2.emit({ sessionId: "sess-reopen" });
    await sub2.coordinator.check();
    assert.equal(presented.length, 1);

    // Change the eligible set by adding a third item: prompts again once.
    await sub2.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:read_meta" },
      cause: "user",
    });
    synthetic2.emit({ sessionId: "sess-reopen" });
    await sub2.dispose();

    assert.equal(presented.length, 2);
    assert.deepEqual(presented[1], [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
      { kind: "tool", id: "tool:read_meta" },
    ]);
  });
});

test("interleaves two sessions without cross-talk and triggers two quick completions", async () => {
  await withTempDir(async (root) => {
    const eventsRoot = join(root, "events");
    const memoryPath = join(root, "save-memory.json");
    const eventFiles = createDiskEventFiles();
    const memoryFile = createDiskCacheFile(memoryPath);
    const now = createClock();
    const sharedAdapter = createSyntheticAdapter();

    const eventsA = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-a",
      files: eventFiles,
      now,
    });
    const eventsB = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-b",
      files: eventFiles,
      now,
    });
    const memory = openSaveMemory(memoryFile);

    const presentedA = [];
    const presentedB = [];

    const subA = subscribeRoundSave({
      adapter: sharedAdapter.adapter,
      sessionId: "sess-a",
      project: "/projects/alpha",
      events: eventsA,
      memory,
      beltItems: () => [],
      candidates: () => [
        { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
        { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
      ],
      present(question, items) {
        presentedA.push(items);
        return { choice: "not-now" };
      },
    });

    const subB = subscribeRoundSave({
      adapter: sharedAdapter.adapter,
      sessionId: "sess-b",
      project: "/projects/beta",
      events: eventsB,
      memory,
      beltItems: () => [],
      candidates: () => [
        { ref: { kind: "skill", id: "skill:beta" }, item: skillBeta },
        { ref: { kind: "tool", id: "tool:check_headers" }, item: toolThree },
      ],
      present(question, items) {
        presentedB.push(items);
        return { choice: "not-now" };
      },
    });

    await subA.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
    });
    await subA.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_links" },
      cause: "user",
    });
    await subB.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:beta" },
      cause: "user",
    });
    await subB.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_headers" },
      cause: "user",
    });

    // Interleave completions across both sessions with back-to-back events.
    sharedAdapter.emit({ sessionId: "sess-a" });
    sharedAdapter.emit({ sessionId: "sess-b" });
    sharedAdapter.emit({ sessionId: "sess-a" });
    sharedAdapter.emit({ sessionId: "sess-a" });
    sharedAdapter.emit({ sessionId: "sess-b" });
    sharedAdapter.emit({ sessionId: "sess-b" });

    await subA.dispose();
    await subB.dispose();

    assert.equal(presentedA.length, 1);
    assert.deepEqual(presentedA[0], [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ]);
    assert.equal(presentedB.length, 1);
    assert.deepEqual(presentedB[0], [
      { kind: "skill", id: "skill:beta" },
      { kind: "tool", id: "tool:check_headers" },
    ]);
    assert.equal(
      eventsA.list().filter((e) => e.type === "round-end").length,
      3,
    );
    assert.equal(
      eventsB.list().filter((e) => e.type === "round-end").length,
      3,
    );
  });
});

test("enforces project opt-out across reopen and excludes automatic reloads and belt items", async () => {
  await withTempDir(async (root) => {
    const eventsRoot = join(root, "events");
    const memoryPath = join(root, "save-memory.json");
    const eventFiles = createDiskEventFiles();
    const memoryFile = createDiskCacheFile(memoryPath);
    const now = createClock();
    const candidates = [
      { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
      { ref: { kind: "skill", id: "skill:beta" }, item: skillBeta },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
      { ref: { kind: "tool", id: "tool:read_meta" }, item: toolTwo },
    ];

    const eventsAuto = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-auto",
      files: eventFiles,
      now,
    });
    const memory = openSaveMemory(memoryFile);
    const syntheticAuto = createSyntheticAdapter();
    let currentBelt = [];
    const presentedAuto = [];

    const subAuto = subscribeRoundSave({
      adapter: syntheticAuto.adapter,
      sessionId: "sess-auto",
      project: "/projects/optout",
      events: eventsAuto,
      memory,
      beltItems: () => currentBelt,
      candidates: () => candidates,
      present(question, items) {
        presentedAuto.push(items);
        return { choice: "never-in-project" };
      },
    });

    // One user load + one automatic reload must stay silent after two rounds.
    await subAuto.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
    });
    await subAuto.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:beta" },
      cause: "automatic",
    });
    syntheticAuto.emit({ sessionId: "sess-auto" });
    syntheticAuto.emit({ sessionId: "sess-auto" });
    await subAuto.dispose();
    assert.equal(presentedAuto.length, 0);

    // Adding a second user-loaded item that is already in beltItems still stays silent.
    currentBelt = [{ kind: "tool", id: "tool:check_links" }];
    await subAuto.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_links" },
      cause: "user",
    });
    const skippedBelt = await subAuto.coordinator.check();
    assert.deepEqual(skippedBelt, { status: "skipped", reason: "too-few" });
    assert.equal(presentedAuto.length, 0);

    // Removing from beltItems allows the prompt (still excluding the automatic reload).
    currentBelt = [];
    const offered = await subAuto.coordinator.check();
    assert.equal(offered.status, "presented");
    assert.equal(offered.optedOut, true);
    assert.equal(presentedAuto.length, 1);
    assert.deepEqual(presentedAuto[0], [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ]);
    await subAuto.dispose();

    // After reopening memory, the opted-out project stays silent even with a changed set.
    const eventsLater = await openSessionEvents({
      root: eventsRoot,
      sessionId: "sess-auto",
      files: eventFiles,
      now,
    });
    const memoryLater = openSaveMemory(memoryFile);
    const subLater = subscribeRoundSave({
      adapter: syntheticAuto.adapter,
      sessionId: "sess-auto",
      project: "/projects/optout",
      events: eventsLater,
      memory: memoryLater,
      beltItems: () => [],
      candidates: () => candidates,
      present() {
        throw new Error("should not prompt opted-out project");
      },
    });
    await subLater.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:read_meta" },
      cause: "user",
    });
    const afterOptOut = await subLater.coordinator.check();
    assert.deepEqual(afterOptOut, { status: "skipped", reason: "opted-out" });
    await subLater.dispose();
  });
});

test("surfaces unsupported round hooks without inventing a finished round", async () => {
  await withTempDir(async (root) => {
    const events = await openSessionEvents({
      root: join(root, "events"),
      sessionId: "sess-unsupported",
      files: createDiskEventFiles(),
      now: createClock(),
    });
    const memory = openSaveMemory(
      createDiskCacheFile(join(root, "save-memory.json")),
    );
    const synthetic = createSyntheticAdapter(false, "hook unavailable");
    let presentCalls = 0;

    const sub = subscribeRoundSave({
      adapter: synthetic.adapter,
      sessionId: "sess-unsupported",
      project: "/projects/alpha",
      events,
      memory,
      beltItems: () => [],
      candidates: () => [
        { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
        { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
      ],
      present() {
        presentCalls += 1;
        return { choice: "not-now" };
      },
    });

    assert.equal(sub.subscribed, false);
    assert.equal(sub.reason, "hook unavailable");

    await sub.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
    });
    await sub.coordinator.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_links" },
      cause: "user",
    });
    await sub.dispose();

    assert.equal(events.list().filter((e) => e.type === "round-end").length, 0);
    assert.equal(presentCalls, 0);
  });
});
