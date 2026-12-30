import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { pinAgentCopyPreview } from "../packages/picker/src/pin-agent-copy-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const project = resolve("/workspace/current");
const otherProject = resolve("/workspace/other");
const agents = ["claude-code", "codex", "antigravity", "pi"];

function memoryStore(initialPins = []) {
  let contents = JSON.stringify({ format: 1, pins: initialPins });
  return {
    store: openPinStore({
      async read() {
        return contents;
      },
      async replace(next) {
        contents = next;
      },
    }),
    read() {
      return JSON.parse(contents).pins;
    },
  };
}

test("reviews every agent with no additional agents selected and separates exact from broader coverage", async () => {
  const initialPins = [
    { belt: "starter", agent: "codex", project },
    { belt: "starter", agent: "claude-code", project: null },
    { belt: "starter", agent: "antigravity", project: otherProject },
  ];
  const memory = memoryStore(initialPins);
  const view = await pinAgentCopyPreview(memory.store, {
    belt: "starter",
    madeIn: "codex",
    project,
    scope: "project",
  });
  const html = renderNodes(view.body);

  assert.deepEqual(
    agents.map((agent) => view.agents[agent]),
    [
      {
        agent: "claude-code",
        exactPinSaved: false,
        effectivelyAvailable: true,
        via: "every-session",
        affectedProjects: [],
      },
      {
        agent: "codex",
        exactPinSaved: true,
        effectivelyAvailable: true,
        via: "project",
        affectedProjects: [],
      },
      {
        agent: "antigravity",
        exactPinSaved: false,
        effectivelyAvailable: false,
        via: null,
        affectedProjects: [],
      },
      {
        agent: "pi",
        exactPinSaved: false,
        effectivelyAvailable: false,
        via: null,
        affectedProjects: [],
      },
    ],
  );
  assert.match(html, /name="alsoIn" value="claude-code"/);
  assert.match(html, /name="alsoIn" value="pi"/);
  assert.equal((html.match(/ checked/g) ?? []).length, 0);
  assert.deepEqual(memory.read(), initialPins);
});

test("every-session review names other saved project scopes and handles projectless sessions", async () => {
  const memory = memoryStore([
    { belt: "starter", agent: "codex", project: otherProject },
    { belt: "unrelated", agent: "codex", project },
    { belt: "starter", agent: "pi", project: null },
  ]);
  const view = await pinAgentCopyPreview(memory.store, {
    belt: "starter",
    madeIn: "codex",
    project,
    scope: "every-session",
  });
  const html = renderNodes(view.body);

  assert.deepEqual(view.agents.codex, {
    agent: "codex",
    exactPinSaved: false,
    effectivelyAvailable: false,
    via: null,
    affectedProjects: [otherProject],
  });
  assert.equal(view.agents.pi.exactPinSaved, true);
  assert.equal(view.agents.pi.effectivelyAvailable, true);
  assert.match(
    html,
    new RegExp(otherProject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  assert.match(html, /projectless sessions/);

  const projectless = await pinAgentCopyPreview(memory.store, {
    belt: "starter",
    madeIn: "codex",
    project: null,
    scope: "project",
  });
  assert.deepEqual(projectless.agents.codex, {
    agent: "codex",
    exactPinSaved: false,
    effectivelyAvailable: false,
    via: null,
    affectedProjects: [],
  });
});

test("repeated targets remain exact and a later store refresh reflects another choice", async () => {
  const memory = memoryStore([
    { belt: "starter", agent: "pi", project },
    { belt: "starter", agent: "pi", project },
  ]);
  const target = {
    belt: "starter",
    madeIn: "codex",
    project,
    scope: "project",
  };
  const first = await pinAgentCopyPreview(memory.store, target);
  assert.equal(first.agents.pi.exactPinSaved, true);
  assert.equal(first.agents.pi.via, "project");

  await memory.store.pin({
    belt: "starter",
    project,
    madeIn: "antigravity",
    alsoIn: ["codex"],
  });
  const refreshed = await pinAgentCopyPreview(memory.store, target);
  assert.equal(refreshed.agents.codex.exactPinSaved, true);
  assert.equal(refreshed.agents.codex.effectivelyAvailable, true);
  assert.deepEqual(
    (await memory.store.list()).filter((pin) => pin.agent === "codex"),
    [{ belt: "starter", agent: "codex", project }],
  );
});

test("normalizes absolute target projects before project and every-session comparisons", async () => {
  const memory = memoryStore([
    { belt: "starter", agent: "codex", project },
    { belt: "starter", agent: "codex", project: otherProject },
  ]);
  const targetProjects = [`${project}/`, `${project}/child/..`];

  for (const targetProject of targetProjects) {
    const projectView = await pinAgentCopyPreview(memory.store, {
      belt: "starter",
      madeIn: "claude-code",
      project: targetProject,
      scope: "project",
    });
    assert.equal(projectView.agents.codex.exactPinSaved, true);
    assert.equal(projectView.agents.codex.effectivelyAvailable, true);
    assert.equal(projectView.agents.codex.via, "project");
    assert.match(renderNodes(projectView.body), new RegExp(project));

    const everySessionView = await pinAgentCopyPreview(memory.store, {
      belt: "starter",
      madeIn: "claude-code",
      project: targetProject,
      scope: "every-session",
    });
    assert.deepEqual(everySessionView.agents.codex.affectedProjects, [
      otherProject,
    ]);
  }
});

test("rejects non-absolute target project paths", async () => {
  const memory = memoryStore();
  await assert.rejects(
    pinAgentCopyPreview(memory.store, {
      belt: "starter",
      madeIn: "codex",
      project: "workspace/current",
      scope: "project",
    }),
    { name: "TypeError", message: "Pin agent copy preview target is invalid" },
  );
});
