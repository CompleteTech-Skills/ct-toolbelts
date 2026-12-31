import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalProjectImpact } from "../packages/picker/src/pin-removal-project-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const first = resolve("/synthetic/one/project");
const second = resolve("/synthetic/two/project");
const outside = resolve("/synthetic/outside");

function fixture(pins) {
  let contents = JSON.stringify({ format: 1, pins });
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

const pin = (agent, project) => ({ belt: "shared", agent, project });

test("shows per-agent project impact, scope source, and reversible proposal without writes", async () => {
  const projectPin = pin("codex", first);
  const everySessionPin = pin("codex", null);
  const unaffectedPin = pin("pi", first);
  const source = fixture([
    projectPin,
    everySessionPin,
    pin("codex", second),
    unaffectedPin,
  ]);
  const removals = [projectPin, everySessionPin];
  const impact = await previewPinRemovalProjectImpact({
    store: source.store,
    belt: "shared",
    agents: ["codex", "pi"],
    projects: [
      { name: "First project", path: first },
      { name: "Second project", path: second },
    ],
    removals,
  });

  assert.deepEqual(
    impact.removalPreview.steps.map((step) => step.redundant),
    [true, false],
  );
  assert.deepEqual(
    impact.agents.map(({ agent, projects }) => ({
      agent,
      projects: projects.map(({ before, after, beforeSource }) => ({
        before,
        after,
        beforeSource,
      })),
    })),
    [
      {
        agent: "codex",
        projects: [
          {
            before: true,
            after: false,
            beforeSource: "every-session-and-project-pins",
          },
          {
            before: true,
            after: true,
            beforeSource: "every-session-and-project-pins",
          },
        ],
      },
      {
        agent: "pi",
        projects: [
          {
            before: true,
            after: true,
            beforeSource: "project-pins",
          },
          { before: false, after: false, beforeSource: null },
        ],
      },
    ],
  );
  const beforeGrid = renderNodes(impact.sessionGrid.before.body);
  const afterGrid = renderNodes(impact.sessionGrid.after.body);
  assert.match(beforeGrid, /Project and every session/);
  assert.match(afterGrid, /Not pinned/);
  assert.match(afterGrid, /pi/);

  const inspection = impact.inspectProject("First project");
  assert.equal(inspection.project.path, first);
  assert.equal(inspection.removalPreview, impact.removalPreview);
  assert.equal(inspection.returnToProposedRemovals(), impact.removalPreview);
  assert.throws(() => impact.inspectProject("project"), /unknown project/i);
  assert.equal(source.writes(), 0);
  assert.deepEqual(await source.store.list(), [
    projectPin,
    everySessionPin,
    pin("codex", second),
    unaffectedPin,
  ]);
});

test("reversing a proposed removal restores coverage in the preview only", async () => {
  const projectPin = pin("codex", first);
  const everySessionPin = pin("codex", null);
  const source = fixture([projectPin, everySessionPin]);
  const impact = await previewPinRemovalProjectImpact({
    store: source.store,
    belt: "shared",
    agents: ["codex"],
    projects: [{ name: "First", path: first }],
    removals: [everySessionPin, projectPin],
  });

  assert.deepEqual(
    impact.removalPreview.steps.map(({ redundant }) => redundant),
    [false, false],
  );
  assert.equal(impact.agents[0].projects[0].before, true);
  assert.equal(impact.agents[0].projects[0].after, false);
  const reversed = await impact.reverseRemoval(projectPin);
  assert.equal(reversed.agents[0].projects[0].after, true);
  assert.equal(reversed.agents[0].projects[0].afterSource, "project-pins");
  assert.deepEqual(
    reversed.removalPreview.steps.map(({ removed }) => removed),
    [true],
  );
  assert.equal(source.writes(), 0);
  assert.deepEqual(await source.store.list(), [projectPin, everySessionPin]);
});

test("snapshots the request before the store read and retains it for navigation", async () => {
  const projectPin = pin("codex", first);
  const input = {
    belt: "shared",
    agents: ["codex"],
    projects: [{ name: "First project", path: first }],
    removals: [projectPin],
    store: null,
  };
  const source = fixture([projectPin]);
  const delayedStore = {
    async list() {
      input.belt = "other";
      input.agents.splice(0);
      input.projects[0].name = "Changed during read";
      input.removals.splice(0);
      return source.store.list();
    },
  };
  input.store = delayedStore;
  const impact = await previewPinRemovalProjectImpact(input);

  assert.equal(impact.agents[0].projects[0].before, true);
  assert.equal(impact.agents[0].projects[0].after, false);
  input.projects[0].name = "Changed after preview";
  input.removals.splice(0);
  assert.equal(impact.inspectProject("First project").project.path, first);
  const reversed = await impact.reverseRemoval(projectPin);
  assert.equal(reversed.removalPreview.steps.length, 0);
  assert.equal(impact.removalPreview.steps.length, 1);
  assert.equal(source.writes(), 0);
});
