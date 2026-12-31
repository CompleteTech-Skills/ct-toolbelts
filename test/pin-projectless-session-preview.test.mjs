import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

const BELTS = {
  global: "team/global-only",
  project: "team/project-only",
  overlap: "team/overlap",
};

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-projectless-preview-"));
  const root = await realpath(raw);
  const settingsDir = join(root, "settings");
  const project = join(root, "project");
  const unrelatedProject = join(root, "unrelated-project");
  await mkdir(project);
  await mkdir(unrelatedProject);
  try {
    return await run({ root, settingsDir, project, unrelatedProject });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function storeAt(settingsDir, projectRoot) {
  return openPinStore(nodePinFile(settingsDir, projectRoot));
}

async function assertProjectFoldersAreEmpty(...projects) {
  for (const project of projects) {
    assert.deepEqual(await readdir(project), []);
  }
}

test("projectless previews keep global and project pin scopes separate for each agent", async () => {
  await withFixture(
    async ({ root, settingsDir, project, unrelatedProject }) => {
      const primary = "claude-code";
      const shared = "codex";
      const pins = storeAt(settingsDir, null);

      await pins.pin({ belt: BELTS.global, project: null, madeIn: primary });
      await pins.pin({ belt: BELTS.project, project, madeIn: primary });
      await pins.pin({ belt: BELTS.overlap, project: null, madeIn: primary });
      await pins.pin({ belt: BELTS.overlap, project, madeIn: primary });

      await pins.pin({
        belt: BELTS.global,
        project: null,
        madeIn: primary,
        alsoIn: [shared],
      });
      await pins.pin({
        belt: BELTS.project,
        project,
        madeIn: primary,
        alsoIn: [shared],
      });
      await pins.pin({
        belt: BELTS.overlap,
        project: null,
        madeIn: primary,
        alsoIn: [shared],
      });
      await pins.pin({
        belt: BELTS.overlap,
        project,
        madeIn: primary,
        alsoIn: [shared],
      });

      const sessions = async (store) => ({
        primaryProjectless: await store.forSession(primary, null),
        primaryUnrelated: await store.forSession(primary, unrelatedProject),
        primaryMatching: await store.forSession(primary, project),
        sharedProjectless: await store.forSession(shared, null),
        sharedUnrelated: await store.forSession(shared, unrelatedProject),
        sharedMatching: await store.forSession(shared, project),
      });

      const initial = {
        primaryProjectless: [BELTS.global, BELTS.overlap],
        primaryUnrelated: [BELTS.global, BELTS.overlap],
        primaryMatching: [BELTS.global, BELTS.project, BELTS.overlap],
        sharedProjectless: [BELTS.global, BELTS.overlap],
        sharedUnrelated: [BELTS.global, BELTS.overlap],
        sharedMatching: [BELTS.global, BELTS.project, BELTS.overlap],
      };
      assert.deepEqual(await sessions(storeAt(settingsDir, null)), initial);

      for (const agent of [primary, shared]) {
        const management = createPinManagementScreen(
          storeAt(settingsDir, project),
          { belt: BELTS.overlap, madeIn: agent, project },
        );
        const removed = await management.actions["pin-remove"]({
          pin: [pinKey(BELTS.overlap, agent, null)],
        });
        assert.match(removed.main, /Unpinned team\/overlap/);
      }

      const reopened = storeAt(settingsDir, null);
      const afterRemoval = {
        primaryProjectless: [BELTS.global],
        primaryUnrelated: [BELTS.global],
        primaryMatching: [BELTS.global, BELTS.project, BELTS.overlap],
        sharedProjectless: [BELTS.global],
        sharedUnrelated: [BELTS.global],
        sharedMatching: [BELTS.global, BELTS.project, BELTS.overlap],
      };
      assert.deepEqual(await sessions(reopened), afterRemoval);

      const persisted = JSON.parse(
        await readFile(join(settingsDir, "pins.json"), "utf8"),
      );
      assert.deepEqual(
        persisted.pins,
        [primary, shared].flatMap((agent) => [
          { belt: BELTS.global, agent, project: null },
          { belt: BELTS.project, agent, project: resolve(project) },
          { belt: BELTS.overlap, agent, project: resolve(project) },
        ]),
      );

      assert.deepEqual(await readdir(root), [
        "project",
        "settings",
        "unrelated-project",
      ]);
      assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
      await assertProjectFoldersAreEmpty(project, unrelatedProject);
    },
  );
});
