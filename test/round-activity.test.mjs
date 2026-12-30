import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";

test("projects persisted events by round, retaining identity, order, and open work", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "round-activity-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const baseFiles = nodeEventFiles();
  const files =
    process.platform === "win32"
      ? {
          ...baseFiles,
          // POSIX mode bits cannot verify private directories on Windows.
          async mkdir(dir) {
            await mkdir(dir, { recursive: true });
          },
        }
      : baseFiles;
  const open = () =>
    openSessionEvents({
      root,
      sessionId: "projection-session",
      files,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    });

  let session = await open();
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "unload", item: skill });
  const before = projectRoundActivity(session.list());
  assert.deepEqual(before, [
    {
      round: 1,
      completed: false,
      userLoads: [skill],
      automaticLoads: [tool],
      unloads: [skill],
      firstUses: [skill, tool],
    },
  ]);

  session = await open();
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });
  const completed = projectRoundActivity(session.list());
  assert.equal(completed[0].completed, true);
  assert.deepEqual(completed[0].userLoads, [skill, skill]);
  assert.equal(completed[1].completed, true);
  assert.deepEqual(completed[1].userLoads, []);
  assert.deepEqual(completed[1].firstUses, []);
  assert.deepEqual(completed[2], {
    round: 3,
    completed: false,
    userLoads: [],
    automaticLoads: [],
    unloads: [],
    firstUses: [],
  });
  assert.deepEqual(before, [
    {
      round: 1,
      completed: false,
      userLoads: [skill],
      automaticLoads: [tool],
      unloads: [skill],
      firstUses: [skill, tool],
    },
  ]);
});
