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
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";

function eventFiles() {
  const files = nodeEventFiles();
  return process.platform === "win32"
    ? {
        ...files,
        // Windows cannot verify the POSIX mode bits used by the default adapter.
        async mkdir(path) {
          await mkdir(path, { recursive: true });
        },
      }
    : files;
}

test("event consumers preserve kind identity across colliding IDs and replay", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-kind-collision-")),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const events = await openSessionEvents({
    root,
    sessionId: "synthetic-kind-collision",
    files: eventFiles(),
    now: () => new Date("2027-01-01T00:00:00.000Z"),
  });
  t.after(async () => rm(root, { recursive: true, force: true }));

  const belt = { kind: "belt", id: "shared" };
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  await events.record({ type: "load", item: belt, cause: "user" });
  await events.record({ type: "load", item: skill, cause: "automatic" });
  await events.record({ type: "load", item: tool, cause: "user" });
  await events.record({ type: "use", item: belt });
  await events.record({ type: "round-end" });

  await events.record({ type: "unload", item: skill });
  await events.record({ type: "load", item: skill, cause: "automatic" });
  await events.record({ type: "use", item: tool });
  await events.record({ type: "round-end" });

  await events.record({ type: "use", item: skill });
  await events.record({ type: "unload", item: belt });
  await events.record({ type: "unload", item: tool });
  await events.record({ type: "load", item: belt, cause: "automatic" });

  const reopened = await openSessionEvents({
    root,
    sessionId: "synthetic-kind-collision",
    files: eventFiles(),
    now: () => new Date("2027-01-01T00:00:00.000Z"),
  });
  const history = reopened.list();
  assert.ok(
    history.every((event) => event.time === "2027-01-01T00:00:00.000Z"),
  );

  assert.deepEqual(projectRoundActivity(history), [
    {
      round: 1,
      completed: true,
      userLoads: [belt, tool],
      automaticLoads: [skill],
      unloads: [],
      firstUses: [belt],
    },
    {
      round: 2,
      completed: true,
      userLoads: [],
      automaticLoads: [skill],
      unloads: [skill],
      firstUses: [tool],
    },
    {
      round: 3,
      completed: false,
      userLoads: [],
      automaticLoads: [belt],
      unloads: [belt, tool],
      firstUses: [skill],
    },
  ]);

  assert.deepEqual(summarizeRoundFirstUseCohorts(history), [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 1,
      awaitingUse: 0,
    },
    {
      round: 1,
      cause: "user",
      loaded: 2,
      usedInLoadRound: 1,
      usedLater: 1,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 2,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 1,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 3,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 1,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);

  const summary = summarizeUnusedLoadHistory(history);
  assert.equal(summary.completedRounds, 2);
  assert.equal(summary.currentRound, 3);
  assert.equal(summary.unfinishedRound, true);
  assert.deepEqual(
    summary.lifetimes.map((lifetime) => ({
      kind: lifetime.item.kind,
      id: lifetime.item.id,
      cause: lifetime.cause,
      loadedRound: lifetime.loadedRound,
      usedRound: lifetime.usedRound,
      unloadedRound: lifetime.unloadedRound,
      outcome: lifetime.outcome,
    })),
    [
      {
        kind: "belt",
        id: "shared",
        cause: "user",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 3,
        outcome: "used",
      },
      {
        kind: "skill",
        id: "shared",
        cause: "automatic",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 2,
        outcome: "unloaded-unused",
      },
      {
        kind: "tool",
        id: "shared",
        cause: "user",
        loadedRound: 1,
        usedRound: 2,
        unloadedRound: 3,
        outcome: "used",
      },
      {
        kind: "skill",
        id: "shared",
        cause: "automatic",
        loadedRound: 2,
        usedRound: 3,
        unloadedRound: null,
        outcome: "open-used",
      },
      {
        kind: "belt",
        id: "shared",
        cause: "automatic",
        loadedRound: 3,
        usedRound: null,
        unloadedRound: null,
        outcome: "open-unused",
      },
    ],
  );
});
