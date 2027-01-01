import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { previewPinProjectScopeExceptions } from "../packages/picker/src/pin-project-scope-exceptions.ts";
import { previewPinRemovalSequence } from "../packages/picker/src/pin-removal-sequence-preview.ts";

const teamA = resolve("/synthetic/team-a");
const teamB = resolve("/synthetic/team-b");
const teamC = resolve("/synthetic/team-c");
const unlisted = resolve("/synthetic/unlisted");

const pin = (belt, agent, project) => ({ belt, agent, project });

function readOnlyMemoryStore(pins) {
  const contents = JSON.stringify({ format: 1, pins });
  let writes = 0;
  const store = openPinStore({
    async read() {
      return contents;
    },
    async replace() {
      writes += 1;
      throw new Error("read-only store must not be written");
    },
  });
  return { store, getWrites: () => writes };
}

function samePin(a, b) {
  return a.belt === b.belt && a.agent === b.agent && a.project === b.project;
}

function removePin(pins, target) {
  return pins.filter((entry) => !samePin(entry, target));
}

function createOverlappingPins() {
  return [
    pin("kit", "codex", null),
    pin("kit", "codex", teamA),
    pin("kit", "codex", teamB),
    pin("docs", "codex", null),
    pin("docs", "codex", teamA),
    pin("docs", "codex", teamB),
    pin("docs", "codex", teamC),
    pin("kit", "pi", null),
    pin("kit", "pi", teamA),
    pin("docs", "pi", teamB),
  ];
}

function findSession(preview, agent, project) {
  const match = preview.sessions.find(
    (entry) => entry.agent === agent && entry.project === project,
  );
  assert.ok(match, `expected session for ${agent} / ${String(project)}`);
  return match;
}

function findFinal(preview, agent, project) {
  const match = preview.finalCoverage.find(
    (entry) => entry.agent === agent && entry.project === project,
  );
  assert.ok(match, `expected final coverage for ${agent} / ${String(project)}`);
  return match;
}

test("project exceptions on each intermediate state agree with sequence preview", async (t) => {
  const initialPins = createOverlappingPins();
  const initialSnapshot = structuredClone(initialPins);
  const { store, getWrites } = readOnlyMemoryStore(initialPins);
  const listedProjects = [teamA, teamB, teamC];

  const removals = [
    pin("kit", "codex", teamA),
    pin("kit", "codex", teamB),
    pin("kit", "codex", null),
  ];

  const fullSequence = await previewPinRemovalSequence({
    store,
    belt: "kit",
    agents: ["codex", "pi"],
    projects: listedProjects,
    removals,
  });

  // Check each intermediate state before removing the every-session pin.
  let intermediatePins = structuredClone(initialPins);
  const expectedKeptByStep = [[teamA, teamB], [teamB], []];
  const expectedDroppedByStep = [
    [teamC],
    [teamA, teamC],
    [teamA, teamB, teamC],
  ];

  for (let stepIndex = 0; stepIndex < removals.length; stepIndex += 1) {
    await t.test(`before step ${stepIndex + 1}`, async () => {
      const stateSnapshot = structuredClone(intermediatePins);
      const exceptions = await previewPinProjectScopeExceptions({
        pins: intermediatePins,
        agent: "codex",
        belt: "kit",
      });

      assert.deepEqual(intermediatePins, stateSnapshot);
      assert.equal(exceptions.hasEverySessionPin, true);
      assert.deepEqual(
        exceptions.keptProjects.map((entry) => entry.project),
        expectedKeptByStep[stepIndex],
      );
      assert.deepEqual(
        exceptions.droppedProjects.map((entry) => entry.project),
        expectedDroppedByStep[stepIndex],
      );
      assert.deepEqual(exceptions.everySessionNextSessionBelts, ["docs"]);
      assert.deepEqual(
        exceptions.unaffectedAgents,
        initialPins.filter((entry) => entry.agent === "pi"),
      );

      // Compare against a sequence preview that removes only the every-session
      // pin from this intermediate state.
      const { store: stateStore, getWrites: getStateWrites } =
        readOnlyMemoryStore(intermediatePins);
      const singleGlobalRemoval = await previewPinRemovalSequence({
        store: stateStore,
        belt: "kit",
        agents: ["codex", "pi"],
        projects: listedProjects,
        removals: [pin("kit", "codex", null)],
      });
      assert.equal(getStateWrites(), 0);

      for (const kept of exceptions.keptProjects) {
        const session = findSession(singleGlobalRemoval, "codex", kept.project);
        assert.equal(kept.remainsPinned, true);
        assert.equal(session.steps[1].available, true);
        assert.equal(session.firstMissingStep, null);
        assert.deepEqual(kept.remainingScopes, [
          { kind: "project", project: kept.project },
        ]);
        assert.deepEqual(
          kept.nextSessionBelts,
          findFinal(singleGlobalRemoval, "codex", kept.project).belts,
        );
      }

      for (const dropped of exceptions.droppedProjects) {
        const session = findSession(
          singleGlobalRemoval,
          "codex",
          dropped.project,
        );
        assert.equal(dropped.remainsPinned, false);
        assert.equal(session.steps[1].available, false);
        assert.equal(session.firstMissingStep, 1);
        assert.deepEqual(dropped.remainingScopes, []);
        assert.deepEqual(
          dropped.nextSessionBelts,
          findFinal(singleGlobalRemoval, "codex", dropped.project).belts,
        );
      }

      // Projectless / outside-listed-projects session agrees too.
      const everySession = findSession(singleGlobalRemoval, "codex", null);
      assert.equal(everySession.steps[1].available, false);
      assert.equal(everySession.firstMissingStep, 1);
      assert.deepEqual(
        exceptions.everySessionNextSessionBelts,
        findFinal(singleGlobalRemoval, "codex", null).belts,
      );
      assert.match(exceptions.effectElsewhere, /Projectless sessions/);
      assert.match(exceptions.effectElsewhere, /other agents are unchanged/);

      // Read-only HTML view has no mutation controls.
      const html = renderPage(exceptions.view);
      assert.ok(!html.includes("<form"));
      assert.ok(!html.includes("<button"));
      assert.ok(!html.includes('name="action"'));

      // Every intermediate state matches the full sequence at the corresponding step.
      for (const project of listedProjects) {
        const session = findSession(fullSequence, "codex", project);
        assert.equal(session.steps[stepIndex].available, true);
      }

      intermediatePins = removePin(intermediatePins, removals[stepIndex]);
    });
  }

  // First two removals are redundant because the every-session pin still covers all sessions.
  assert.deepEqual(
    fullSequence.steps.map(({ step, removed, redundant }) => ({
      step,
      removed,
      redundant,
    })),
    [
      { step: 1, removed: true, redundant: true },
      { step: 2, removed: true, redundant: true },
      { step: 3, removed: true, redundant: false },
    ],
  );
  assert.deepEqual(
    fullSequence.steps[2].lostSessions.map(({ agent, project }) => ({
      agent,
      project,
    })),
    [
      { agent: "codex", project: null },
      { agent: "codex", project: teamA },
      { agent: "codex", project: teamB },
      { agent: "codex", project: teamC },
    ],
  );

  assert.equal(getWrites(), 0);
  assert.deepEqual(await store.list(), initialSnapshot);
});

test("reversing removal order changes intermediate coverage and first missing steps but not final coverage", async () => {
  const initialPins = createOverlappingPins();
  const { store, getWrites } = readOnlyMemoryStore(initialPins);
  const allProjects = [teamA, teamB, teamC, unlisted];

  const projectFirst = [
    pin("kit", "codex", teamA),
    pin("kit", "codex", teamB),
    pin("kit", "codex", null),
  ];
  const globalFirst = [...projectFirst].reverse();

  const forward = await previewPinRemovalSequence({
    store,
    belt: "kit",
    agents: ["codex", "pi"],
    projects: allProjects,
    removals: projectFirst,
  });
  const reversed = await previewPinRemovalSequence({
    store,
    belt: "kit",
    agents: ["codex", "pi"],
    projects: allProjects,
    removals: globalFirst,
  });

  // In project-first order, every codex session stays covered until step 3.
  for (const project of [null, ...allProjects]) {
    assert.equal(findSession(forward, "codex", project).firstMissingStep, 3);
  }

  // In global-first order, projectless, teamC and unlisted lose kit at step 1,
  // teamB loses kit at step 2, and teamA keeps it until step 3.
  assert.equal(findSession(reversed, "codex", null).firstMissingStep, 1);
  assert.equal(findSession(reversed, "codex", teamC).firstMissingStep, 1);
  assert.equal(findSession(reversed, "codex", unlisted).firstMissingStep, 1);
  assert.equal(findSession(reversed, "codex", teamB).firstMissingStep, 2);
  assert.equal(findSession(reversed, "codex", teamA).firstMissingStep, 3);

  assert.deepEqual(
    reversed.steps.map(({ step, removed, redundant }) => ({
      step,
      removed,
      redundant,
    })),
    [
      { step: 1, removed: true, redundant: false },
      { step: 2, removed: true, redundant: false },
      { step: 3, removed: true, redundant: false },
    ],
  );
  assert.deepEqual(
    reversed.steps[0].lostSessions.map(({ agent, project }) => ({
      agent,
      project,
    })),
    [
      { agent: "codex", project: null },
      { agent: "codex", project: teamC },
      { agent: "codex", project: unlisted },
    ],
  );
  assert.deepEqual(
    reversed.steps[1].lostSessions.map(({ agent, project }) => ({
      agent,
      project,
    })),
    [{ agent: "codex", project: teamB }],
  );
  assert.deepEqual(
    reversed.steps[2].lostSessions.map(({ agent, project }) => ({
      agent,
      project,
    })),
    [{ agent: "codex", project: teamA }],
  );

  // Intermediate states after removing the global pin report no every-session pin
  // while still showing remaining explicit project exceptions.
  const afterGlobalOnly = removePin(initialPins, globalFirst[0]);
  const exceptionsAfterGlobal = await previewPinProjectScopeExceptions({
    pins: afterGlobalOnly,
    agent: "codex",
    belt: "kit",
  });
  assert.equal(exceptionsAfterGlobal.hasEverySessionPin, false);
  assert.deepEqual(
    exceptionsAfterGlobal.keptProjects.map((entry) => entry.project),
    [teamA, teamB],
  );
  assert.deepEqual(
    exceptionsAfterGlobal.droppedProjects.map((entry) => entry.project),
    [teamC],
  );
  assert.match(exceptionsAfterGlobal.effectElsewhere, /No every-session pin/);

  // Independent agent is unaffected in every step and in final coverage.
  for (const preview of [forward, reversed]) {
    for (const project of [null, ...allProjects]) {
      const piSession = findSession(preview, "pi", project);
      assert.equal(piSession.initiallyAvailable, true);
      assert.equal(piSession.firstMissingStep, null);
      assert.ok(piSession.steps.every((step) => step.available));
    }
  }

  // Final coverage is identical regardless of removal order.
  assert.deepEqual(forward.finalCoverage, reversed.finalCoverage);

  // The other belt (docs) remains untouched for codex across all projects.
  assert.deepEqual(findFinal(forward, "codex", null).belts, ["docs"]);
  assert.deepEqual(findFinal(forward, "codex", teamA).belts, ["docs"]);
  assert.deepEqual(findFinal(forward, "codex", teamB).belts, ["docs"]);
  assert.deepEqual(findFinal(forward, "codex", teamC).belts, ["docs"]);
  assert.deepEqual(findFinal(forward, "codex", unlisted).belts, ["docs"]);

  // Independent agent retains both its kit and docs belts.
  assert.deepEqual(findFinal(forward, "pi", null).belts, ["kit"]);
  assert.deepEqual(findFinal(forward, "pi", teamA).belts, ["kit"]);
  assert.deepEqual(findFinal(forward, "pi", teamB).belts, ["kit", "docs"]);
  assert.deepEqual(findFinal(forward, "pi", teamC).belts, ["kit"]);
  assert.deepEqual(findFinal(forward, "pi", unlisted).belts, ["kit"]);

  assert.equal(getWrites(), 0);
  assert.deepEqual(await store.list(), initialPins);
});
