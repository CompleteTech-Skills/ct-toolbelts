import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalSequence } from "../packages/picker/src/pin-removal-sequence-preview.ts";

const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");
const pin = (belt, agent, project) => ({ belt, agent, project });

function memoryStore(initialPins) {
  let contents = JSON.stringify({ format: 1, pins: initialPins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

test("reuses session coverage and matches an in-memory store replay", async () => {
  const selectedGlobal = pin("shared", "codex", null);
  const selectedProject = pin("shared", "codex", alpha);
  const outsideSelection = pin("shared", "antigravity", null);
  const initialPins = [
    selectedGlobal,
    selectedProject,
    pin("shared", "codex", beta),
    pin("shared", "pi", null),
    pin("other", "codex", alpha),
    pin("other", "codex", null),
    outsideSelection,
  ];
  const removals = [
    selectedProject,
    selectedProject,
    selectedGlobal,
    ...Array.from({ length: 80 }, () => selectedGlobal),
    pin("shared", "codex", beta),
    outsideSelection,
  ];
  const preview = await previewPinRemovalSequence({
    store: memoryStore(initialPins),
    belt: "shared",
    agents: ["codex", "pi", "claude-code"],
    projects: [alpha, beta],
    removals,
  });

  const replay = memoryStore(initialPins);
  const sessions = [
    ...["codex", "pi", "claude-code"].flatMap((agent) =>
      [null, alpha, beta].map((project) => ({ agent, project })),
    ),
  ];
  const availableBefore = new Map();
  const initiallyAvailable = new Map();
  const firstMissing = new Map();
  const keyOf = ({ agent, project }) => JSON.stringify([agent, project]);
  for (const session of sessions) {
    const available = (
      await replay.forSession(session.agent, session.project)
    ).includes("shared");
    availableBefore.set(keyOf(session), available);
    initiallyAvailable.set(keyOf(session), available);
    firstMissing.set(keyOf(session), null);
  }

  for (const [index, removal] of removals.entries()) {
    const removed = await replay.unpin(removal);
    const remaining = await replay.list();
    const replayCoverage = await Promise.all(
      sessions.map(async ({ agent, project }) => ({
        agent,
        project,
        belts: await replay.forSession(agent, project),
      })),
    );
    const stepNumber = index + 1;
    const lostSessions = [];
    for (const [sessionIndex, session] of sessions.entries()) {
      const coverage = replayCoverage[sessionIndex];
      const available = coverage.belts.includes("shared");
      const key = keyOf(session);
      if (availableBefore.get(key) && !available) {
        lostSessions.push(session);
        firstMissing.set(key, stepNumber);
      }
      availableBefore.set(key, available);

      const expectedSuppliers = remaining.filter(
        (saved) =>
          saved.belt === "shared" &&
          saved.agent === session.agent &&
          (saved.project === null || saved.project === session.project),
      );
      assert.deepEqual(preview.sessions[sessionIndex].steps[stepNumber], {
        step: stepNumber,
        available,
        suppliedBy: expectedSuppliers,
      });
    }
    assert.deepEqual(preview.steps[index], {
      step: stepNumber,
      selection: removal,
      removed,
      redundant: lostSessions.length === 0,
      lostSessions,
    });
  }

  assert.deepEqual(
    preview.finalCoverage.map(({ agent, project, belts }) => ({
      agent,
      project,
      belts,
    })),
    await Promise.all(
      sessions.map(async ({ agent, project }) => ({
        agent,
        project,
        belts: await replay.forSession(agent, project),
      })),
    ),
  );

  assert.deepEqual(
    preview.sessions.map(
      ({ agent, project, initiallyAvailable, firstMissingStep }) => ({
        agent,
        project,
        initiallyAvailable,
        firstMissingStep,
      }),
    ),
    sessions.map((session) => ({
      ...session,
      initiallyAvailable: initiallyAvailable.get(keyOf(session)),
      firstMissingStep: firstMissing.get(keyOf(session)),
    })),
  );

  const supplierA = preview.sessions[0].steps[0].suppliedBy;
  const supplierB = preview.sessions[1].steps[0].suppliedBy;
  assert.notEqual(supplierA, supplierB);
  assert.notEqual(supplierA[0], supplierB[0]);
  supplierA[0].belt = "mutated";
  assert.equal(preview.sessions[1].steps[0].suppliedBy[0].belt, "shared");
  assert.equal(preview.sessions[0].steps[1].suppliedBy[0].belt, "shared");
});
