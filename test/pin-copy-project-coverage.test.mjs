import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { pinAgentCopyPreview } from "../packages/picker/src/pin-agent-copy-preview.ts";
import { comparePinCoverageAcrossProjects } from "../packages/picker/src/pin-coverage-project-intersection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

async function createTempEnv(t) {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-toolbelts-pin-copy-"));
  const root = await realpath(rawRoot);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const settingsDir = join(root, "settings");
  const pinsPath = join(settingsDir, "pins.json");
  const alpha = join(root, "synthetic-alpha");
  const beta = join(root, "synthetic-beta");
  const gamma = join(root, "synthetic-gamma");

  const projects = [
    { name: "Alpha", path: alpha },
    { name: "Beta", path: beta },
    { name: "Gamma", path: gamma },
  ];

  function open(trackWrites = false) {
    const base = nodePinFile(settingsDir, null);
    let replaceCalls = 0;
    const file = trackWrites
      ? {
          ...base,
          async replace(contents) {
            replaceCalls += 1;
            return base.replace(contents);
          },
        }
      : base;
    return {
      store: openPinStore(file),
      get replaceCalls() {
        return replaceCalls;
      },
    };
  }

  async function seed(pins) {
    const { store } = open();
    for (const pin of pins) {
      await store.pin({
        belt: pin.belt,
        project: pin.project,
        madeIn: pin.agent,
      });
    }
  }

  async function readRaw() {
    return readFile(pinsPath, "utf8");
  }

  return { alpha, beta, gamma, projects, open, seed, readRaw };
}

test("project-scope copy over existing every-session coverage matches preview and stays isolated on undo", async (t) => {
  const env = await createTempEnv(t);
  const initialPins = [
    { belt: "shared-belt", agent: "codex", project: env.alpha },
    { belt: "codex-only", agent: "codex", project: env.alpha },
    { belt: "codex-only", agent: "codex", project: env.beta },
    { belt: "shared-belt", agent: "claude-code", project: null },
    { belt: "shared-belt", agent: "claude-code", project: env.beta },
    { belt: "claude-only", agent: "claude-code", project: env.alpha },
    { belt: "pi-only", agent: "pi", project: env.alpha },
  ];
  await env.seed(initialPins);

  const beforePreview = await env.readRaw();
  const handle = env.open(true);
  const preview = await pinAgentCopyPreview(handle.store, {
    belt: "shared-belt",
    madeIn: "codex",
    project: env.alpha,
    scope: "project",
  });

  assert.equal(handle.replaceCalls, 0);
  assert.equal(await env.readRaw(), beforePreview);
  assert.deepEqual(preview.agents["claude-code"], {
    agent: "claude-code",
    exactPinSaved: false,
    effectivelyAvailable: true,
    via: "every-session",
    affectedProjects: [],
  });
  assert.deepEqual(preview.agents.codex, {
    agent: "codex",
    exactPinSaved: true,
    effectivelyAvailable: true,
    via: "project",
    affectedProjects: [],
  });

  // Apply explicit copy and repeat it to confirm redundancy produces no duplicates.
  await handle.store.pin({
    belt: "shared-belt",
    project: env.alpha,
    madeIn: "claude-code",
  });
  await handle.store.pin({
    belt: "shared-belt",
    project: env.alpha,
    madeIn: "claude-code",
  });

  const reopened = env.open().store;
  const copiedList = (await reopened.list()).filter(
    (pin) =>
      pin.agent === "claude-code" &&
      pin.belt === "shared-belt" &&
      pin.project === env.alpha,
  );
  assert.equal(copiedList.length, 1);

  const destCoverage = await comparePinCoverageAcrossProjects({
    store: reopened,
    agent: "claude-code",
    projects: env.projects,
  });
  assert.deepEqual(destCoverage.shared, [
    {
      belt: "shared-belt",
      source: "every-session-and-project-pins",
      projectPins: ["Alpha", "Beta"],
    },
  ]);
  assert.deepEqual(destCoverage.onlySome, [
    { belt: "claude-only", projects: ["Alpha"] },
  ]);

  // Remove only the copied project pin and reopen.
  assert.equal(
    await reopened.unpin({
      belt: "shared-belt",
      agent: "claude-code",
      project: env.alpha,
    }),
    true,
  );
  const afterUndo = env.open().store;
  const destAfterUndo = await comparePinCoverageAcrossProjects({
    store: afterUndo,
    agent: "claude-code",
    projects: env.projects,
  });
  assert.deepEqual(destAfterUndo.shared, [
    {
      belt: "shared-belt",
      source: "every-session-and-project-pins",
      projectPins: ["Beta"],
    },
  ]);
  assert.deepEqual(destAfterUndo.onlySome, [
    { belt: "claude-only", projects: ["Alpha"] },
  ]);

  // Source agent retains its exact original set.
  const sourceAfterUndo = await comparePinCoverageAcrossProjects({
    store: afterUndo,
    agent: "codex",
    projects: env.projects,
  });
  assert.deepEqual(sourceAfterUndo.shared, []);
  assert.deepEqual(sourceAfterUndo.onlySome, [
    { belt: "shared-belt", projects: ["Alpha"] },
    { belt: "codex-only", projects: ["Alpha", "Beta"] },
  ]);
});

test("project-scope copy adds only the target project and excludes other and new projects", async (t) => {
  const env = await createTempEnv(t);
  await env.seed([
    { belt: "review-belt", agent: "codex", project: env.alpha },
    { belt: "codex-note", agent: "codex", project: env.beta },
    { belt: "dest-overlap", agent: "antigravity", project: null },
    { belt: "dest-overlap", agent: "antigravity", project: env.alpha },
    { belt: "dest-beta", agent: "antigravity", project: env.beta },
  ]);

  const beforePreview = await env.readRaw();
  const handle = env.open(true);
  const preview = await pinAgentCopyPreview(handle.store, {
    belt: "review-belt",
    madeIn: "codex",
    project: env.alpha,
    scope: "project",
  });

  assert.equal(handle.replaceCalls, 0);
  assert.equal(await env.readRaw(), beforePreview);
  assert.deepEqual(preview.agents.antigravity, {
    agent: "antigravity",
    exactPinSaved: false,
    effectivelyAvailable: false,
    via: null,
    affectedProjects: [],
  });

  await handle.store.pin({
    belt: "review-belt",
    project: env.alpha,
    madeIn: "antigravity",
  });

  const reopened = env.open().store;
  const destCoverage = await comparePinCoverageAcrossProjects({
    store: reopened,
    agent: "antigravity",
    projects: env.projects,
  });
  assert.deepEqual(destCoverage.shared, [
    {
      belt: "dest-overlap",
      source: "every-session-and-project-pins",
      projectPins: ["Alpha"],
    },
  ]);
  assert.deepEqual(destCoverage.onlySome, [
    { belt: "review-belt", projects: ["Alpha"] },
    { belt: "dest-beta", projects: ["Beta"] },
  ]);
  assert.equal(
    (await reopened.forSession("antigravity", env.gamma)).includes(
      "review-belt",
    ),
    false,
  );

  // Removing just the copied scope restores prior destination coverage.
  assert.equal(
    await reopened.unpin({
      belt: "review-belt",
      agent: "antigravity",
      project: env.alpha,
    }),
    true,
  );
  const afterUndo = env.open().store;
  const destAfterUndo = await comparePinCoverageAcrossProjects({
    store: afterUndo,
    agent: "antigravity",
    projects: env.projects,
  });
  assert.deepEqual(destAfterUndo.onlySome, [
    { belt: "dest-beta", projects: ["Beta"] },
  ]);

  const sourceCoverage = await comparePinCoverageAcrossProjects({
    store: afterUndo,
    agent: "codex",
    projects: env.projects,
  });
  assert.deepEqual(sourceCoverage.onlySome, [
    { belt: "review-belt", projects: ["Alpha"] },
    { belt: "codex-note", projects: ["Beta"] },
  ]);
});

test("every-session copy covers existing and new projects and preserves prior project pins on undo", async (t) => {
  const env = await createTempEnv(t);
  await env.seed([
    { belt: "global-belt", agent: "codex", project: null },
    { belt: "codex-local", agent: "codex", project: env.alpha },
    { belt: "global-belt", agent: "pi", project: env.beta },
    { belt: "pi-every", agent: "pi", project: null },
    { belt: "pi-alpha", agent: "pi", project: env.alpha },
  ]);

  const beforePreview = await env.readRaw();
  const handle = env.open(true);
  const previewWithProject = await pinAgentCopyPreview(handle.store, {
    belt: "global-belt",
    madeIn: "codex",
    project: env.alpha,
    scope: "every-session",
  });
  const previewProjectless = await pinAgentCopyPreview(handle.store, {
    belt: "global-belt",
    madeIn: "codex",
    project: null,
    scope: "every-session",
  });

  assert.equal(handle.replaceCalls, 0);
  assert.equal(await env.readRaw(), beforePreview);
  assert.deepEqual(previewWithProject.agents.pi, {
    agent: "pi",
    exactPinSaved: false,
    effectivelyAvailable: false,
    via: null,
    affectedProjects: [env.beta],
  });
  assert.deepEqual(previewProjectless.agents.pi, {
    agent: "pi",
    exactPinSaved: false,
    effectivelyAvailable: false,
    via: null,
    affectedProjects: [env.beta, env.alpha],
  });
  assert.match(
    renderNodes(previewWithProject.body),
    /projectless sessions and projects not listed in current pins/,
  );

  // Apply explicit every-session copy and repeat to check idempotence.
  await handle.store.pin({
    belt: "global-belt",
    project: null,
    madeIn: "pi",
  });
  await handle.store.pin({
    belt: "global-belt",
    project: null,
    madeIn: "pi",
  });

  const reopened = env.open().store;
  const globalEntries = (await reopened.list()).filter(
    (pin) =>
      pin.agent === "pi" && pin.belt === "global-belt" && pin.project === null,
  );
  assert.equal(globalEntries.length, 1);

  const destCoverage = await comparePinCoverageAcrossProjects({
    store: reopened,
    agent: "pi",
    projects: env.projects,
  });
  assert.deepEqual(destCoverage.shared, [
    {
      belt: "pi-every",
      source: "every-session",
      projectPins: [],
    },
    {
      belt: "global-belt",
      source: "every-session-and-project-pins",
      projectPins: ["Beta"],
    },
  ]);
  assert.deepEqual(destCoverage.onlySome, [
    { belt: "pi-alpha", projects: ["Alpha"] },
  ]);
  assert.deepEqual(await reopened.forSession("pi", env.gamma), [
    "pi-every",
    "global-belt",
  ]);

  // Remove only the copied every-session scope; prior beta pin stays.
  assert.equal(
    await reopened.unpin({
      belt: "global-belt",
      agent: "pi",
      project: null,
    }),
    true,
  );
  const afterUndo = env.open().store;
  const destAfterUndo = await comparePinCoverageAcrossProjects({
    store: afterUndo,
    agent: "pi",
    projects: env.projects,
  });
  assert.deepEqual(destAfterUndo.shared, [
    {
      belt: "pi-every",
      source: "every-session",
      projectPins: [],
    },
  ]);
  assert.deepEqual(destAfterUndo.onlySome, [
    { belt: "pi-alpha", projects: ["Alpha"] },
    { belt: "global-belt", projects: ["Beta"] },
  ]);

  const sourceCoverage = await comparePinCoverageAcrossProjects({
    store: afterUndo,
    agent: "codex",
    projects: env.projects,
  });
  assert.deepEqual(sourceCoverage.shared, [
    {
      belt: "global-belt",
      source: "every-session",
      projectPins: [],
    },
  ]);
  assert.deepEqual(sourceCoverage.onlySome, [
    { belt: "codex-local", projects: ["Alpha"] },
  ]);
});
