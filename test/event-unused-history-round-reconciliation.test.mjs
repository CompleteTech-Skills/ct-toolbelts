import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function memoryFiles() {
  const files = new Map();
  return {
    mkdir: async () => {},
    read: async (path) => files.get(path) ?? null,
    append: async (path, text) =>
      files.set(path, (files.get(path) ?? "") + text),
    truncate: async (path, byteLength) => {
      const bytes = Buffer.from(files.get(path) ?? "", "utf8").subarray(
        0,
        byteLength,
      );
      files.set(path, bytes.toString("utf8"));
    },
    withLock: async (_path, action) => action(),
  };
}

test("reopened round activity reconciles shared-ID load lifetimes against the hand-authored timeline", async () => {
  const root = join(tmpdir(), "event-unused-history-round-reconciliation");
  const files = memoryFiles();

  const time = "2026-12-30T12:00:00.000Z";
  const skill = { kind: "skill", id: "shared-item-id" };
  const tool = { kind: "tool", id: "shared-item-id" };
  const sessionId = "synthetic-round-reconciliation";
  const open = () =>
    openSessionEvents({
      root,
      sessionId,
      files,
      now: () => new Date(time),
    });
  let session = await open();

  const timeline = [
    { type: "load", item: skill, cause: "user" },
    { type: "load", item: skill, cause: "automatic" },
    { type: "load", item: tool, cause: "user" },
    { type: "load", item: tool, cause: "automatic" },
    { type: "round-end" },
    { type: "unload", item: skill },
    { type: "unload", item: tool },
    { type: "load", item: skill, cause: "user" },
    { type: "load", item: tool, cause: "user" },
    { type: "round-end" },
    { type: "round-end" },
    { type: "use", item: skill },
    { type: "use", item: tool },
    { type: "unload", item: skill },
    { type: "unload", item: tool },
    { type: "round-end" },
    { type: "load", item: skill, cause: "automatic" },
    { type: "load", item: tool, cause: "automatic" },
    { type: "round-end" },
  ];

  const expected = [
    {
      completedRounds: 1,
      lifetimes: [
        [skill, "user", 1, null, null, 1, null, "open-unused"],
        [tool, "user", 1, null, null, 1, null, "open-unused"],
      ],
      activity: [
        [1, true, [skill, tool], [skill, tool], [], []],
        [2, false, [], [], [], []],
      ],
    },
    {
      completedRounds: 2,
      lifetimes: [
        [skill, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [tool, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [skill, "user", 2, null, null, 0, null, "open-unused"],
        [tool, "user", 2, null, null, 0, null, "open-unused"],
      ],
      activity: [
        [1, true, [skill, tool], [skill, tool], [], []],
        [2, true, [skill, tool], [], [skill, tool], []],
        [3, false, [], [], [], []],
      ],
    },
    {
      completedRounds: 3,
      lifetimes: [
        [skill, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [tool, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [skill, "user", 2, null, null, 0, null, "open-unused"],
        [tool, "user", 2, null, null, 0, null, "open-unused"],
      ],
      activity: [
        [1, true, [skill, tool], [skill, tool], [], []],
        [2, true, [skill, tool], [], [skill, tool], []],
        [3, true, [], [], [], []],
        [4, false, [], [], [], []],
      ],
    },
    {
      completedRounds: 4,
      lifetimes: [
        [skill, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [tool, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [skill, "user", 2, 4, 4, 0, null, "used"],
        [tool, "user", 2, 4, 4, 0, null, "used"],
      ],
      activity: [
        [1, true, [skill, tool], [skill, tool], [], []],
        [2, true, [skill, tool], [], [skill, tool], []],
        [3, true, [], [], [], []],
        [4, true, [], [], [skill, tool], [skill, tool]],
        [5, false, [], [], [], []],
      ],
    },
    {
      completedRounds: 5,
      lifetimes: [
        [skill, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [tool, "user", 1, null, 2, 1, null, "unloaded-unused"],
        [skill, "user", 2, 4, 4, 0, null, "used"],
        [tool, "user", 2, 4, 4, 0, null, "used"],
        [skill, "automatic", 5, null, null, 0, 4, "open-unused"],
        [tool, "automatic", 5, null, null, 0, 4, "open-unused"],
      ],
      activity: [
        [1, true, [skill, tool], [skill, tool], [], []],
        [2, true, [skill, tool], [], [skill, tool], []],
        [3, true, [], [], [], []],
        [4, true, [], [], [skill, tool], [skill, tool]],
        [5, true, [], [skill, tool], [], []],
        [6, false, [], [], [], []],
      ],
    },
  ];

  let checkpoint = 0;
  for (const event of timeline) {
    await session.record(event);
    if (event.type !== "round-end") continue;

    session = await open();
    const history = summarizeUnusedLoadHistory(session.list());
    const activity = projectRoundActivity(session.list());
    const hand = expected[checkpoint++];

    assert.equal(history.completedRounds, hand.completedRounds);
    assert.deepEqual(
      history.lifetimes.map((lifetime) => [
        lifetime.item,
        lifetime.cause,
        lifetime.loadedRound,
        lifetime.usedRound,
        lifetime.unloadedRound,
        lifetime.repeatedLoads,
        lifetime.priorUseRound,
        lifetime.outcome,
      ]),
      hand.lifetimes,
    );
    assert.deepEqual(
      activity.map((round) => [
        round.round,
        round.completed,
        round.userLoads,
        round.automaticLoads,
        round.unloads,
        round.firstUses,
      ]),
      hand.activity,
    );
  }

  assert.equal(checkpoint, expected.length);
});
