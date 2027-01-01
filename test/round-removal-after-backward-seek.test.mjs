import assert from "node:assert/strict";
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
import test from "node:test";
import { createEventRoundSeekLifetime } from "../packages/core/src/event-round-seek-lifetime.ts";
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const startTime = Date.UTC(2026, 11, 30, 12, 0, 0);
const itemKey = (item) => `${item.kind}\0${item.id}`;

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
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

async function createTempFixture(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-removal-backward-seek-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const files = createTempEventFiles();
  let tick = 0;
  const now = () => new Date(startTime + tick++ * 1000);
  const openStore = () => openSessionEvents({ root, sessionId, files, now });
  const filePath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  return { openStore, filePath };
}

function walkActiveLoads(events, requestedRound, references) {
  if (!Number.isSafeInteger(requestedRound) || requestedRound < 1) {
    return { status: "missing" };
  }
  let round = 1;
  const active = new Map();
  for (const entry of events) {
    if (entry.round >= requestedRound) break;
    if (entry.type === "round-end") {
      round += 1;
      continue;
    }
    const key = itemKey(entry.item);
    if (entry.type === "load") {
      if (!active.has(key)) {
        active.set(key, {
          item: entry.item,
          cause: entry.cause,
          loadedRound: entry.round,
        });
      }
    } else if (entry.type === "unload") {
      active.delete(key);
    }
  }
  if (requestedRound > round) {
    return { status: "missing" };
  }
  const status = events.some(
    (entry) => entry.type === "round-end" && entry.round === requestedRound,
  )
    ? "completed"
    : "unfinished";
  return {
    status,
    loads: references.map((item) => ({
      item,
      load: active.get(itemKey(item)) ?? null,
    })),
  };
}

function assertMetadataOnly(events) {
  for (const event of events) {
    const expected =
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(Object.keys(event).sort(), expected);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

function assertSeekAndJoin(events, references) {
  const index = createEventRoundSeekLifetime(events);
  const seekOrder = [5, 3, 1, 4, 2, 6, 5, 2, 3, 1, 0, -1, 4, 1.5, 5];
  for (const round of seekOrder) {
    assert.deepEqual(
      index.getActiveLoads(round, references),
      walkActiveLoads(events, round, references),
    );
  }

  const report = joinRoundUseAndRemoval(events);
  assert.equal(report.completedRounds, 4);
  assert.equal(report.currentRound, 5);
  assert.equal(report.rounds.length, 4);
  assert.notEqual(report.unfinished, null);

  // Round 1: manual load, first use, removal, and same-round automatic reload
  const [round1, round2, round3, round4] = report.rounds;
  assert.equal(round1.removals.length, 1);
  assert.deepEqual(
    {
      qualifiedId: round1.removals[0].qualifiedId,
      lifetime: round1.removals[0].lifetime,
      cause: round1.removals[0].cause,
      loadedRound: round1.removals[0].loadedRound,
      removedRound: round1.removals[0].removedRound,
      loadedAndRemovedInSameRound:
        round1.removals[0].loadedAndRemovedInSameRound,
      carriedFromPreviousRound: round1.removals[0].carriedFromPreviousRound,
      usedInInterval: round1.removals[0].usedInInterval,
      firstUseInIntervalRound: round1.removals[0].firstUseInIntervalRound,
      useCountInInterval: round1.removals[0].useCountInInterval,
      priorLifetimeUseRound: round1.removals[0].priorLifetimeUseRound,
      priorLifetimeUseOnly: round1.removals[0].priorLifetimeUseOnly,
      usedInSession: round1.removals[0].usedInSession,
    },
    {
      qualifiedId: "skill:shared-item",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      removedRound: 1,
      loadedAndRemovedInSameRound: true,
      carriedFromPreviousRound: false,
      usedInInterval: true,
      firstUseInIntervalRound: 1,
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  );

  // Round 2: empty round with no removals
  assert.equal(round2.round, 2);
  assert.equal(round2.removals.length, 0);
  assert.deepEqual(round2.counts, {
    removedItems: 0,
    usedInInterval: 0,
    unusedInInterval: 0,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 0,
    userLoaded: 0,
    automaticLoaded: 0,
    removedBelts: 0,
  });

  // Round 3: automatic reload removed without use in its current lifetime
  assert.equal(round3.removals.length, 1);
  assert.deepEqual(
    {
      qualifiedId: round3.removals[0].qualifiedId,
      lifetime: round3.removals[0].lifetime,
      cause: round3.removals[0].cause,
      loadedRound: round3.removals[0].loadedRound,
      removedRound: round3.removals[0].removedRound,
      loadedAndRemovedInSameRound:
        round3.removals[0].loadedAndRemovedInSameRound,
      carriedFromPreviousRound: round3.removals[0].carriedFromPreviousRound,
      usedInInterval: round3.removals[0].usedInInterval,
      firstUseInIntervalRound: round3.removals[0].firstUseInIntervalRound,
      useCountInInterval: round3.removals[0].useCountInInterval,
      priorLifetimeUseRound: round3.removals[0].priorLifetimeUseRound,
      priorLifetimeUseOnly: round3.removals[0].priorLifetimeUseOnly,
      usedInSession: round3.removals[0].usedInSession,
    },
    {
      qualifiedId: "skill:shared-item",
      lifetime: 2,
      cause: "automatic",
      loadedRound: 1,
      removedRound: 3,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      usedInInterval: false,
      firstUseInIntervalRound: null,
      useCountInInterval: 0,
      priorLifetimeUseRound: 1,
      priorLifetimeUseOnly: true,
      usedInSession: true,
    },
  );

  // Round 4: namesake tool used in its current lifetime before removal
  assert.equal(round4.removals.length, 1);
  assert.deepEqual(
    {
      qualifiedId: round4.removals[0].qualifiedId,
      lifetime: round4.removals[0].lifetime,
      cause: round4.removals[0].cause,
      loadedRound: round4.removals[0].loadedRound,
      removedRound: round4.removals[0].removedRound,
      loadedAndRemovedInSameRound:
        round4.removals[0].loadedAndRemovedInSameRound,
      carriedFromPreviousRound: round4.removals[0].carriedFromPreviousRound,
      usedInInterval: round4.removals[0].usedInInterval,
      firstUseInIntervalRound: round4.removals[0].firstUseInIntervalRound,
      useCountInInterval: round4.removals[0].useCountInInterval,
      priorLifetimeUseRound: round4.removals[0].priorLifetimeUseRound,
      priorLifetimeUseOnly: round4.removals[0].priorLifetimeUseOnly,
      usedInSession: round4.removals[0].usedInSession,
    },
    {
      qualifiedId: "tool:shared-item",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      removedRound: 4,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      usedInInterval: true,
      firstUseInIntervalRound: 3,
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  );

  // Unfinished round 5: namesake tool's same-round automatic reload removed unused
  assert.equal(report.unfinished.round, 5);
  assert.equal(report.unfinished.completed, false);
  assert.equal(report.unfinished.removals.length, 1);
  assert.deepEqual(
    {
      qualifiedId: report.unfinished.removals[0].qualifiedId,
      lifetime: report.unfinished.removals[0].lifetime,
      cause: report.unfinished.removals[0].cause,
      loadedRound: report.unfinished.removals[0].loadedRound,
      removedRound: report.unfinished.removals[0].removedRound,
      loadedAndRemovedInSameRound:
        report.unfinished.removals[0].loadedAndRemovedInSameRound,
      carriedFromPreviousRound:
        report.unfinished.removals[0].carriedFromPreviousRound,
      usedInInterval: report.unfinished.removals[0].usedInInterval,
      firstUseInIntervalRound:
        report.unfinished.removals[0].firstUseInIntervalRound,
      useCountInInterval: report.unfinished.removals[0].useCountInInterval,
      priorLifetimeUseRound:
        report.unfinished.removals[0].priorLifetimeUseRound,
      priorLifetimeUseOnly: report.unfinished.removals[0].priorLifetimeUseOnly,
      usedInSession: report.unfinished.removals[0].usedInSession,
    },
    {
      qualifiedId: "tool:shared-item",
      lifetime: 2,
      cause: "automatic",
      loadedRound: 4,
      removedRound: 5,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      usedInInterval: false,
      firstUseInIntervalRound: null,
      useCountInInterval: 0,
      priorLifetimeUseRound: 3,
      priorLifetimeUseOnly: true,
      usedInSession: true,
    },
  );

  // Cross-check every carried removal against backward lifetime lookup
  const allSlices = [...report.rounds, report.unfinished];
  for (const slice of allSlices) {
    for (const removal of slice.removals) {
      if (removal.carriedFromPreviousRound) {
        const boundary = index.getActiveLoads(removal.removedRound, [
          removal.item,
        ]);
        assert.deepEqual(boundary.loads[0].load, {
          item: removal.item,
          cause: removal.cause,
          loadedRound: removal.loadedRound,
        });
      }
    }
  }

  return report;
}

test("backward and forward seek agrees with event walk and removal join across reopen", async (t) => {
  const { openStore, filePath } = await createTempFixture(
    t,
    "backward-seek-removal",
  );
  const skill = { kind: "skill", id: "shared-item" };
  const tool = { kind: "tool", id: "shared-item" };
  const absent = { kind: "skill", id: "absent-item" };
  const references = [skill, tool, absent];

  const store = await openStore();

  // Round 1: manual load, first use, removal, same-round auto reload, and namesake load
  await store.record({ type: "load", item: skill, cause: "user" });
  await store.record({ type: "use", item: skill });
  await store.record({ type: "unload", item: skill });
  await store.record({ type: "load", item: skill, cause: "automatic" });
  await store.record({ type: "load", item: tool, cause: "user" });
  await store.record({ type: "round-end" });

  // Round 2: empty round
  await store.record({ type: "round-end" });

  // Round 3: duplicate use suppressed, auto-reloaded skill removed, namesake used
  assert.equal(await store.record({ type: "use", item: skill }), null);
  await store.record({ type: "unload", item: skill });
  await store.record({ type: "use", item: tool });
  await store.record({ type: "round-end" });

  // Round 4: namesake removed and reloaded automatically in the same round
  await store.record({ type: "unload", item: tool });
  await store.record({ type: "load", item: tool, cause: "automatic" });
  await store.record({ type: "round-end" });

  // Round 5 (unfinished): namesake auto reload removed without use in its lifetime
  await store.record({ type: "unload", item: tool });

  const eventsBeforeReopen = store.list();
  assertMetadataOnly(eventsBeforeReopen);
  const reportBeforeReopen = assertSeekAndJoin(eventsBeforeReopen, references);

  // Reopen temporary event storage and repeat all checks
  const reopened = await openStore();
  const eventsAfterReopen = reopened.list();
  assert.deepEqual(eventsAfterReopen, eventsBeforeReopen);
  assertMetadataOnly(eventsAfterReopen);
  const reportAfterReopen = assertSeekAndJoin(eventsAfterReopen, references);
  assert.deepEqual(reportAfterReopen, reportBeforeReopen);

  // Verify raw serialized JSONL holds only allowed event fields
  const raw = await readFile(filePath, "utf8");
  const lines = raw.trim().split(/\r?\n/);
  assert.equal(lines.length, eventsBeforeReopen.length);
  assertMetadataOnly(lines.map((line) => JSON.parse(line)));
});

test("incremental append keeps prior backward seeks stable and rejects extra fields", async (t) => {
  const { openStore } = await createTempFixture(t, "backward-seek-append");
  const skill = { kind: "skill", id: "alpha" };
  const store = await openStore();

  await store.record({ type: "load", item: skill, cause: "user" });
  await store.record({ type: "use", item: skill });
  await store.record({ type: "unload", item: skill });
  await store.record({ type: "load", item: skill, cause: "automatic" });
  await store.record({ type: "round-end" });

  const initialEvents = store.list();
  const index = createEventRoundSeekLifetime(initialEvents);
  assert.deepEqual(
    index.getActiveLoads(2, [skill]),
    walkActiveLoads(initialEvents, 2, [skill]),
  );

  // Append an empty round and later removal
  const round2End = await store.record({ type: "round-end" });
  const round3Unload = await store.record({ type: "unload", item: skill });
  index.append(round2End);
  index.append(round3Unload);

  const updatedEvents = store.list();
  for (const round of [3, 1, 2, 4]) {
    assert.deepEqual(
      index.getActiveLoads(round, [skill]),
      walkActiveLoads(updatedEvents, round, [skill]),
    );
  }

  // Reject events carrying conversation text without mutating state
  assert.throws(
    () =>
      index.append({
        type: "load",
        item: skill,
        cause: "user",
        time: "2026-12-30T12:05:00.000Z",
        round: 3,
        text: "private message",
      }),
    TypeError,
  );
  assert.deepEqual(
    index.getActiveLoads(3, [skill]),
    walkActiveLoads(updatedEvents, 3, [skill]),
  );

  const report = joinRoundUseAndRemoval(updatedEvents);
  assert.equal(report.rounds[0].removals[0].usedInInterval, true);
  assert.equal(report.rounds[0].removals[0].priorLifetimeUseOnly, false);
  assert.equal(report.rounds[1].removals.length, 0);
  assert.equal(report.unfinished.removals[0].usedInInterval, false);
  assert.equal(report.unfinished.removals[0].priorLifetimeUseOnly, true);
});
