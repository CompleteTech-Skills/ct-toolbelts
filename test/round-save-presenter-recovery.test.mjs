import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createRoundSaveCoordinator,
  SAVE_QUESTION_NOT_DISPLAYED,
} from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const project = "shared-project";
const refs = ["alpha", "beta", "gamma"].map((id) => ({
  kind: "skill",
  id: `skill:${id}`,
}));
const [alpha, beta, gamma] = refs;
const projectKey = (value) => createHash("sha256").update(value).digest("hex");
const allCandidates = refs.map((ref) => ({
  ref,
  item: {
    kind: "skill",
    name: ref.id.slice("skill:".length),
    repo: "github.com/example/skills",
    path: `skills/${ref.id.slice("skill:".length)}`,
    commit: "a".repeat(40),
  },
}));

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function eventFiles() {
  const files = nodeEventFiles();
  if (process.platform === "win32") {
    files.mkdir = (dir) => mkdir(dir, { recursive: true });
  }
  return files;
}

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "save-presenter-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const memoryPath = join(root, "save-memory.json");
  let time = 0;

  async function open(sessionId, present, targetProject = project) {
    const events = await openSessionEvents({
      root: join(root, "events"),
      sessionId,
      files: eventFiles(),
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, time++)),
    });
    const memory = openSaveMemory(nodeCacheFile(memoryPath));
    const coordinator = createRoundSaveCoordinator({
      project: targetProject,
      events,
      memory,
      beltItems: () => [],
      candidates: () => allCandidates,
      present,
    });
    return { coordinator, events, memory };
  }

  return { open, memoryPath };
}

async function loadSet(coordinator, items) {
  for (const item of items) {
    await coordinator.record({ type: "load", item, cause: "user" });
  }
  await coordinator.record({ type: "use", item: items[0] });
  await coordinator.record({ type: "round-end" });
}

async function reachRoundTwo(coordinator) {
  return coordinator.record({ type: "round-end" });
}

test("interrupted presenters share set claims across sessions and preserve other eligible sets", async (t) => {
  const fx = await fixture(t);
  const firstStarted = deferred();
  const firstAnswer = deferred();
  const firstCalls = [];
  const secondCalls = [];
  const first = await fx.open("first-session", (question, eligible) => {
    firstCalls.push({
      ids: eligible.map(({ id }) => id),
      rows: question.items.map(({ ref, checked }) => ({ id: ref.id, checked })),
    });
    firstStarted.resolve();
    return firstAnswer.promise;
  });
  const second = await fx.open("second-session", (question, eligible) => {
    secondCalls.push({
      ids: eligible.map(({ id }) => id),
      rows: question.items.map(({ ref, checked }) => ({ id: ref.id, checked })),
    });
    return { choice: "not-now" };
  });

  await loadSet(first.coordinator, [alpha, beta]);
  await loadSet(second.coordinator, [alpha, gamma]);
  const firstRoundTwo = reachRoundTwo(first.coordinator);
  await firstStarted.promise;
  assert.deepEqual(firstCalls, [
    {
      ids: [alpha.id, beta.id],
      rows: [
        { id: alpha.id, checked: true },
        { id: beta.id, checked: false },
      ],
    },
  ]);

  // Another coordinator in the same project can claim an overlapping, distinct set.
  const secondRoundTwo = await reachRoundTwo(second.coordinator);
  assert.equal(secondRoundTwo?.type, "round-end");
  assert.deepEqual(secondCalls, [
    {
      ids: [alpha.id, gamma.id],
      rows: [
        { id: alpha.id, checked: true },
        { id: gamma.id, checked: false },
      ],
    },
  ]);
  firstAnswer.resolve(SAVE_QUESTION_NOT_DISPLAYED);
  assert.equal((await firstRoundTwo)?.type, "round-end");

  const reopenedFirstCalls = [];
  const reopenedSecondCalls = [];
  const reopenedFirst = await fx.open(
    "first-session",
    (_question, eligible) => {
      reopenedFirstCalls.push(eligible.map(({ id }) => id));
      return { choice: "not-now" };
    },
  );
  const reopenedSecond = await fx.open(
    "second-session",
    (_question, eligible) => {
      reopenedSecondCalls.push(eligible.map(({ id }) => id));
      return { choice: "not-now" };
    },
  );
  assert.deepEqual(await reopenedFirst.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.deepEqual(await reopenedSecond.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.deepEqual(reopenedFirstCalls, []);
  assert.deepEqual(reopenedSecondCalls, []);
  assert.deepEqual(
    await reopenedFirst.memory.shouldAsk({
      project,
      events: reopenedFirst.events.list(),
      beltItems: [],
    }),
    { ask: false, reason: "already-asked", items: [alpha, beta] },
  );
  assert.deepEqual(
    await reopenedSecond.memory.shouldAsk({
      project,
      events: reopenedSecond.events.list(),
      beltItems: [],
    }),
    { ask: false, reason: "already-asked", items: [alpha, gamma] },
  );

  // A third set is still eligible even though it overlaps both claimed sets.
  const thirdCalls = [];
  const third = await fx.open("third-session", (_question, eligible) => {
    thirdCalls.push(eligible.map(({ id }) => id));
    return { choice: "not-now" };
  });
  await loadSet(third.coordinator, [beta, gamma]);
  await reachRoundTwo(third.coordinator);
  assert.deepEqual(thirdCalls, [[beta.id, gamma.id]]);
  assert.equal(
    (
      await third.memory.shouldAsk({
        project,
        events: third.events.list(),
        beltItems: [],
      })
    ).reason,
    "already-asked",
  );
  // A settled project opt-out suppresses later sessions for that project.
  const optedProject = "opted-out-project";
  const optOutCalls = [];
  const opted = await fx.open(
    "opt-out-session",
    (_question, eligible) => {
      optOutCalls.push(eligible.map(({ id }) => id));
      return { choice: "never-in-project" };
    },
    optedProject,
  );
  await loadSet(opted.coordinator, [alpha, beta]);
  await reachRoundTwo(opted.coordinator);
  assert.deepEqual(optOutCalls, [[alpha.id, beta.id]]);

  const afterOptOutCalls = [];
  const afterOptOut = await fx.open(
    "after-opt-out-session",
    (_question, eligible) => {
      afterOptOutCalls.push(eligible.map(({ id }) => id));
      return { choice: "not-now" };
    },
    optedProject,
  );
  await loadSet(afterOptOut.coordinator, [alpha, gamma]);
  await reachRoundTwo(afterOptOut.coordinator);
  assert.deepEqual(afterOptOutCalls, []);
  assert.deepEqual(
    await afterOptOut.memory.shouldAsk({
      project: optedProject,
      events: afterOptOut.events.list(),
      beltItems: [],
    }),
    { ask: false, reason: "opted-out", items: [alpha, gamma] },
  );
  const memoryState = JSON.parse(await readFile(fx.memoryPath, "utf8"));
  assert.deepEqual(memoryState, {
    format: 1,
    projects: {
      [projectKey(project)]: {
        optedOut: false,
        asked: [
          setKey([alpha, beta]),
          setKey([alpha, gamma]),
          setKey([beta, gamma]),
        ],
      },
      [projectKey(optedProject)]: {
        optedOut: true,
        asked: [setKey([alpha, beta])],
      },
    },
  });
});
