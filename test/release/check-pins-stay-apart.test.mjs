import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { createAntigravityAdapter } from "../../packages/adapters/antigravity/src/adapter.ts";
import { createCodexAdapter } from "../../packages/adapters/codex/src/adapter.ts";
import { pinBelt } from "../../packages/adapters/src/adapter-contract.ts";
import {
  nodePinFile,
  openPinStore,
} from "../../packages/core/src/pin-store.ts";

async function withFixture(run) {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-pins-apart-"));
  const root = await realpath(rawRoot);
  const settings = join(root, "settings");
  const project = join(root, "project-one");
  await mkdir(join(project, ".agents", "skills", "own-skill"), {
    recursive: true,
  });
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(
    join(project, ".agents", "skills", "own-skill", "SKILL.md"),
    "# Existing project skill\n",
  );
  await writeFile(
    join(project, "src", "app.js"),
    "export const ready = true;\n",
  );

  const file = nodePinFile(settings, project);
  const store = openPinStore(file);
  const savePin = async (pin) => {
    await store.pin({
      belt: pin.belt,
      project: pin.project,
      madeIn: pin.agent,
    });
  };
  const codex = createCodexAdapter({
    threadId: "codex-session",
    openPage: async () => "opened",
    savePin,
    manualWindow: async () => null,
  }).adapter;
  const antigravity = createAntigravityAdapter({
    surface: "terminal",
    conversationId: "antigravity-session",
    openPage: async () => "opened",
    savePin,
  }).adapter;

  try {
    await run({
      root,
      settings,
      project: resolve(project),
      store,
      file,
      codex,
      antigravity,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function projectSnapshot(project) {
  const files = [];
  async function walk(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const absolute = join(folder, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
      } else if (entry.isFile()) {
        const content = await readFile(absolute);
        files.push([
          relative(project, absolute),
          createHash("sha256").update(content).digest("hex"),
        ]);
      }
    }
  }
  await walk(project);
  return files.sort(([a], [b]) => a.localeCompare(b));
}

async function unchanged(project, before) {
  assert.deepEqual(await projectSnapshot(project), before);
}

const projectPin = (belt, agent, project) => ({ belt, agent, project });

test("a Codex pin is not listed for Antigravity", async () => {
  await withFixture(async ({ project, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    assert.deepEqual(
      await pinBelt(codex, projectPin("team/codex", "codex", project)),
      { by: "server" },
    );
    await unchanged(project, before);
    assert.deepEqual(await store.forSession("codex", project), ["team/codex"]);
    assert.deepEqual(await store.forSession("antigravity", project), []);
    await unchanged(project, before);
  });
});

test("an Antigravity pin is not listed for Codex", async () => {
  await withFixture(async ({ project, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    assert.deepEqual(
      await pinBelt(
        antigravity,
        projectPin("team/antigravity", "antigravity", project),
      ),
      { by: "server" },
    );
    await unchanged(project, before);
    assert.deepEqual(await store.forSession("antigravity", project), [
      "team/antigravity",
    ]);
    assert.deepEqual(await store.forSession("codex", project), []);
    await unchanged(project, before);
  });
});

test("the same belt pinned in both is two pins: removing one keeps the other", async () => {
  await withFixture(async ({ project, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    await pinBelt(codex, projectPin("team/shared", "codex", project));
    await unchanged(project, before);
    await pinBelt(
      antigravity,
      projectPin("team/shared", "antigravity", project),
    );
    await unchanged(project, before);
    assert.deepEqual(await store.list(), [
      projectPin("team/shared", "codex", project),
      projectPin("team/shared", "antigravity", project),
    ]);

    const removed = projectPin("team/shared", "codex", project);
    const beforeUnpin = await projectSnapshot(project);
    assert.equal(await store.unpin(removed), true);
    await unchanged(project, beforeUnpin);
    assert.deepEqual(await store.forSession("codex", project), []);
    assert.deepEqual(await store.forSession("antigravity", project), [
      "team/shared",
    ]);
    await unchanged(project, before);
  });
});

test("a pin for every session stays with its agent", async () => {
  await withFixture(async ({ project, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    await pinBelt(codex, projectPin("team/codex-global", "codex", null));
    await unchanged(project, before);
    await pinBelt(
      antigravity,
      projectPin("team/antigravity-global", "antigravity", null),
    );
    await unchanged(project, before);
    assert.deepEqual(await store.forSession("codex", project), [
      "team/codex-global",
    ]);
    assert.deepEqual(await store.forSession("antigravity", project), [
      "team/antigravity-global",
    ]);
    await unchanged(project, before);
  });
});

test("a pin for one project is not listed for another project", async () => {
  await withFixture(async ({ root, project, store, codex }) => {
    const otherProject = resolve(join(root, "project-two"));
    await mkdir(otherProject);
    const before = await projectSnapshot(project);
    await pinBelt(codex, projectPin("team/project-one", "codex", project));
    await unchanged(project, before);
    assert.deepEqual(await store.forSession("codex", otherProject), []);
    assert.deepEqual(await store.forSession("codex", project), [
      "team/project-one",
    ]);
    await unchanged(project, before);
  });
});

test("pinning and unpinning leave the project unchanged", async () => {
  await withFixture(async ({ project, store, codex }) => {
    const before = await projectSnapshot(project);
    const pin = projectPin("team/toggle", "codex", project);
    await pinBelt(codex, pin);
    await unchanged(project, before);
    assert.equal(await store.unpin(pin), true);
    await unchanged(project, before);
    assert.ok(
      before.some(([name]) =>
        name.split(sep).join("/").includes(".agents/skills/own-skill/SKILL.md"),
      ),
    );
  });
});

test("an adapter refuses a pin made for the other agent", async () => {
  await withFixture(async ({ project, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    assert.deepEqual(
      await pinBelt(codex, projectPin("team/wrong", "antigravity", project)),
      { by: "unavailable", reason: "agent-mismatch" },
    );
    await unchanged(project, before);
    assert.deepEqual(
      await pinBelt(codex, projectPin("team/wrong", "codex", project)),
      { by: "server" },
    );
    await unchanged(project, before);
    assert.deepEqual(await store.list(), [
      projectPin("team/wrong", "codex", project),
    ]);
    assert.equal(antigravity.agent, "antigravity");
  });
});

test("a folder destination is refused", async () => {
  await withFixture(async ({ project, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    const pin = projectPin("team/folder", "codex", project);
    await assert.rejects(
      codex.pinning.use.deliver(pin, {
        by: "agent-folder",
        folder: join(project, ".agents", "skills"),
      }),
    );
    await unchanged(project, before);
    await assert.rejects(
      antigravity.pinning.use.deliver(
        projectPin("team/folder-ag", "antigravity", project),
        {
          by: "agent-folder",
          folder: join(project, ".agents", "skills"),
        },
      ),
    );
    await unchanged(project, before);
    assert.deepEqual(await store.list(), []);
  });
});

test("pins survive opening the store again", async () => {
  await withFixture(async ({ project, file, store, codex, antigravity }) => {
    const before = await projectSnapshot(project);
    await pinBelt(codex, projectPin("team/persist-codex", "codex", project));
    await unchanged(project, before);
    await pinBelt(
      antigravity,
      projectPin("team/persist-antigravity", "antigravity", project),
    );
    await unchanged(project, before);
    const reopened = openPinStore(file);
    assert.deepEqual(await reopened.forSession("codex", project), [
      "team/persist-codex",
    ]);
    assert.deepEqual(await reopened.forSession("antigravity", project), [
      "team/persist-antigravity",
    ]);
    await unchanged(project, before);
    assert.deepEqual(await store.list(), await reopened.list());
  });
});
