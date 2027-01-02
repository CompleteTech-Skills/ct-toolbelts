import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinRemovalProjectWalkthrough } from "../packages/picker/src/pin-removal-project-walkthrough.ts";

const teamAApp = resolve("/synthetic/team-a/app");
const teamBApp = resolve("/synthetic/team-b/app");

function memoryStore(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  let writes = 0;
  const store = openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      writes += 1;
      contents = next;
    },
  });
  return {
    store,
    get writes() {
      return writes;
    },
  };
}

function pin(belt, agent, project) {
  return { belt, agent, project };
}

test("distinguishes two project paths with the same basename across two agents", async () => {
  assert.equal(basename(teamAApp), basename(teamBApp));

  const fixture = [
    pin("shared", "codex", teamAApp),
    pin("shared", "pi", teamBApp),
    pin("other", "codex", teamBApp),
  ];
  const { store, writes } = memoryStore(fixture);

  const walkthrough = await createPinRemovalProjectWalkthrough({
    store,
    belt: "shared",
    agents: ["codex", "pi"],
    projects: [teamAApp, teamBApp],
    removals: [pin("shared", "codex", teamAApp)],
    libraryBelts: ["shared", "other"],
  });

  const beforeA = walkthrough.inspectProject(teamAApp, 0);
  const beforeB = walkthrough.inspectProject(teamBApp, 0);
  assert.equal(beforeA.basename, "app");
  assert.equal(beforeB.basename, "app");
  assert.notEqual(beforeA.project, beforeB.project);

  assert.equal(
    beforeA.current.agents.find((entry) => entry.agent === "codex").available,
    true,
  );
  assert.equal(
    beforeA.current.agents.find((entry) => entry.agent === "pi").available,
    false,
  );
  assert.equal(
    beforeB.current.agents.find((entry) => entry.agent === "codex").available,
    false,
  );
  assert.equal(
    beforeB.current.agents.find((entry) => entry.agent === "pi").available,
    true,
  );

  const afterStep = walkthrough.stepForward();
  assert.equal(afterStep.step, 1);
  assert.deepEqual(afterStep.lostSessions, [
    { agent: "codex", project: teamAApp },
  ]);

  const afterA = walkthrough.inspectProject(teamAApp);
  const afterB = walkthrough.inspectProject(teamBApp);
  const codexA = afterA.current.agents.find((entry) => entry.agent === "codex");
  const piB = afterB.current.agents.find((entry) => entry.agent === "pi");
  assert.equal(codexA.available, false);
  assert.equal(codexA.firstMissingStep, 1);
  assert.equal(codexA.lostAtThisStep, true);
  assert.equal(piB.available, true);
  assert.equal(piB.firstMissingStep, null);

  assert.equal(writes, 0);
  assert.deepEqual(await store.list(), fixture);
});

test("explains overlapping local and every-session coverage while stepping and reordering", async () => {
  const localPin = pin("shared", "codex", teamAApp);
  const globalPin = pin("shared", "codex", null);
  const piPin = pin("shared", "pi", teamBApp);
  const fixture = [localPin, globalPin, piPin];
  const { store, writes } = memoryStore(fixture);

  const walkthrough = await createPinRemovalProjectWalkthrough({
    store,
    belt: "shared",
    agents: ["codex", "pi"],
    projects: [teamAApp, teamBApp],
    removals: [localPin, globalPin],
    libraryBelts: ["shared"],
  });

  // Step 0: both local and every-session cover teamAApp for codex.
  const step0A = walkthrough.inspectProject(teamAApp, 0).current;
  const codex0 = step0A.agents.find((entry) => entry.agent === "codex");
  assert.equal(codex0.coveredBy, "project-and-every-session");
  assert.match(codex0.explanation, /every-session pin/i);

  // Step 1: removing local pin is redundant; every-session still covers teamAApp.
  const step1 = walkthrough.stepForward();
  assert.equal(step1.redundant, true);
  const codex1 = walkthrough
    .inspectProject(teamAApp)
    .current.agents.find((entry) => entry.agent === "codex");
  assert.equal(codex1.available, true);
  assert.equal(codex1.coveredBy, "every-session");
  assert.match(codex1.explanation, /every-session pin/i);
  assert.deepEqual(codex1.suppliedBy, [globalPin]);

  // Step 1 directory reflects only the surviving every-session pin for codex.
  assert.deepEqual(step1.directory.everySession, [
    { agent: "codex", belts: ["shared"] },
  ]);
  assert.deepEqual(
    step1.directory.projects.map((group) => group.scope.project),
    [teamBApp],
  );

  // Step 2: removing every-session pin drops the last applicable pin.
  const step2 = walkthrough.stepForward();
  assert.equal(step2.redundant, false);
  const codex2 = walkthrough
    .inspectProject(teamAApp)
    .current.agents.find((entry) => entry.agent === "codex");
  assert.equal(codex2.available, false);
  assert.equal(codex2.coveredBy, "none");
  assert.equal(codex2.firstMissingStep, 2);
  assert.equal(codex2.lostAtThisStep, true);

  // Go back to step 0 and reorder without committing an edit.
  assert.equal(walkthrough.stepBack().step, 1);
  assert.equal(walkthrough.stepBack().step, 0);
  const reordered = await walkthrough.reorder([globalPin, localPin]);
  const reorderedStep1 = reordered.stepForward();
  assert.equal(reorderedStep1.redundant, false);
  assert.deepEqual(reorderedStep1.lostSessions, [
    { agent: "codex", project: null },
    { agent: "codex", project: teamBApp },
  ]);
  const reorderedCodex1 = reordered
    .inspectProject(teamAApp)
    .current.agents.find((entry) => entry.agent === "codex");
  assert.equal(reorderedCodex1.available, true);
  assert.equal(reorderedCodex1.coveredBy, "project");
  assert.equal(reorderedCodex1.firstMissingStep, 2);

  // Original walkthrough and store remain untouched.
  assert.equal(walkthrough.currentStep, 0);
  assert.deepEqual(walkthrough.removals, [localPin, globalPin]);
  assert.equal(writes, 0);
  assert.deepEqual(await store.list(), fixture);
});

test("flags missing library entries without throwing or altering coverage math", async () => {
  const fixture = [
    pin("missing-belt", "codex", null),
    pin("missing-belt", "codex", teamAApp),
  ];
  const { store, writes } = memoryStore(fixture);

  const walkthrough = await createPinRemovalProjectWalkthrough({
    store,
    belt: "missing-belt",
    agents: ["codex"],
    projects: [teamAApp],
    removals: [pin("missing-belt", "codex", teamAApp)],
    libraryBelts: ["other-belt"],
  });

  assert.equal(walkthrough.libraryStatus, "missing");
  assert.equal(walkthrough.warnings.length, 1);
  assert.match(walkthrough.warnings[0], /missing-belt/);

  const inspection = walkthrough.inspectProject(teamAApp, 1);
  const status = inspection.current.agents[0];
  assert.equal(status.libraryStatus, "missing");
  assert.equal(status.isMissingLibraryEntry, true);
  assert.equal(status.available, true);
  assert.equal(status.coveredBy, "every-session");
  assert.equal(writes, 0);
});

test("supports cancellation via AbortSignal and cancel() with no side effects", async () => {
  const fixture = [pin("shared", "codex", teamAApp)];
  const { store, writes } = memoryStore(fixture);

  // Pre-aborted signal fails immediately.
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () =>
      createPinRemovalProjectWalkthrough({
        store,
        belt: "shared",
        agents: ["codex"],
        projects: [teamAApp],
        removals: [pin("shared", "codex", teamAApp)],
        signal: preAborted.signal,
      }),
    (error) => error.name === "AbortError",
  );

  // Explicit cancel() blocks further navigation and reordering.
  const walkthrough = await createPinRemovalProjectWalkthrough({
    store,
    belt: "shared",
    agents: ["codex"],
    projects: [teamAApp],
    removals: [pin("shared", "codex", teamAApp)],
  });
  walkthrough.cancel();
  assert.equal(walkthrough.cancelled, true);
  assert.throws(
    () => walkthrough.stepForward(),
    (error) => error.name === "AbortError",
  );
  assert.throws(
    () => walkthrough.stepBack(),
    (error) => error.name === "AbortError",
  );
  await assert.rejects(
    () => walkthrough.reorder([]),
    (error) => error.name === "AbortError",
  );

  // External AbortSignal aborting mid-session also blocks navigation.
  const controller = new AbortController();
  const active = await createPinRemovalProjectWalkthrough({
    store,
    belt: "shared",
    agents: ["codex"],
    projects: [teamAApp],
    removals: [pin("shared", "codex", teamAApp)],
    signal: controller.signal,
  });
  controller.abort();
  assert.equal(active.cancelled, true);
  assert.throws(
    () => active.stepForward(),
    (error) => error.name === "AbortError",
  );

  assert.equal(writes, 0);
  assert.deepEqual(await store.list(), fixture);
});

test("final coverage matches independent reads of supplied fixtures", async () => {
  const fixture = [
    pin("shared", "codex", null),
    pin("shared", "codex", teamAApp),
    pin("shared", "pi", teamBApp),
    pin("extra", "codex", teamBApp),
  ];
  const removals = [
    pin("shared", "codex", null),
    pin("shared", "pi", teamBApp),
  ];
  const { store, writes } = memoryStore(fixture);

  const walkthrough = await createPinRemovalProjectWalkthrough({
    store,
    belt: "shared",
    agents: ["codex", "pi"],
    projects: [teamAApp, teamBApp],
    removals,
  });

  // Independent fixture store with the same removals applied.
  const independent = memoryStore(fixture).store;
  for (const removal of removals) {
    await independent.unpin(removal);
  }

  for (const entry of walkthrough.finalCoverage) {
    assert.deepEqual(
      entry.belts,
      await independent.forSession(entry.agent, entry.project),
    );
  }

  assert.equal(writes, 0);
  assert.deepEqual(await store.list(), fixture);
});

test("validates inputs and stays separate from management screen and startup", async () => {
  const { store } = memoryStore([]);

  await assert.rejects(
    () =>
      createPinRemovalProjectWalkthrough({
        store,
        belt: "shared",
        agents: [],
        projects: [teamAApp],
        removals: [],
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      createPinRemovalProjectWalkthrough({
        store,
        belt: "shared",
        agents: ["codex"],
        projects: ["relative/path"],
        removals: [],
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      createPinRemovalProjectWalkthrough({
        store,
        belt: "shared",
        agents: ["codex"],
        projects: [teamAApp],
        removals: [pin("different", "codex", teamAApp)],
      }),
    TypeError,
  );

  const source = await readFile(
    new URL(
      "../packages/picker/src/pin-removal-project-walkthrough.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(source.includes("pin-management-screen"), false);
  assert.equal(source.includes("pinned-startup-review"), false);
});
