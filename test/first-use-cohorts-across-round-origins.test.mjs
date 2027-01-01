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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const EQUAL_TIME = "2026-12-30T12:00:00.000Z";
const equalClock = () => new Date(EQUAL_TIME);

const SHARED_ID = "shared-identity";
const BELT_ITEM = Object.freeze({ kind: "belt", id: SHARED_ID });
const SKILL_ITEM = Object.freeze({ kind: "skill", id: SHARED_ID });
const TOOL_ITEM = Object.freeze({ kind: "tool", id: "companion-tool" });
const UNFINISHED_USED_ITEM = Object.freeze({
  kind: "skill",
  id: "unfinished-used",
});
const UNFINISHED_IDLE_ITEM = Object.freeze({
  kind: "belt",
  id: "unfinished-idle",
});

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function createTempRoot(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await rm(root, { recursive: true, force: true });
        return;
      } catch (error) {
        if (error?.code !== "ENOTEMPTY" || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function assertMetadataOnlyEvents(events) {
  const allowedKinds = new Set(["skill", "tool", "belt"]);
  const allowedCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(allowedCauses.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`Unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(allowedKinds.has(event.item.kind), true);
      assert.equal(typeof event.item.id, "string");
      assert.ok(event.item.id.length > 0);
    }

    assert.equal(event.time, EQUAL_TIME);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

function readJsonl(raw) {
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

test("reconciles cohorts and origin comparisons from a recorded log with equal timestamps and suppressed reuse", async (t) => {
  const root = await createTempRoot(t, "first-use-cohorts-origins-recorded-");
  const files = createTempEventFiles();
  const sessionId = "synthetic-cohorts-origins-recorded";
  const openStore = () =>
    openSessionEvents({ root, sessionId, files, now: equalClock });

  const session = await openStore();

  // Round 1: manual load of belt and same-id skill (different kinds), plus an automatic tool.
  await session.record({ type: "load", item: BELT_ITEM, cause: "user" });
  await session.record({ type: "load", item: SKILL_ITEM, cause: "user" });
  await session.record({ type: "load", item: TOOL_ITEM, cause: "automatic" });
  await session.record({ type: "use", item: SKILL_ITEM });
  await session.record({ type: "round-end" });
  const afterRound1 = structuredClone(session.list());

  // Round 2: idle round; belt waits without any use or unload.
  await session.record({ type: "round-end" });
  const afterRound2 = structuredClone(session.list());

  // Round 3: belt gets its first use (from round 1 user load), then unloads and reloads automatically.
  // The tool also gets its first use in round 3 so round 3 has both user and automatic origins.
  await session.record({ type: "use", item: BELT_ITEM });
  await session.record({ type: "unload", item: BELT_ITEM });
  await session.record({ type: "load", item: BELT_ITEM, cause: "automatic" });
  // Recorder suppresses a second first-use event for an already-used identity.
  const suppressedReuse = await session.record({
    type: "use",
    item: BELT_ITEM,
  });
  assert.equal(suppressedReuse, null);
  await session.record({ type: "use", item: TOOL_ITEM });
  await session.record({ type: "round-end" });
  const afterRound3 = structuredClone(session.list());

  // Round 4: unfinished activity kept separate from completed rounds 1..3.
  await session.record({
    type: "load",
    item: UNFINISHED_USED_ITEM,
    cause: "automatic",
  });
  await session.record({ type: "use", item: UNFINISHED_USED_ITEM });
  await session.record({
    type: "load",
    item: UNFINISHED_IDLE_ITEM,
    cause: "user",
  });

  const fullEvents = session.list();
  assertMetadataOnlyEvents(fullEvents);

  // Confirm the persisted JSONL log contains no session id or conversation payload.
  const rawLog = await readFile(sessionFilePath(root, sessionId), "utf8");
  assert.equal(rawLog.includes(sessionId), false);
  const replayedFromDisk = readJsonl(rawLog);
  assert.deepEqual(replayedFromDisk, fullEvents);
  assertMetadataOnlyEvents(replayedFromDisk);

  // Reopen the store from disk and compare completed prefixes.
  const reopened = await openStore();
  assert.deepEqual(reopened.list(), fullEvents);

  for (const [label, prefix, prevRound, currRound] of [
    ["rounds 1->2", afterRound2, 1, 2],
    ["rounds 1->3", afterRound3, 1, 3],
    ["rounds 2->3", afterRound3, 2, 3],
  ]) {
    const diskPrefix = replayedFromDisk.filter((e) => e.round <= currRound);
    assert.deepEqual(diskPrefix, prefix, `${label}: disk prefix mismatch`);
    assert.deepEqual(
      summarizeRoundFirstUseCohorts(prefix),
      summarizeRoundFirstUseCohorts(diskPrefix),
      `${label}: cohort replay mismatch`,
    );
    assert.deepEqual(
      summarizeRoundFirstUseOriginChanges(prefix, prevRound, currRound),
      summarizeRoundFirstUseOriginChanges(diskPrefix, prevRound, currRound),
      `${label}: origin change replay mismatch`,
    );
  }

  // Round 1->2: skill was used in round 1; belt and tool are still awaiting first use.
  const r1ToR2 = summarizeRoundFirstUseOriginChanges(afterRound2, 1, 2);
  assert.deepEqual(r1ToR2.rounds, [
    {
      round: 1,
      groups: [{ cause: "user", loadedRound: 1, items: [SKILL_ITEM] }],
    },
    {
      round: 2,
      groups: [],
    },
  ]);
  assert.deepEqual(r1ToR2.changes, {
    added: [],
    removed: [{ item: SKILL_ITEM, cause: "user", loadedRound: 1 }],
    returningWithChangedCause: [],
  });
  assert.deepEqual(r1ToR2.unresolved, [
    {
      item: BELT_ITEM,
      cause: "user",
      loadedRound: 1,
      reason: "awaiting-first-use",
    },
    {
      item: TOOL_ITEM,
      cause: "automatic",
      loadedRound: 1,
      reason: "awaiting-first-use",
    },
  ]);

  // Completed prefix after round 1 should still agree when replayed directly.
  assert.deepEqual(summarizeRoundFirstUseCohorts(afterRound1), [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 1,
    },
    {
      round: 1,
      cause: "user",
      loaded: 2,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 1,
    },
  ]);

  // Full history including unfinished round 4: completed rounds 1->3 stay intact,
  // while round 4 activity is separated into unresolved.
  const cohortsFull = summarizeRoundFirstUseCohorts(fullEvents);
  assert.deepEqual(cohortsFull, [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 1,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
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
      round: 3,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 1,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 4,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 4,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 1,
    },
  ]);

  const originsFull = summarizeRoundFirstUseOriginChanges(fullEvents, 1, 3);
  assert.deepEqual(originsFull.rounds, [
    {
      round: 1,
      groups: [{ cause: "user", loadedRound: 1, items: [SKILL_ITEM] }],
    },
    {
      round: 3,
      groups: [
        { cause: "user", loadedRound: 1, items: [BELT_ITEM] },
        { cause: "automatic", loadedRound: 1, items: [TOOL_ITEM] },
      ],
    },
  ]);
  assert.deepEqual(originsFull.changes, {
    added: [
      { item: BELT_ITEM, cause: "user", loadedRound: 1 },
      { item: TOOL_ITEM, cause: "automatic", loadedRound: 1 },
    ],
    removed: [{ item: SKILL_ITEM, cause: "user", loadedRound: 1 }],
    returningWithChangedCause: [],
  });
  assert.deepEqual(originsFull.unresolved, [
    {
      item: BELT_ITEM,
      cause: "automatic",
      loadedRound: 3,
      reason: "awaiting-first-use",
    },
    {
      item: UNFINISHED_USED_ITEM,
      cause: "automatic",
      loadedRound: 4,
      reason: "unfinished-first-use",
    },
    {
      item: UNFINISHED_IDLE_ITEM,
      cause: "user",
      loadedRound: 4,
      reason: "awaiting-first-use",
    },
  ]);

  // Refused query for the unfinished round has no side effects.
  const snapshotBeforeThrow = structuredClone(fullEvents);
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(fullEvents, 3, 4),
    TypeError,
  );
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(fullEvents, 3, 3),
    TypeError,
  );
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(fullEvents, 0, 1),
    TypeError,
  );
  assert.deepEqual(fullEvents, snapshotBeforeThrow);
});

test("reconciles per-lifetime origin change across reload with equal timestamps and temporary log replay", async (t) => {
  const root = await createTempRoot(t, "first-use-cohorts-origins-replay-");
  const files = createTempEventFiles();
  const sessionId = "synthetic-cohorts-origins-reload-use";
  const logPath = sessionFilePath(root, sessionId);

  const load = (item, cause, round) => ({
    type: "load",
    item,
    cause,
    round,
    time: EQUAL_TIME,
  });
  const use = (item, round) => ({
    type: "use",
    item,
    round,
    time: EQUAL_TIME,
  });
  const unload = (item, round) => ({
    type: "unload",
    item,
    round,
    time: EQUAL_TIME,
  });
  const end = (round) => ({
    type: "round-end",
    round,
    time: EQUAL_TIME,
  });

  // Synthetic sequence with equal timestamps on every event:
  // - Round 1: manual load of belt and same-id skill; skill used immediately; belt waits.
  // - Round 2: idle round; belt remains loaded and unused.
  // - Round 3: belt gets its first use pointing to the round 1 user load, then unloads.
  // - Round 4: belt is automatically reloaded and used again in round 4 (same identity, new lifetime).
  // - Round 5: unfinished activity (one used item, one awaiting item) without round-end.
  const events = [
    load(BELT_ITEM, "user", 1),
    load(SKILL_ITEM, "user", 1),
    use(SKILL_ITEM, 1),
    end(1),
    end(2),
    use(BELT_ITEM, 3),
    unload(BELT_ITEM, 3),
    end(3),
    load(BELT_ITEM, "automatic", 4),
    use(BELT_ITEM, 4),
    end(4),
    load(UNFINISHED_USED_ITEM, "automatic", 5),
    use(UNFINISHED_USED_ITEM, 5),
    load(UNFINISHED_IDLE_ITEM, "user", 5),
  ];

  // Persist to temporary JSONL log and replay via openSessionEvents.
  await writeFile(
    logPath,
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
  const replayedStore = await openSessionEvents({
    root,
    sessionId,
    files,
    now: equalClock,
  });
  const replayedEvents = replayedStore.list();
  assert.deepEqual(replayedEvents, events);
  assertMetadataOnlyEvents(replayedEvents);

  // Completed prefix after round 4 matches direct replay from the temporary event log.
  const completedPrefix = replayedEvents.filter((e) => e.round <= 4);
  const cohortsFromPrefix = summarizeRoundFirstUseCohorts(completedPrefix);
  const cohortsFromFull = summarizeRoundFirstUseCohorts(replayedEvents);

  // Cohorts for completed rounds 1 and 4 are identical whether unfinished round 5 is present or not.
  assert.deepEqual(
    cohortsFromFull.filter((c) => c.round <= 4),
    cohortsFromPrefix,
  );
  assert.deepEqual(cohortsFromPrefix, [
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
      round: 4,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 1,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);

  // Unfinished round 5 is kept strictly in round 5 cohorts and unresolved origin entries.
  assert.deepEqual(
    cohortsFromFull.filter((c) => c.round === 5),
    [
      {
        round: 5,
        cause: "automatic",
        loaded: 1,
        usedInLoadRound: 1,
        usedLater: 0,
        usedBeforeLoad: 0,
        unloadedWithoutUse: 0,
        awaitingUse: 0,
      },
      {
        round: 5,
        cause: "user",
        loaded: 1,
        usedInLoadRound: 0,
        usedLater: 0,
        usedBeforeLoad: 0,
        unloadedWithoutUse: 0,
        awaitingUse: 1,
      },
    ],
  );

  // Origin comparison between completed rounds 3 and 4 agrees between completed prefix and full log:
  // - Round 3 attributes the belt's first use to the manual load from round 1 (not idle round 2).
  // - Round 4 attributes the reloaded belt's first use to the automatic load from round 4.
  // - The same-id skill is unaffected and does not collide with the belt member.
  const originsPrefix = summarizeRoundFirstUseOriginChanges(
    completedPrefix,
    3,
    4,
  );
  const originsFull = summarizeRoundFirstUseOriginChanges(replayedEvents, 3, 4);

  assert.deepEqual(originsPrefix.rounds, [
    {
      round: 3,
      groups: [{ cause: "user", loadedRound: 1, items: [BELT_ITEM] }],
    },
    {
      round: 4,
      groups: [{ cause: "automatic", loadedRound: 4, items: [BELT_ITEM] }],
    },
  ]);
  assert.deepEqual(originsPrefix.changes, {
    added: [],
    removed: [],
    returningWithChangedCause: [
      {
        item: BELT_ITEM,
        previousCause: "user",
        previousLoadedRound: 1,
        currentCause: "automatic",
        currentLoadedRound: 4,
      },
    ],
  });
  assert.deepEqual(originsPrefix.unresolved, []);

  assert.deepEqual(originsFull.rounds, originsPrefix.rounds);
  assert.deepEqual(originsFull.changes, originsPrefix.changes);
  assert.deepEqual(originsFull.unresolved, [
    {
      item: UNFINISHED_USED_ITEM,
      cause: "automatic",
      loadedRound: 5,
      reason: "unfinished-first-use",
    },
    {
      item: UNFINISHED_IDLE_ITEM,
      cause: "user",
      loadedRound: 5,
      reason: "awaiting-first-use",
    },
  ]);

  // Every cohort row obeys load accounting conservation.
  for (const cohort of cohortsFromFull) {
    assert.equal(
      cohort.loaded,
      cohort.usedInLoadRound +
        cohort.usedLater +
        cohort.usedBeforeLoad +
        cohort.unloadedWithoutUse +
        cohort.awaitingUse,
    );
  }
});
