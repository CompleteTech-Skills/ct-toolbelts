import assert from "node:assert/strict";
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
import test from "node:test";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const sharedSkill = { kind: "skill", id: "shared-item" };
const sharedTool = { kind: "tool", id: "shared-item" };
const otherSkill = { kind: "skill", id: "other-item" };
const absentBelt = { kind: "belt", id: "shared-item" };
const checkedItems = [sharedSkill, sharedTool, otherSkill, absentBelt];

const filters = [
  undefined,
  { action: "load" },
  { action: "load", cause: "user" },
  { action: "load", cause: "automatic" },
  { action: "first-use" },
  { action: "unload" },
];

const directions = ["previous", "next"];

function createFixtureFiles() {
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
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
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

async function createEventStore(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "item-round-seek-catchup-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const files = createFixtureFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  return {
    open: () => openSessionEvents({ root, sessionId, files, now }),
  };
}

function enumerateExpected(history, item, fromRound, direction, filter) {
  if (!Number.isSafeInteger(fromRound) || fromRound < 0) {
    return { status: "missing" };
  }
  const byRound = new Map();
  for (const event of history) {
    const entry = byRound.get(event.round) ?? { events: [], completed: false };
    if (event.type === "round-end") {
      entry.completed = true;
    } else if (event.item.kind === item.kind && event.item.id === item.id) {
      const matches =
        !filter ||
        filter.action === undefined ||
        (filter.action === "load" &&
          event.type === "load" &&
          (!filter.cause || event.cause === filter.cause)) ||
        (filter.action === "first-use" && event.type === "use") ||
        (filter.action === "unload" && event.type === "unload");
      if (matches) entry.events.push(event);
    }
    byRound.set(event.round, entry);
  }
  const rounds = [...byRound.keys()].sort((a, b) => a - b);
  if (direction === "previous") rounds.reverse();
  for (const round of rounds) {
    if (direction === "previous" ? round >= fromRound : round <= fromRound) {
      continue;
    }
    const entry = byRound.get(round);
    if (entry.events.length > 0) {
      return {
        status: entry.completed ? "completed" : "unfinished",
        round,
        events: entry.events,
      };
    }
  }
  return { status: "missing" };
}

function assertMatchesExpected(seek, history, freshSeek, label) {
  const maxRound = history.reduce(
    (highest, event) => Math.max(highest, event.round),
    0,
  );
  const boundaries = [-1, 1.5, Number.NaN];
  for (let round = 0; round <= maxRound + 2; round++) {
    boundaries.push(round);
  }

  for (const item of checkedItems) {
    for (const filter of filters) {
      for (const direction of directions) {
        for (const fromRound of boundaries) {
          const expected = enumerateExpected(
            history,
            item,
            fromRound,
            direction,
            filter,
          );
          const actual = seek[direction](item, fromRound, filter);
          const context = `${label}: ${direction} ${item.kind}:${item.id} from ${String(fromRound)} filter=${JSON.stringify(filter)}`;
          assert.deepEqual(actual, expected, context);
          assert.deepEqual(
            freshSeek[direction](item, fromRound, filter),
            expected,
            `${context} (fresh)`,
          );
        }
      }
    }
  }
}

test("incremental item round seek matches freshly opened history across chunked catch-up", async (t) => {
  const store = await createEventStore(t, "synthetic-seek-catchup");
  const writer = await store.open();
  const consumer = await store.open();

  // Round 1 (completed): user load/unload of shared skill, automatic load of shared tool.
  await writer.record({ type: "load", item: sharedSkill, cause: "user" });
  await writer.record({ type: "unload", item: sharedSkill });
  await writer.record({ type: "load", item: sharedTool, cause: "automatic" });
  await writer.record({ type: "round-end" });

  // Round 2 starts with an automatic reload of sharedSkill; stop delivery before its first use.
  await writer.record({ type: "load", item: sharedSkill, cause: "automatic" });

  const initialCatchup = await catchUpSessionEvents({
    events: consumer,
    checkpoint: [],
  });
  assert.equal(initialCatchup.rebuildRequired, false);
  assert.equal(initialCatchup.newEvents.length, 5);

  const delivered = [...initialCatchup.newEvents];
  const incrementalSeek = createEventItemRoundSeek(delivered);
  assertMatchesExpected(
    incrementalSeek,
    delivered,
    createEventItemRoundSeek((await store.open()).list()),
    "stopped after round 2 reload",
  );

  // Writer records the rest of round 2, rounds 3 and 4, and a final unfinished round 5.
  await writer.record({ type: "use", item: sharedSkill });
  await writer.record({ type: "load", item: sharedTool, cause: "user" });
  await writer.record({ type: "use", item: sharedTool });
  await writer.record({ type: "unload", item: sharedTool });
  await writer.record({ type: "round-end" });

  await writer.record({ type: "unload", item: sharedSkill });
  await writer.record({ type: "load", item: sharedSkill, cause: "user" });
  await writer.record({ type: "load", item: otherSkill, cause: "automatic" });
  await writer.record({ type: "round-end" });

  await writer.record({ type: "use", item: otherSkill });
  await writer.record({ type: "unload", item: otherSkill });
  await writer.record({ type: "round-end" });

  await writer.record({ type: "load", item: sharedSkill, cause: "automatic" });
  await writer.record({ type: "load", item: sharedTool, cause: "automatic" });
  await writer.record({ type: "unload", item: sharedTool });

  const caughtUp = await catchUpSessionEvents({
    events: consumer,
    checkpoint: initialCatchup.checkpoint,
  });
  assert.equal(caughtUp.rebuildRequired, false);
  const pending = caughtUp.newEvents;

  // Chunks end on either side of round completion, including a round-end-only chunk.
  const chunks = [
    { label: "before round 2 end (after reload use)", count: 2 },
    { label: "across round 2 end", count: 3 },
    { label: "before round 3 end", count: 3 },
    { label: "round 3 end only", count: 1 },
    { label: "before round 4 end", count: 2 },
    { label: "round 4 end and unfinished round 5", count: 4 },
  ];

  let offset = 0;
  for (const chunk of chunks) {
    const slice = pending.slice(offset, offset + chunk.count);
    assert.equal(slice.length, chunk.count, `chunk size for ${chunk.label}`);
    offset += chunk.count;
    for (const event of slice) {
      delivered.push(event);
      incrementalSeek.append(event);
    }

    const freshSeek = createEventItemRoundSeek(delivered);
    assertMatchesExpected(incrementalSeek, delivered, freshSeek, chunk.label);

    // After the round-3-end-only chunk, completion must be visible without another item action.
    if (chunk.label === "round 3 end only") {
      const skillRound3 = incrementalSeek.previous(sharedSkill, 4, {
        action: "load",
        cause: "user",
      });
      assert.equal(skillRound3.status, "completed");
      assert.equal(skillRound3.round, 3);
      assert.equal(skillRound3.events.length, 1);

      const otherRound3 = incrementalSeek.next(otherSkill, 2, {
        action: "load",
        cause: "automatic",
      });
      assert.equal(otherRound3.status, "completed");
      assert.equal(otherRound3.round, 3);
      assert.equal(otherRound3.events.length, 1);
    }
  }
  assert.equal(offset, pending.length);

  // Compare final incremental seek against a freshly opened local event store.
  const freshlyOpened = await store.open();
  assert.deepEqual(delivered, freshlyOpened.list());
  assertMatchesExpected(
    incrementalSeek,
    freshlyOpened.list(),
    createEventItemRoundSeek(freshlyOpened.list()),
    "final against freshly opened store",
  );

  // Confirm round 5 remains unfinished while round 2 sharedSkill use is completed.
  assert.equal(incrementalSeek.previous(sharedSkill, 6).status, "unfinished");
  assert.equal(incrementalSeek.previous(sharedSkill, 6).round, 5);
  assert.equal(
    incrementalSeek.next(sharedSkill, 1, { action: "first-use" }).status,
    "completed",
  );
  assert.equal(
    incrementalSeek.next(sharedSkill, 1, { action: "first-use" }).round,
    2,
  );
});

test("round completion becomes visible on shared identifiers with no further item action", async (t) => {
  const store = await createEventStore(t, "synthetic-completion-only");
  const writer = await store.open();
  const consumer = await store.open();

  await writer.record({ type: "load", item: sharedSkill, cause: "automatic" });
  await writer.record({ type: "load", item: sharedTool, cause: "user" });

  const first = await catchUpSessionEvents({
    events: consumer,
    checkpoint: [],
  });
  const seek = createEventItemRoundSeek(first.newEvents);

  assert.equal(seek.next(sharedSkill, 0).status, "unfinished");
  assert.equal(seek.previous(sharedTool, 2).status, "unfinished");

  await writer.record({ type: "round-end" });
  const second = await catchUpSessionEvents({
    events: consumer,
    checkpoint: first.checkpoint,
  });
  assert.equal(second.rebuildRequired, false);
  assert.deepEqual(
    second.newEvents.map((event) => event.type),
    ["round-end"],
  );
  for (const event of second.newEvents) seek.append(event);

  const freshSeek = createEventItemRoundSeek((await store.open()).list());
  for (const item of [sharedSkill, sharedTool]) {
    assert.deepEqual(
      seek.next(item, 0),
      freshSeek.next(item, 0),
      `next ${item.kind}:${item.id}`,
    );
    assert.equal(seek.next(item, 0).status, "completed");
    assert.deepEqual(
      seek.previous(item, 2),
      freshSeek.previous(item, 2),
      `previous ${item.kind}:${item.id}`,
    );
    assert.equal(seek.previous(item, 2).status, "completed");
  }
});
