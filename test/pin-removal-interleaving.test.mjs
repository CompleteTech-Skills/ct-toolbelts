import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

async function withTempDir(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-interleave-"));
  const dir = await realpath(raw);
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const removeFirst of [true, false]) {
  test(`independent pin handles preserve mixed add and removal when ${removeFirst ? "removal" : "addition"} starts first`, async () => {
    await withTempDir(async (dir) => {
      const settingsDir = join(dir, "settings");
      const project = resolve(join(dir, "project"));
      const sibling = resolve(join(dir, "sibling"));
      const lockStarts = [];
      const trackedFile = (projectRoot, label) => {
        const file = nodePinFile(settingsDir, projectRoot);
        return {
          ...file,
          async withLock(operation) {
            lockStarts.push(label);
            return file.withLock(operation);
          },
        };
      };
      const first = openPinStore(trackedFile(project, "remove"));
      const second = openPinStore(trackedFile(sibling, "add"));
      const initial = { belt: "team/alpha", agent: "codex", project };

      await first.pin({
        belt: initial.belt,
        project: null,
        madeIn: initial.agent,
      });
      await first.pin({
        belt: initial.belt,
        project,
        madeIn: initial.agent,
      });

      lockStarts.length = 0;
      const addSiblingPin = () =>
        second.pin({
          belt: initial.belt,
          project: sibling,
          madeIn: "claude-code",
        });
      const removeProjectPin = () => first.unpin(initial);
      if (removeFirst) {
        await Promise.all([removeProjectPin(), addSiblingPin()]);
      } else {
        await Promise.all([addSiblingPin(), removeProjectPin()]);
      }
      assert.deepEqual(
        lockStarts,
        removeFirst ? ["remove", "add"] : ["add", "remove"],
      );

      const saved = JSON.parse(
        await readFile(join(settingsDir, "pins.json"), "utf8"),
      );
      assert.deepEqual(saved, {
        format: 1,
        pins: [
          { belt: initial.belt, agent: "codex", project: null },
          {
            belt: initial.belt,
            agent: "claude-code",
            project: sibling,
          },
        ],
      });

      const reopened = openPinStore(nodePinFile(settingsDir, null));
      assert.deepEqual(await reopened.list(), saved.pins);
      assert.deepEqual(await reopened.forSession("codex", null), [
        initial.belt,
      ]);
      assert.deepEqual(await reopened.forSession("codex", project), [
        initial.belt,
      ]);
      assert.deepEqual(await reopened.forSession("codex", sibling), [
        initial.belt,
      ]);
      assert.deepEqual(await reopened.forSession("claude-code", null), []);
      assert.deepEqual(await reopened.forSession("claude-code", project), []);
      assert.deepEqual(await reopened.forSession("claude-code", sibling), [
        initial.belt,
      ]);
    });
  });
}
