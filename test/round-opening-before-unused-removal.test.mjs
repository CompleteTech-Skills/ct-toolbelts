import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { summarizeUseBeforeRemoval } from "../packages/core/src/event-use-before-removal.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const time = "2026-12-30T12:00:00.000Z";
const now = () => new Date(time);

function temporaryFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, size) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(size);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

async function tempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-opening-before-unused-removal-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("round openings and individual removals follow append order across reopened boundaries", async (t) => {
  const root = await tempRoot(t);
  const files = temporaryFiles();
  const sessionId = "synthetic-round-boundary-fixture";
  const first = { kind: "skill", id: "opaque-alpha" };
  const second = { kind: "tool", id: "opaque-beta" };
  const open = () => openSessionEvents({ root, sessionId, files, now });
  const cuts = [];

  let session = await open();
  await session.record({ type: "load", item: first, cause: "user" });
  await session.record({ type: "load", item: second, cause: "user" });
  await session.record({ type: "unload", item: first });
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push(session.list());

  // The first item's automatic reload is removed before the second item's first use.
  await session.record({ type: "load", item: first, cause: "automatic" });
  await session.record({ type: "unload", item: first });
  await session.record({ type: "use", item: second });
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push(session.list());

  // An empty round carries the still-loaded item into the next opening.
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push(session.list());

  // A later individual load starts a new lifetime for the same identity.
  await session.record({ type: "load", item: first, cause: "user" });
  await session.record({ type: "use", item: first });
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push(session.list());

  const logPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const stored = (await readFile(logPath, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(stored, session.list());
  for (const event of stored) {
    assert.deepEqual(
      Object.keys(event).sort(),
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"],
    );
    if (event.item)
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    assert.equal(event.time, time);
  }

  const expectedOpenings = [[], [second], [second], [second]];
  const expectedRemovals = [
    [[first, 1, "user", false]],
    [[first, 2, "automatic", false]],
    [],
    [],
  ];
  for (let index = 0; index < cuts.length; index++) {
    const events = cuts[index];
    const round = index + 1;
    const opening = replayRoundOpeningState(events, round);
    const report = joinRoundUseAndRemoval(events);
    const slice = report.rounds[round - 1];
    assert.deepEqual(
      opening.opening.map((entry) => entry.item),
      expectedOpenings[index],
    );
    assert.deepEqual(
      slice.removals.map((entry) => [
        entry.item,
        entry.removedRound,
        entry.cause,
        entry.usedInInterval,
      ]),
      expectedRemovals[index],
      `round ${round} individual removals should match recorded order`,
    );
    if (round > 1) {
      const previousClosing = replayRoundOpeningState(
        events,
        round - 1,
      ).closing;
      assert.deepEqual(
        opening.opening.map((entry) => entry.item),
        previousClosing.map((entry) => entry.item),
      );
    }
  }

  const finalReport = joinRoundUseAndRemoval(session.list());
  const firstUses = summarizeUseBeforeRemoval(session.list()).intervals.filter(
    (entry) => entry.firstUsedRound !== null,
  );
  assert.deepEqual(
    firstUses.map((entry) => [entry.item, entry.firstUsedRound]),
    [
      [second, 2],
      [first, 4],
    ],
  );
  const automaticRemoval = finalReport.rounds[1].removals[0];
  assert.equal(automaticRemoval.usedInInterval, false);
  assert.equal(automaticRemoval.usedInSession, true);
  assert.equal(automaticRemoval.priorLifetimeUseOnly, false);
});
