import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalSequence } from "../packages/picker/src/pin-removal-sequence-preview.ts";

const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");

function memoryStore(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

const pin = (agent, project) => ({ belt: "shared", agent, project });

test("shows first losses, redundant removals, and surviving scopes in either order", async (t) => {
  for (const order of ["project-first", "every-session-first"]) {
    await t.test(order, async () => {
      const projectPin = pin("codex", alpha);
      const globalPin = pin("codex", null);
      const removals =
        order === "project-first"
          ? [projectPin, globalPin]
          : [globalPin, projectPin];
      const preview = await previewPinRemovalSequence({
        store: memoryStore([projectPin, globalPin, pin("pi", alpha)]),
        belt: "shared",
        agents: ["codex", "pi"],
        projects: [alpha, beta],
        removals,
      });

      assert.deepEqual(
        preview.sessions.map(({ agent, project, firstMissingStep }) => ({
          agent,
          project,
          firstMissingStep,
        })),
        [
          {
            agent: "codex",
            project: null,
            firstMissingStep: order === "project-first" ? 2 : 1,
          },
          { agent: "codex", project: alpha, firstMissingStep: 2 },
          {
            agent: "codex",
            project: beta,
            firstMissingStep: order === "project-first" ? 2 : 1,
          },
          { agent: "pi", project: null, firstMissingStep: null },
          { agent: "pi", project: alpha, firstMissingStep: null },
          { agent: "pi", project: beta, firstMissingStep: null },
        ],
      );
      assert.equal(preview.steps[0].redundant, order === "project-first");
      assert.deepEqual(
        preview.steps[0].lostSessions.map(({ project }) => project),
        order === "project-first" ? [] : [null, beta],
      );
      const projectSession = preview.sessions.find(
        (session) => session.agent === "codex" && session.project === alpha,
      );
      assert.deepEqual(
        projectSession.steps[1].suppliedBy.map(({ project }) => project),
        order === "project-first" ? [null] : [alpha],
      );
      assert.deepEqual(
        preview.finalCoverage.map(({ agent, project, belts }) => ({
          agent,
          project,
          belts,
        })),
        [
          { agent: "codex", project: null, belts: [] },
          { agent: "codex", project: alpha, belts: [] },
          { agent: "codex", project: beta, belts: [] },
          { agent: "pi", project: null, belts: [] },
          { agent: "pi", project: alpha, belts: ["shared"] },
          { agent: "pi", project: beta, belts: [] },
        ],
      );
    });
  }
});

test("repeated selections and a missing record are visible and harmless", async () => {
  const selected = pin("codex", alpha);
  const preview = await previewPinRemovalSequence({
    store: memoryStore([selected]),
    belt: "shared",
    agents: ["codex"],
    projects: [alpha],
    removals: [selected, selected, pin("codex", beta)],
  });

  assert.deepEqual(
    preview.steps.map(({ removed, redundant }) => ({ removed, redundant })),
    [
      { removed: true, redundant: false },
      { removed: false, redundant: true },
      { removed: false, redundant: true },
    ],
  );
  assert.equal(preview.sessions[1].firstMissingStep, 1);
});

test("final preview coverage matches direct forSession results", async () => {
  const store = memoryStore([
    pin("codex", null),
    pin("codex", alpha),
    pin("pi", alpha),
  ]);
  const preview = await previewPinRemovalSequence({
    store,
    belt: "shared",
    agents: ["codex", "pi"],
    projects: [alpha, beta],
    removals: [pin("codex", null)],
  });
  for (const coverage of preview.finalCoverage) {
    assert.deepEqual(
      coverage.belts,
      await memoryStore([pin("codex", alpha), pin("pi", alpha)]).forSession(
        coverage.agent,
        coverage.project,
      ),
    );
  }
  assert.deepEqual(await store.list(), [
    pin("codex", null),
    pin("codex", alpha),
    pin("pi", alpha),
  ]);
});

test("sequence preview replays project aliases against reopened memory stores", async () => {
  const alias = `${alpha}/../alpha/.`;
  const sharedProject = pin("codex", alpha);
  const sharedEverySession = pin("codex", null);
  const controlBelt = { belt: "control", agent: "codex", project: alpha };
  const controlAgent = { belt: "shared", agent: "pi", project: alpha };
  const initialPins = [
    sharedProject,
    sharedEverySession,
    controlBelt,
    controlAgent,
  ];
  const source = memoryStore(initialPins);
  let replayContents = JSON.stringify({ format: 1, pins: initialPins });
  const reopenReplayStore = () =>
    openPinStore({
      async read() {
        return replayContents;
      },
      async replace(next) {
        replayContents = next;
      },
    });
  const agents = ["codex", "pi"];
  const projects = [alpha, beta];
  const removals = [
    { belt: "shared", agent: "codex", project: alias },
    sharedProject,
    sharedEverySession,
  ];
  const preview = await previewPinRemovalSequence({
    store: source,
    belt: "shared",
    agents,
    projects,
    removals,
  });

  assert.deepEqual(await source.list(), initialPins);
  assert.deepEqual(
    preview.steps.map(({ removed, redundant }) => ({ removed, redundant })),
    [
      { removed: true, redundant: true },
      { removed: false, redundant: true },
      { removed: true, redundant: false },
    ],
  );

  const replaySessions = [
    { agent: "codex", project: null },
    { agent: "codex", project: alpha },
    { agent: "codex", project: beta },
    { agent: "pi", project: null },
    { agent: "pi", project: alpha },
    { agent: "pi", project: beta },
  ];
  let replayStore = reopenReplayStore();
  const firstMissing = new Map();
  const wasAvailable = new Map();
  for (const session of replaySessions) {
    const key = JSON.stringify(session);
    wasAvailable.set(
      key,
      (await replayStore.forSession(session.agent, session.project)).includes(
        "shared",
      ),
    );
    firstMissing.set(key, null);
  }
  for (const [index, removal] of removals.entries()) {
    const removed = await replayStore.unpin(removal);
    replayStore = reopenReplayStore();
    const replayCoverage = await Promise.all(
      replaySessions.map(async ({ agent, project }) => ({
        agent,
        project,
        belts: await replayStore.forSession(agent, project),
      })),
    );
    const previewStep = index + 1;
    for (const [sessionIndex, replay] of replayCoverage.entries()) {
      const previewSession = preview.sessions[sessionIndex];
      const previewAtStep = previewSession.steps[previewStep];
      const available = replay.belts.includes("shared");
      assert.equal(previewAtStep.available, available);
      assert.deepEqual(
        previewAtStep.suppliedBy,
        (await replayStore.list()).filter(
          (saved) =>
            saved.belt === "shared" &&
            saved.agent === replay.agent &&
            (saved.project === null || saved.project === replay.project),
        ),
      );
      const key = JSON.stringify({
        agent: replay.agent,
        project: replay.project,
      });
      if (
        wasAvailable.get(key) &&
        !available &&
        firstMissing.get(key) === null
      ) {
        firstMissing.set(key, previewStep);
      }
      wasAvailable.set(key, available);
    }
    assert.equal(preview.steps[index].removed, removed);
    assert.deepEqual(
      preview.steps[index].lostSessions,
      replayCoverage
        .filter(({ agent, project, belts }) => {
          const wasAvailable = preview.sessions.find(
            (session) => session.agent === agent && session.project === project,
          )?.steps[previewStep - 1].available;
          return wasAvailable && !belts.includes("shared");
        })
        .map(({ agent, project }) => ({ agent, project })),
    );
  }

  assert.deepEqual(
    preview.sessions.map(({ agent, project, firstMissingStep }) => ({
      agent,
      project,
      firstMissingStep,
    })),
    replaySessions.map(({ agent, project }) => ({
      agent,
      project,
      firstMissingStep: firstMissing.get(JSON.stringify({ agent, project })),
    })),
  );
  assert.deepEqual(
    preview.finalCoverage.map(({ agent, project, belts }) => ({
      agent,
      project,
      belts,
    })),
    await Promise.all(
      replaySessions.map(async ({ agent, project }) => ({
        agent,
        project,
        belts: await replayStore.forSession(agent, project),
      })),
    ),
  );
});
