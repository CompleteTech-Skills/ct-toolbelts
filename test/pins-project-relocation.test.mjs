import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

const PRIMARY_AGENT = "claude-code";
const OTHER_AGENT = "codex";

const GLOBAL_BELT = "team/every-session";
const MOVED_BELT = "team/project-moved";
const SIBLING_BELT = "team/project-sibling";
const OTHER_GLOBAL_BELT = "codex/every-session";
const OTHER_OLD_BELT = "codex/project-old";
const OTHER_SIBLING_BELT = "codex/project-sibling";

function reopenStore(settingsDir, project = null) {
  return openPinStore(nodePinFile(settingsDir, project));
}

async function readPersistedPins(settingsDir) {
  const raw = await readFile(join(settingsDir, "pins.json"), "utf8");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.format, 1);
  return parsed.pins;
}

async function readSelections(settingsDir, oldProject, newProject, sibling) {
  const oldStore = reopenStore(settingsDir, oldProject);
  const newStore = reopenStore(settingsDir, newProject);
  const siblingStore = reopenStore(settingsDir, sibling);
  return {
    primary: {
      old: await oldStore.forSession(PRIMARY_AGENT, oldProject),
      new: await newStore.forSession(PRIMARY_AGENT, newProject),
      sibling: await siblingStore.forSession(PRIMARY_AGENT, sibling),
      everySession: await reopenStore(settingsDir).forSession(
        PRIMARY_AGENT,
        null,
      ),
    },
    other: {
      old: await oldStore.forSession(OTHER_AGENT, oldProject),
      new: await newStore.forSession(OTHER_AGENT, newProject),
      sibling: await siblingStore.forSession(OTHER_AGENT, sibling),
      everySession: await reopenStore(settingsDir).forSession(
        OTHER_AGENT,
        null,
      ),
    },
  };
}

async function withRelocationFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pins-relocation-"));
  const root = await realpath(raw);
  const settingsDir = join(root, "settings");
  const sharedName = "service-app";
  const oldProject = resolve(join(root, "moved-from", sharedName));
  const newProject = resolve(join(root, "moved-to", sharedName));
  const siblingProject = resolve(join(root, "other-owner", sharedName));

  assert.equal(basename(oldProject), sharedName);
  assert.equal(basename(newProject), sharedName);
  assert.equal(basename(siblingProject), sharedName);
  assert.notEqual(oldProject, newProject);
  assert.notEqual(oldProject, siblingProject);
  assert.notEqual(newProject, siblingProject);

  try {
    return await run({
      root,
      settingsDir,
      oldProject,
      newProject,
      siblingProject,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("relocating a project requires an explicit new pin and removing the old record preserves the new one, sibling, and other agent", async () => {
  await withRelocationFixture(
    async ({ root, settingsDir, oldProject, newProject, siblingProject }) => {
      const globalPin = {
        belt: GLOBAL_BELT,
        agent: PRIMARY_AGENT,
        project: null,
      };
      const oldPin = {
        belt: MOVED_BELT,
        agent: PRIMARY_AGENT,
        project: oldProject,
      };
      const newPin = {
        belt: MOVED_BELT,
        agent: PRIMARY_AGENT,
        project: newProject,
      };
      const siblingPin = {
        belt: SIBLING_BELT,
        agent: PRIMARY_AGENT,
        project: siblingProject,
      };
      const otherGlobalPin = {
        belt: OTHER_GLOBAL_BELT,
        agent: OTHER_AGENT,
        project: null,
      };
      const otherOldPin = {
        belt: OTHER_OLD_BELT,
        agent: OTHER_AGENT,
        project: oldProject,
      };
      const otherSiblingPin = {
        belt: OTHER_SIBLING_BELT,
        agent: OTHER_AGENT,
        project: siblingProject,
      };

      // Seed every-session, old project, same-basename sibling, and separate agent pins.
      await reopenStore(settingsDir).pin({
        belt: GLOBAL_BELT,
        project: null,
        madeIn: PRIMARY_AGENT,
      });
      await reopenStore(settingsDir, oldProject).pin({
        belt: MOVED_BELT,
        project: oldProject,
        madeIn: PRIMARY_AGENT,
      });
      await reopenStore(settingsDir, siblingProject).pin({
        belt: SIBLING_BELT,
        project: siblingProject,
        madeIn: PRIMARY_AGENT,
      });
      await reopenStore(settingsDir).pin({
        belt: OTHER_GLOBAL_BELT,
        project: null,
        madeIn: OTHER_AGENT,
      });
      await reopenStore(settingsDir, oldProject).pin({
        belt: OTHER_OLD_BELT,
        project: oldProject,
        madeIn: OTHER_AGENT,
      });
      await reopenStore(settingsDir, siblingProject).pin({
        belt: OTHER_SIBLING_BELT,
        project: siblingProject,
        madeIn: OTHER_AGENT,
      });

      // Before recreating the pin at the new path: no automatic migration or basename match.
      const beforePins = [
        globalPin,
        oldPin,
        siblingPin,
        otherGlobalPin,
        otherOldPin,
        otherSiblingPin,
      ];
      assert.deepEqual(await readPersistedPins(settingsDir), beforePins);
      assert.deepEqual(await reopenStore(settingsDir).list(), beforePins);
      assert.deepEqual(
        await readSelections(
          settingsDir,
          oldProject,
          newProject,
          siblingProject,
        ),
        {
          primary: {
            old: [GLOBAL_BELT, MOVED_BELT],
            new: [GLOBAL_BELT],
            sibling: [GLOBAL_BELT, SIBLING_BELT],
            everySession: [GLOBAL_BELT],
          },
          other: {
            old: [OTHER_GLOBAL_BELT, OTHER_OLD_BELT],
            new: [OTHER_GLOBAL_BELT],
            sibling: [OTHER_GLOBAL_BELT, OTHER_SIBLING_BELT],
            everySession: [OTHER_GLOBAL_BELT],
          },
        },
      );

      // Explicitly recreate the project pin at the new location.
      const created = await reopenStore(settingsDir, newProject).pin({
        belt: MOVED_BELT,
        project: newProject,
        madeIn: PRIMARY_AGENT,
      });
      assert.deepEqual(created, [newPin]);

      // After recreating at the new path: both old and new records exist; sibling and other agent stay unchanged.
      const duringPins = [...beforePins, newPin];
      assert.deepEqual(await readPersistedPins(settingsDir), duringPins);
      assert.deepEqual(await reopenStore(settingsDir).list(), duringPins);
      assert.deepEqual(
        await readSelections(
          settingsDir,
          oldProject,
          newProject,
          siblingProject,
        ),
        {
          primary: {
            old: [GLOBAL_BELT, MOVED_BELT],
            new: [GLOBAL_BELT, MOVED_BELT],
            sibling: [GLOBAL_BELT, SIBLING_BELT],
            everySession: [GLOBAL_BELT],
          },
          other: {
            old: [OTHER_GLOBAL_BELT, OTHER_OLD_BELT],
            new: [OTHER_GLOBAL_BELT],
            sibling: [OTHER_GLOBAL_BELT, OTHER_SIBLING_BELT],
            everySession: [OTHER_GLOBAL_BELT],
          },
        },
      );

      // Remove only the old record and verify a repeated unpin reports false.
      const removed = await reopenStore(settingsDir, oldProject).unpin(oldPin);
      assert.equal(removed, true);
      assert.equal(
        await reopenStore(settingsDir, oldProject).unpin(oldPin),
        false,
      );

      // After removing the old record: new path, sibling, every-session, and separate agent selections persist.
      const afterPins = [
        globalPin,
        siblingPin,
        otherGlobalPin,
        otherOldPin,
        otherSiblingPin,
        newPin,
      ];
      assert.deepEqual(await readPersistedPins(settingsDir), afterPins);
      assert.deepEqual(await reopenStore(settingsDir).list(), afterPins);
      assert.deepEqual(
        await readSelections(
          settingsDir,
          oldProject,
          newProject,
          siblingProject,
        ),
        {
          primary: {
            old: [GLOBAL_BELT],
            new: [GLOBAL_BELT, MOVED_BELT],
            sibling: [GLOBAL_BELT, SIBLING_BELT],
            everySession: [GLOBAL_BELT],
          },
          other: {
            old: [OTHER_GLOBAL_BELT, OTHER_OLD_BELT],
            new: [OTHER_GLOBAL_BELT],
            sibling: [OTHER_GLOBAL_BELT, OTHER_SIBLING_BELT],
            everySession: [OTHER_GLOBAL_BELT],
          },
        },
      );

      // Only pins.json is written inside the temporary settings directory; synthetic project paths are untouched.
      assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
      assert.deepEqual(await readdir(root), ["settings"]);
    },
  );
});

test("removing the old record for one agent keeps the same belt name for another agent and at the new and sibling paths", async () => {
  await withRelocationFixture(
    async ({ root, settingsDir, oldProject, newProject, siblingProject }) => {
      const sharedBelt = "team/shared-belt";
      const primaryOld = {
        belt: sharedBelt,
        agent: PRIMARY_AGENT,
        project: oldProject,
      };
      const primaryNew = {
        belt: sharedBelt,
        agent: PRIMARY_AGENT,
        project: newProject,
      };
      const primarySibling = {
        belt: sharedBelt,
        agent: PRIMARY_AGENT,
        project: siblingProject,
      };
      const otherOld = {
        belt: sharedBelt,
        agent: OTHER_AGENT,
        project: oldProject,
      };
      const primaryGlobal = {
        belt: GLOBAL_BELT,
        agent: PRIMARY_AGENT,
        project: null,
      };

      await reopenStore(settingsDir).pin({
        belt: GLOBAL_BELT,
        project: null,
        madeIn: PRIMARY_AGENT,
      });
      await reopenStore(settingsDir, oldProject).pin({
        belt: sharedBelt,
        project: oldProject,
        madeIn: PRIMARY_AGENT,
      });
      await reopenStore(settingsDir, siblingProject).pin({
        belt: sharedBelt,
        project: siblingProject,
        madeIn: PRIMARY_AGENT,
      });
      await reopenStore(settingsDir, oldProject).pin({
        belt: sharedBelt,
        project: oldProject,
        madeIn: OTHER_AGENT,
      });

      assert.deepEqual(
        await readSelections(
          settingsDir,
          oldProject,
          newProject,
          siblingProject,
        ),
        {
          primary: {
            old: [GLOBAL_BELT, sharedBelt],
            new: [GLOBAL_BELT],
            sibling: [GLOBAL_BELT, sharedBelt],
            everySession: [GLOBAL_BELT],
          },
          other: {
            old: [sharedBelt],
            new: [],
            sibling: [],
            everySession: [],
          },
        },
      );

      await reopenStore(settingsDir, newProject).pin({
        belt: sharedBelt,
        project: newProject,
        madeIn: PRIMARY_AGENT,
      });

      const removed = await reopenStore(settingsDir, oldProject).unpin(
        primaryOld,
      );
      assert.equal(removed, true);

      assert.deepEqual(await readPersistedPins(settingsDir), [
        primaryGlobal,
        primarySibling,
        otherOld,
        primaryNew,
      ]);
      assert.deepEqual(
        await readSelections(
          settingsDir,
          oldProject,
          newProject,
          siblingProject,
        ),
        {
          primary: {
            old: [GLOBAL_BELT],
            new: [GLOBAL_BELT, sharedBelt],
            sibling: [GLOBAL_BELT, sharedBelt],
            everySession: [GLOBAL_BELT],
          },
          other: {
            old: [sharedBelt],
            new: [],
            sibling: [],
            everySession: [],
          },
        },
      );

      assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
      assert.deepEqual(await readdir(root), ["settings"]);
    },
  );
});
