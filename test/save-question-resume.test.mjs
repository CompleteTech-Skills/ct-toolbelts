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
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const COMMIT_ALPHA = "1".repeat(40);
const COMMIT_BETA = "2".repeat(40);
const COMMIT_AUTO = "3".repeat(40);
const FP_DOCS = `sha256:${"a".repeat(64)}`;

const FIXTURE_METADATA = Object.freeze({
  candidates: [
    {
      ref: { kind: "skill", id: "alpha-notes" },
      item: {
        kind: "skill",
        name: "alpha-notes",
        repo: "github.com/example-org/alpha-skill",
        path: "skills/alpha-notes",
        commit: COMMIT_ALPHA,
      },
    },
    {
      ref: { kind: "skill", id: "beta-review" },
      item: {
        kind: "skill",
        name: "beta-review",
        repo: "github.com/example-org/beta-skill",
        path: "skills/beta-review",
        commit: COMMIT_BETA,
      },
    },
    {
      ref: { kind: "skill", id: "auto-helper" },
      item: {
        kind: "skill",
        name: "auto-helper",
        repo: "github.com/example-org/auto-skill",
        path: "skills/auto-helper",
        commit: COMMIT_AUTO,
      },
    },
    {
      ref: { kind: "tool", id: "docs-server" },
      item: {
        kind: "tool",
        server: "docs-server",
        package: "npm:@example-org/docs-mcp@1.0.0",
        tools: [{ name: "create_page", fingerprint: FP_DOCS }],
      },
    },
  ],
});

const ALPHA_REF = FIXTURE_METADATA.candidates[0].ref;
const BETA_REF = FIXTURE_METADATA.candidates[1].ref;
const AUTO_REF = FIXTURE_METADATA.candidates[2].ref;
const DOCS_TOOL_REF = FIXTURE_METADATA.candidates[3].ref;

function fixedClock(startIso = "2026-12-30T10:00:00.000Z") {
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

async function createTempRoot(t) {
  const raw = await mkdtemp(path.join(tmpdir(), "ct-save-question-resume-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function loadCandidatesFromFixture(metadataPath) {
  const text = await readFile(metadataPath, "utf8");
  const parsed = JSON.parse(text);
  return parsed.candidates.map((entry) => ({
    ref: { kind: entry.ref.kind, id: entry.ref.id },
    item: structuredClone(entry.item),
  }));
}

async function openFreshHandles({
  eventsRoot,
  memoryPath,
  metadataPath,
  sessionId,
  project,
  now,
  presented,
  beltItems = [],
}) {
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
  const memory = openSaveMemory(nodeCacheFile(memoryPath));
  const candidates = await loadCandidatesFromFixture(metadataPath);
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => candidates,
    takenNames: () => [],
    job: () => "Resume docs check",
    present: async (question, eligibleItems) => {
      presented.push({
        question,
        eligibleItems: eligibleItems.map((item) => ({ ...item })),
      });
      return { choice: "not-now" };
    },
  });
  return { events, memory, coordinator };
}

test("full restart lifecycle persists prompted set and ignores automatic reloads", async (t) => {
  const root = await createTempRoot(t);
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const metadataPath = path.join(root, "fixture-metadata.json");
  const project = path.join(root, "project-alpha");
  const now = fixedClock();

  await writeFile(
    metadataPath,
    JSON.stringify(FIXTURE_METADATA, null, 2),
    "utf8",
  );

  const firstSessionId = "session-restart-1";
  const firstRunPresented = [];

  await t.test(
    "first round completes without prompting before restart",
    async () => {
      const { coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId: firstSessionId,
        project,
        now,
        presented: firstRunPresented,
      });

      await coordinator.record({
        type: "load",
        item: ALPHA_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: DOCS_TOOL_REF,
        cause: "user",
      });
      await coordinator.record({ type: "use", item: ALPHA_REF });
      await coordinator.record({ type: "round-end" });

      assert.equal(firstRunPresented.length, 0);
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "too-early",
      });
    },
  );

  await t.test(
    "restarted handles prompt once for user additions and exclude automatic reload",
    async () => {
      const restartedPresented = [];
      const { events, coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId: firstSessionId,
        project,
        now,
        presented: restartedPresented,
      });

      // Confirm round-1 records were replayed from disk before round 2 starts.
      assert.equal(events.list().length, 4);

      // Simulate an automatic reload happening during restart.
      await coordinator.record({
        type: "load",
        item: AUTO_REF,
        cause: "automatic",
      });
      await coordinator.record({ type: "round-end" });

      assert.equal(restartedPresented.length, 1);
      assert.deepEqual(restartedPresented[0].eligibleItems, [
        ALPHA_REF,
        DOCS_TOOL_REF,
      ]);

      const { question } = restartedPresented[0];
      assert.equal(question.suggestedName, "resume-docs-check");
      assert.deepEqual(
        question.items.map((entry) => ({
          ref: entry.ref,
          label: entry.label,
          checked: entry.checked,
        })),
        [
          { ref: ALPHA_REF, label: "alpha-notes", checked: true },
          {
            ref: DOCS_TOOL_REF,
            label: "docs-server/create_page",
            checked: false,
          },
        ],
      );
      assert.equal(question.items[0].item.commit, COMMIT_ALPHA);
      assert.equal(question.items[1].item.tools[0].fingerprint, FP_DOCS);

      // A repeated check and a later round remain silent.
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      await coordinator.record({ type: "round-end" });
      assert.equal(restartedPresented.length, 1);

      const savedMemory = JSON.parse(await readFile(memoryPath, "utf8"));
      assert.equal(savedMemory.format, 1);
      const projectEntries = Object.values(savedMemory.projects);
      assert.equal(projectEntries.length, 1);
      assert.deepEqual(projectEntries[0].asked, [
        setKey([ALPHA_REF, DOCS_TOOL_REF]),
      ]);
    },
  );

  await t.test(
    "reopening and repeating the same additions in another order stays silent",
    async () => {
      const repeatPresented = [];
      const { coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId: "session-repeat-reversed",
        project,
        now,
        presented: repeatPresented,
      });

      await coordinator.record({
        type: "load",
        item: DOCS_TOOL_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: ALPHA_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: AUTO_REF,
        cause: "automatic",
      });
      await coordinator.record({ type: "round-end" });
      await coordinator.record({ type: "round-end" });

      assert.equal(repeatPresented.length, 0);
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
    },
  );

  await t.test(
    "a genuinely different eligible set in the same project prompts once",
    async () => {
      const newSetPresented = [];
      const { coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId: "session-new-set",
        project,
        now,
        presented: newSetPresented,
      });

      await coordinator.record({
        type: "load",
        item: ALPHA_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: BETA_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: AUTO_REF,
        cause: "automatic",
      });
      await coordinator.record({ type: "round-end" });
      await coordinator.record({ type: "round-end" });

      assert.equal(newSetPresented.length, 1);
      assert.deepEqual(newSetPresented[0].eligibleItems, [ALPHA_REF, BETA_REF]);
      assert.equal(
        newSetPresented[0].question.items[1].item.commit,
        COMMIT_BETA,
      );
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });

      // Reopen again with the new set reversed and confirm silence.
      const reversedNewSetPresented = [];
      const reopened = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId: "session-new-set-reversed",
        project,
        now,
        presented: reversedNewSetPresented,
      });

      await reopened.coordinator.record({
        type: "load",
        item: BETA_REF,
        cause: "user",
      });
      await reopened.coordinator.record({
        type: "load",
        item: ALPHA_REF,
        cause: "user",
      });
      await reopened.coordinator.record({ type: "round-end" });
      await reopened.coordinator.record({ type: "round-end" });

      assert.equal(reversedNewSetPresented.length, 0);
      assert.deepEqual(await reopened.coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
    },
  );
});

test("automatic reloads after restart never turn a single user addition into a prompt", async (t) => {
  const root = await createTempRoot(t);
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const metadataPath = path.join(root, "fixture-metadata.json");
  const project = path.join(root, "project-single-plus-auto");
  const sessionId = "session-single-plus-auto";
  const now = fixedClock();

  await writeFile(
    metadataPath,
    JSON.stringify(FIXTURE_METADATA, null, 2),
    "utf8",
  );

  const firstPresented = [];
  const firstRun = await openFreshHandles({
    eventsRoot,
    memoryPath,
    metadataPath,
    sessionId,
    project,
    now,
    presented: firstPresented,
  });
  await firstRun.coordinator.record({
    type: "load",
    item: ALPHA_REF,
    cause: "user",
  });
  await firstRun.coordinator.record({ type: "round-end" });
  assert.equal(firstPresented.length, 0);

  const restartedPresented = [];
  const restarted = await openFreshHandles({
    eventsRoot,
    memoryPath,
    metadataPath,
    sessionId,
    project,
    now,
    presented: restartedPresented,
  });
  await restarted.coordinator.record({
    type: "load",
    item: AUTO_REF,
    cause: "automatic",
  });
  await restarted.coordinator.record({
    type: "load",
    item: DOCS_TOOL_REF,
    cause: "automatic",
  });
  await restarted.coordinator.record({ type: "round-end" });

  assert.equal(restartedPresented.length, 0);
  assert.deepEqual(await restarted.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  await assert.rejects(() => readFile(memoryPath, "utf8"), {
    code: "ENOENT",
  });
});
