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
import { join, relative, resolve } from "node:path";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { loadPinnedBelts } from "../packages/server/src/pinned-load.ts";

async function withFixture(run) {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-pin-isolation-"));
  const root = await realpath(rawRoot);
  const settings = join(root, "settings");
  const projects = [join(root, "project-one"), join(root, "project-two")];
  for (const project of projects) {
    await mkdir(join(project, ".agents", "skills", "shared-skill"), {
      recursive: true,
    });
    await mkdir(join(project, "src"), { recursive: true });
    await writeFile(
      join(project, ".agents", "skills", "shared-skill", "SKILL.md"),
      "# Existing shared skill\n",
    );
    await writeFile(join(project, "src", "original.js"), "export {};\n");
  }

  const store = openPinStore(nodePinFile(settings, null));
  const savePin = async (pin) => {
    await store.pin({
      belt: pin.belt,
      project: pin.project,
      madeIn: pin.agent,
    });
  };
  const adapters = {
    codex: createCodexAdapter({
      threadId: "simulated-codex",
      openPage: async () => "opened",
      savePin,
      manualWindow: async () => null,
    }).adapter,
    antigravity: createAntigravityAdapter({
      surface: "terminal",
      conversationId: "simulated-antigravity",
      openPage: async () => "opened",
      savePin,
    }).adapter,
  };

  try {
    await run({
      settings,
      projects: projects.map((project) => resolve(project)),
      adapters,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function projectSnapshot(project) {
  const entries = [];
  async function walk(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const absolute = join(folder, entry.name);
      const name = relative(project, absolute);
      if (entry.isDirectory()) {
        entries.push(["directory", name]);
        await walk(absolute);
      } else if (entry.isFile()) {
        const digest = createHash("sha256")
          .update(await readFile(absolute))
          .digest("hex");
        entries.push(["file", name, digest]);
      } else {
        entries.push(["other", name, entry.isSymbolicLink() ? "link" : ""]);
      }
    }
  }
  await walk(project);
  return entries.sort(([kindA, nameA], [kindB, nameB]) =>
    kindA === kindB ? nameA.localeCompare(nameB) : kindA.localeCompare(kindB),
  );
}

async function startupNames(settings, agent, project) {
  const reopened = openPinStore(nodePinFile(settings, project));
  const belts = await reopened.forSession(agent, project);
  const result = await loadPinnedBelts({
    belts,
    async load(belt, options) {
      assert.equal(options.cause, "automatic");
      assert.equal(options.signal.aborted, false);
      return {
        status: "loaded",
        items: [{ kind: "skill", name: `${belt}/skill`, shown: belt }],
      };
    },
  });
  assert.deepEqual(result.notLoaded, []);
  return result.loaded.map(({ belt }) => belt);
}

const agents = ["codex", "antigravity"];

test("project and global pin scopes stay isolated through reopened simulated sessions", async (t) => {
  for (const globalAgent of agents) {
    await t.test(`global pin belongs to ${globalAgent}`, async () => {
      await withFixture(async ({ settings, projects, adapters }) => {
        const projectAgent = agents.find((agent) => agent !== globalAgent);
        const globalBelt = `team/${globalAgent}-every-session`;
        const projectBelt = `team/${projectAgent}-project-one`;
        const before = await Promise.all(projects.map(projectSnapshot));

        assert.deepEqual(
          await pinBelt(adapters[globalAgent], {
            belt: globalBelt,
            agent: globalAgent,
            project: null,
          }),
          { by: "server" },
        );
        assert.deepEqual(
          await pinBelt(adapters[projectAgent], {
            belt: projectBelt,
            agent: projectAgent,
            project: projects[0],
          }),
          { by: "server" },
        );
        assert.deepEqual(
          await Promise.all(projects.map(projectSnapshot)),
          before,
        );

        const expectedBefore = {
          [`${projects[0]}:${globalAgent}`]: [globalBelt],
          [`${projects[1]}:${globalAgent}`]: [globalBelt],
          [`${projects[0]}:${projectAgent}`]: [projectBelt],
          [`${projects[1]}:${projectAgent}`]: [],
        };
        for (const project of projects) {
          for (const agent of agents) {
            assert.deepEqual(
              await startupNames(settings, agent, project),
              expectedBefore[`${project}:${agent}`],
            );
          }
        }

        const reopened = openPinStore(nodePinFile(settings, projects[0]));
        assert.equal(
          await reopened.unpin({
            belt: globalBelt,
            agent: globalAgent,
            project: null,
          }),
          true,
        );
        const expectedAfter = {
          [`${projects[0]}:${globalAgent}`]: [],
          [`${projects[1]}:${globalAgent}`]: [],
          [`${projects[0]}:${projectAgent}`]: [projectBelt],
          [`${projects[1]}:${projectAgent}`]: [],
        };
        for (const project of projects) {
          for (const agent of agents) {
            assert.deepEqual(
              await startupNames(settings, agent, project),
              expectedAfter[`${project}:${agent}`],
            );
          }
        }
        assert.deepEqual(
          await Promise.all(projects.map(projectSnapshot)),
          before,
        );
      });
    });
  }
});
