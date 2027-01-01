import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

const belt = "team/shared-belt";

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-same-belt-"));
  const root = await realpath(raw);
  const settings = join(root, "settings");
  const projectA = resolve(join(root, "project-a"));
  const projectB = resolve(join(root, "project-b"));
  await Promise.all([mkdir(projectA), mkdir(projectB)]);
  await Promise.all([
    writeFile(join(projectA, "keep.txt"), "project A stays unchanged\n"),
    writeFile(join(projectB, "keep.txt"), "project B stays unchanged\n"),
  ]);
  try {
    await run({ settings, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function treeSnapshot(root) {
  const entries = [];
  async function visit(directory, relative = "") {
    const children = await readdir(directory, { withFileTypes: true });
    children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const child of children) {
      const path = join(directory, child.name);
      const name = relative ? join(relative, child.name) : child.name;
      if (child.isDirectory()) {
        entries.push([name, "directory"]);
        await visit(path, name);
      } else {
        entries.push([name, await readFile(path)]);
      }
    }
  }
  await visit(root);
  return entries;
}

async function assertProjectsUnchanged(projects, before) {
  assert.deepEqual(await Promise.all(projects.map(treeSnapshot)), before);
}

function adapterFor(agent, store) {
  return {
    agent,
    pinning: {
      supported: true,
      use: {
        select: async () => ({ by: "server" }),
        deliver: async (pin, destination) => {
          assert.deepEqual(destination, { by: "server" });
          await store.pin({
            belt: pin.belt,
            project: pin.project,
            madeIn: pin.agent,
          });
        },
      },
    },
  };
}

async function startup(store, agent, project) {
  return store.forSession(agent, project);
}

for (const projectAgent of ["codex", "antigravity"]) {
  test(`${projectAgent} project pin and other agent every-session pin remove independently`, async () => {
    await withFixture(async ({ settings, projectA, projectB }) => {
      const projects = [projectA, projectB];
      const before = await Promise.all(projects.map(treeSnapshot));
      let store = openPinStore(nodePinFile(settings, projectA));
      const everySessionAgent =
        projectAgent === "codex" ? "antigravity" : "codex";

      await pinBelt(adapterFor(projectAgent, store), {
        belt,
        agent: projectAgent,
        project: projectA,
      });
      await pinBelt(adapterFor(everySessionAgent, store), {
        belt,
        agent: everySessionAgent,
        project: null,
      });

      assert.deepEqual(await startup(store, projectAgent, projectA), [belt]);
      assert.deepEqual(await startup(store, projectAgent, projectB), []);
      assert.deepEqual(await startup(store, everySessionAgent, projectA), [
        belt,
      ]);
      assert.deepEqual(await startup(store, everySessionAgent, projectB), [
        belt,
      ]);
      await assertProjectsUnchanged(projects, before);

      assert.equal(
        await store.unpin({ belt, agent: projectAgent, project: projectA }),
        true,
      );
      store = openPinStore(nodePinFile(settings, projectB));
      assert.deepEqual(await startup(store, projectAgent, projectA), []);
      assert.deepEqual(await startup(store, projectAgent, projectB), []);
      assert.deepEqual(await startup(store, everySessionAgent, projectA), [
        belt,
      ]);
      assert.deepEqual(await startup(store, everySessionAgent, projectB), [
        belt,
      ]);
      await assertProjectsUnchanged(projects, before);

      await pinBelt(adapterFor(projectAgent, store), {
        belt,
        agent: projectAgent,
        project: projectA,
      });
      await pinBelt(adapterFor(everySessionAgent, store), {
        belt,
        agent: everySessionAgent,
        project: null,
      });
      assert.deepEqual(await startup(store, projectAgent, projectA), [belt]);
      assert.deepEqual(await startup(store, everySessionAgent, projectB), [
        belt,
      ]);
      await assertProjectsUnchanged(projects, before);

      assert.equal(
        await store.unpin({ belt, agent: everySessionAgent, project: null }),
        true,
      );
      store = openPinStore(nodePinFile(settings, projectA));
      assert.deepEqual(await startup(store, projectAgent, projectA), [belt]);
      assert.deepEqual(await startup(store, projectAgent, projectB), []);
      assert.deepEqual(await startup(store, everySessionAgent, projectA), []);
      assert.deepEqual(await startup(store, everySessionAgent, projectB), []);
      await assertProjectsUnchanged(projects, before);
    });
  });
}
