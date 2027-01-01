import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalProjectImpact } from "../packages/picker/src/pin-removal-project-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function sameProject(left, right) {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function makeMemoryStore(initialPins) {
  let contents = JSON.stringify({ format: 1, pins: initialPins });
  let writes = 0;
  return {
    store: openPinStore({
      async read() {
        return contents;
      },
      async replace(next) {
        writes += 1;
        contents = next;
      },
    }),
    writes: () => writes,
  };
}

function directSource(pins, agent, belt, projectPath) {
  const everySession = pins.some(
    (pin) => pin.agent === agent && pin.belt === belt && pin.project === null,
  );
  const projectPin = pins.some(
    (pin) =>
      pin.agent === agent &&
      pin.belt === belt &&
      pin.project !== null &&
      sameProject(pin.project, projectPath),
  );
  if (everySession && projectPin) return "every-session-and-project-pins";
  if (everySession) return "every-session";
  if (projectPin) return "project-pins";
  return null;
}

async function directScanExpected({ pins, belt, agents, projects, removals }) {
  const afterFixture = makeMemoryStore(pins);
  for (const removal of removals) {
    await afterFixture.store.unpin(removal);
  }
  const afterPins = await afterFixture.store.list();

  return agents.map((agent) => ({
    agent,
    projects: projects.map((project) => {
      const beforeSource = directSource(pins, agent, belt, project.path);
      const afterSource = directSource(afterPins, agent, belt, project.path);
      return {
        name: project.name,
        path: project.path,
        before: beforeSource !== null,
        after: afterSource !== null,
        beforeSource,
        afterSource,
        beforeProjectPin: pins.some(
          (pin) =>
            pin.agent === agent &&
            pin.belt === belt &&
            pin.project !== null &&
            sameProject(pin.project, project.path),
        ),
        afterProjectPin: afterPins.some(
          (pin) =>
            pin.agent === agent &&
            pin.belt === belt &&
            pin.project !== null &&
            sameProject(pin.project, project.path),
        ),
      };
    }),
  }));
}

function assertMatchesDirectScan(impact, expectedAgents, projects) {
  assert.deepEqual(impact.agents, expectedAgents);
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i];
    const inspection = impact.inspectProject(project.name);
    assert.deepEqual(inspection.project, project);
    assert.equal(inspection.removalPreview, impact.removalPreview);
    assert.equal(inspection.returnToProposedRemovals(), impact.removalPreview);
    assert.deepEqual(
      inspection.byAgent,
      expectedAgents.map((entry) => ({
        agent: entry.agent,
        before: entry.projects[i].before,
        after: entry.projects[i].after,
        beforeSource: entry.projects[i].beforeSource,
        afterSource: entry.projects[i].afterSource,
      })),
    );
  }
}

test("matches direct scan for all coverage sources, request order, and project lookups", async () => {
  const base = resolve("/synthetic/lookup-basic");
  const alpha = join(base, "alpha");
  const beta = join(base, "beta");
  const gamma = join(base, "gamma");
  const belt = "target-belt";
  const agents = ["pi", "codex", "claude-code"];
  const projects = [
    { name: "Gamma", path: gamma },
    { name: "Alpha", path: alpha },
    { name: "Beta", path: beta },
  ];
  const pins = [
    { belt, agent: "codex", project: null },
    { belt, agent: "codex", project: alpha },
    { belt, agent: "pi", project: beta },
    { belt, agent: "claude-code", project: null },
    { belt: "other-belt", agent: "codex", project: gamma },
  ];
  const removals = [{ belt, agent: "codex", project: alpha }];
  const memory = makeMemoryStore(pins);

  const impact = await previewPinRemovalProjectImpact({
    store: memory.store,
    belt,
    agents,
    projects,
    removals,
  });

  const expected = await directScanExpected({
    pins,
    belt,
    agents,
    projects,
    removals,
  });
  assertMatchesDirectScan(impact, expected, projects);
  assert.deepEqual(
    impact.agents.map((entry) => entry.agent),
    agents,
  );
  assert.deepEqual(
    impact.agents[0].projects.map((entry) => entry.name),
    projects.map((entry) => entry.name),
  );
  assert.equal(
    impact.inspectProject("Alpha").byAgent[1].beforeSource,
    "every-session-and-project-pins",
  );
  assert.equal(
    impact.inspectProject("Alpha").byAgent[1].afterSource,
    "every-session",
  );
  assert.match(
    renderNodes(impact.sessionGrid.before.body),
    /Project and every session/,
  );
  assert.match(renderNodes(impact.sessionGrid.after.body), /Every session/);
  assert.throws(() => impact.inspectProject("Missing"), RangeError);
  assert.equal(memory.writes(), 0);
});

test("resolves alternative path spellings and keeps coverage from another source", async () => {
  const base = resolve("/synthetic/lookup-spellings");
  const canonicalAlpha = join(base, "alpha");
  const dottedAlpha = join(base, "sub", "..", "alpha");
  const canonicalBeta = join(base, "beta");
  const dottedBeta = join(base, "beta", ".");
  const belt = "shared";
  const agents = ["codex", "antigravity"];
  const projects = [
    { name: "Alpha dotted", path: dottedAlpha },
    { name: "Beta canonical", path: canonicalBeta },
  ];
  const pins = [
    { belt, agent: "codex", project: canonicalAlpha },
    { belt, agent: "codex", project: null },
    { belt, agent: "codex", project: dottedBeta },
  ];
  const removals = [
    { belt, agent: "codex", project: dottedAlpha },
    { belt, agent: "codex", project: null },
  ];
  const memory = makeMemoryStore(pins);

  const impact = await previewPinRemovalProjectImpact({
    store: memory.store,
    belt,
    agents,
    projects,
    removals,
  });

  const expected = await directScanExpected({
    pins,
    belt,
    agents,
    projects,
    removals,
  });
  assertMatchesDirectScan(impact, expected, projects);

  // Alpha had both sources removed.
  assert.equal(impact.agents[0].projects[0].before, true);
  assert.equal(impact.agents[0].projects[0].after, false);
  assert.equal(
    impact.agents[0].projects[0].beforeSource,
    "every-session-and-project-pins",
  );
  assert.equal(impact.agents[0].projects[0].afterSource, null);

  // Beta still has its project pin even after every-session is removed.
  assert.equal(impact.agents[0].projects[1].before, true);
  assert.equal(impact.agents[0].projects[1].after, true);
  assert.equal(impact.agents[0].projects[1].afterSource, "project-pins");
  assert.equal(impact.agents[0].projects[1].afterProjectPin, true);

  // Reversing the every-session removal restores coverage for Alpha.
  const undone = await impact.reverseRemoval({
    belt,
    agent: "codex",
    project: null,
  });
  const undoneExpected = await directScanExpected({
    pins,
    belt,
    agents,
    projects,
    removals: [{ belt, agent: "codex", project: dottedAlpha }],
  });
  assertMatchesDirectScan(undone, undoneExpected, projects);
  assert.equal(undone.agents[0].projects[0].afterSource, "every-session");
  assert.equal(
    undone.agents[0].projects[1].afterSource,
    "every-session-and-project-pins",
  );
  assert.equal(memory.writes(), 0);
});

test("ignores unrelated agents and handles an absent pin without side effects", async () => {
  const base = resolve("/synthetic/lookup-absent");
  const one = join(base, "one");
  const two = join(base, "two");
  const belt = "focus";
  const pins = [
    { belt, agent: "pi", project: one },
    { belt, agent: "antigravity", project: null },
    { belt: "unrelated", agent: "codex", project: one },
  ];
  const removals = [{ belt, agent: "codex", project: two }];
  const agents = ["codex", "claude-code"];
  const projects = [
    { name: "One", path: one },
    { name: "Two", path: two },
  ];
  const memory = makeMemoryStore(pins);

  const impact = await previewPinRemovalProjectImpact({
    store: memory.store,
    belt,
    agents,
    projects,
    removals,
  });

  const expected = await directScanExpected({
    pins,
    belt,
    agents,
    projects,
    removals,
  });
  assertMatchesDirectScan(impact, expected, projects);
  assert.equal(impact.removalPreview.steps[0].removed, false);
  assert.equal(memory.writes(), 0);
  assert.deepEqual(await memory.store.list(), pins);
});

test("handles many projects accurately against direct scan and keeps duplicate name checks", async () => {
  const base = resolve("/synthetic/lookup-many");
  const belt = "bulk";
  const count = 200;
  const projects = [];
  const pins = [
    { belt, agent: "claude-code", project: null },
    { belt, agent: "codex", project: null },
    { belt: "other", agent: "pi", project: null },
  ];
  for (let i = 0; i < count; i += 1) {
    const canonical = join(base, `project-${i}`);
    const spelling =
      i % 5 === 0 ? join(base, "tmp", "..", `project-${i}`) : canonical;
    projects.push({ name: `Project ${i}`, path: spelling });
    if (i % 2 === 0) {
      pins.push({ belt, agent: "pi", project: canonical });
    }
    if (i % 3 === 0) {
      pins.push({ belt, agent: "codex", project: canonical });
    }
  }
  const removals = [
    { belt, agent: "codex", project: null },
    { belt, agent: "pi", project: join(base, "tmp", "..", "project-10") },
    { belt, agent: "antigravity", project: join(base, "missing") },
  ];
  const agents = ["codex", "pi", "claude-code", "antigravity"];
  const memory = makeMemoryStore(pins);

  const impact = await previewPinRemovalProjectImpact({
    store: memory.store,
    belt,
    agents,
    projects,
    removals,
  });

  const expected = await directScanExpected({
    pins,
    belt,
    agents,
    projects,
    removals,
  });
  assertMatchesDirectScan(impact, expected, projects);
  assert.equal(memory.writes(), 0);

  await assert.rejects(
    () =>
      previewPinRemovalProjectImpact({
        store: memory.store,
        belt,
        agents: ["codex"],
        projects: [
          { name: "Duplicate", path: join(base, "a") },
          { name: "Duplicate", path: join(base, "b") },
        ],
        removals: [],
      }),
    TypeError,
  );
});
