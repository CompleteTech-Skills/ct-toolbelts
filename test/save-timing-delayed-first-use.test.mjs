import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { summarizeRoundFirstUseLatency } from "../packages/core/src/round-first-use-latency.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const refs = ["alpha", "beta", "gamma", "unused"].map((id) => ({
  kind: "skill",
  id: `skill:${id}`,
}));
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

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "save-timing-delayed-first-use-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const baseFiles = nodeEventFiles();
  const files =
    process.platform === "win32"
      ? {
          ...baseFiles,
          mkdir: (directory) => mkdir(directory, { recursive: true }),
        }
      : baseFiles;
  let tick = 0;
  const openEvents = (sessionId) =>
    openSessionEvents({
      root: path.join(root, "events"),
      sessionId,
      files,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  const memory = () =>
    openSaveMemory(nodeCacheFile(path.join(root, "save-memory.json")));
  return { root, openEvents, memory };
}

function coordinatorFor(
  fx,
  {
    sessionId,
    project,
    presented,
    answer = { choice: "not-now" },
    itemCandidates = candidates,
  },
) {
  return fx.openEvents(sessionId).then((events) => ({
    events,
    coordinator: createRoundSaveCoordinator({
      project,
      events,
      memory: fx.memory(),
      beltItems: () => [],
      candidates: () => itemCandidates,
      present(question, items) {
        presented.push({ question, items, events: events.list() });
        return answer;
      },
    }),
  }));
}

test("first-use timing sets the initial save checkboxes independently of the two-round prompt threshold", async (t) => {
  const fx = await fixture(t);
  const presented = [];
  const { events, coordinator } = await coordinatorFor(fx, {
    sessionId: "delayed-first-use",
    project: "project-delayed-first-use",
    presented,
  });

  for (const ref of refs) {
    await coordinator.record({ type: "load", item: ref, cause: "user" });
  }
  await coordinator.record({ type: "use", item: refs[0] });
  await coordinator.record({ type: "round-end" });
  assert.equal(
    presented.length,
    0,
    "first-round use does not bypass the prompt threshold",
  );

  await coordinator.record({ type: "use", item: refs[1] });
  await coordinator.record({ type: "round-end" });
  assert.equal(presented.length, 1);

  const atPresentation = summarizeRoundFirstUseLatency(presented[0].events);
  assert.deepEqual(
    atPresentation.map(({ item, firstUseRound, state }) => ({
      item,
      firstUseRound,
      state,
    })),
    [
      { item: refs[0], firstUseRound: 1, state: "used" },
      { item: refs[1], firstUseRound: 2, state: "used" },
      { item: refs[2], firstUseRound: null, state: "awaiting-first-use" },
      { item: refs[3], firstUseRound: null, state: "awaiting-first-use" },
    ],
  );
  assert.deepEqual(
    presented[0].question.items.map(({ ref, checked }) => ({ ref, checked })),
    refs.map((ref, index) => ({ ref, checked: index < 2 })),
  );
  assert.deepEqual(presented[0].items, refs);

  await coordinator.record({ type: "use", item: refs[2] });
  await coordinator.record({ type: "round-end" });
  assert.equal(
    presented.length,
    1,
    "a late use does not ask again for the same set",
  );
  assert.equal(
    summarizeRoundFirstUseLatency(events.list())[2].firstUseRound,
    3,
  );

  const singlePresented = [];
  const single = await coordinatorFor(fx, {
    sessionId: "single-addition",
    project: "project-single-addition",
    presented: singlePresented,
    itemCandidates: candidates.slice(0, 1),
  });
  await single.coordinator.record({
    type: "load",
    item: refs[0],
    cause: "user",
  });
  await single.coordinator.record({ type: "use", item: refs[0] });
  await single.coordinator.record({ type: "round-end" });
  await single.coordinator.record({ type: "round-end" });
  assert.equal(singlePresented.length, 0, "one addition remains silent");

  const optOutPresented = [];
  const optedOut = await coordinatorFor(fx, {
    sessionId: "project-opt-out",
    project: "project-opt-out",
    presented: optOutPresented,
    answer: { choice: "never-in-project" },
  });
  for (const ref of refs.slice(0, 2)) {
    await optedOut.coordinator.record({
      type: "load",
      item: ref,
      cause: "user",
    });
    await optedOut.coordinator.record({ type: "use", item: ref });
  }
  await optedOut.coordinator.record({ type: "round-end" });
  await optedOut.coordinator.record({ type: "round-end" });
  assert.equal(optOutPresented.length, 1);

  const reopenedPresented = [];
  const reopened = await coordinatorFor(fx, {
    sessionId: "project-opt-out",
    project: "project-opt-out",
    presented: reopenedPresented,
  });
  await reopened.coordinator.record({ type: "round-end" });
  assert.equal(
    reopenedPresented.length,
    0,
    "project opt-out persists after reopening",
  );
  assert.deepEqual(await reopened.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
});
