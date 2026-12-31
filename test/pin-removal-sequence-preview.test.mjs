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
