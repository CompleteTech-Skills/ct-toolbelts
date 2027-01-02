import test from "node:test";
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
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const sharedId = "shared-kind-exchange";
const skill = { kind: "skill", id: sharedId };
const tool = { kind: "tool", id: sharedId };
const validKinds = new Set(["skill", "tool", "belt"]);
const validCauses = new Set(["user", "automatic"]);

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

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "first-use-origin-kind-exchange-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function makeClock(startIso = "2026-12-30T12:00:00.000Z") {
  let ms = Date.parse(startIso);
  return () => {
    const current = new Date(ms);
    ms += 1000;
    return current;
  };
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function assertPersistedEventFields(rawText, expectedId) {
  assert.equal(rawText.endsWith("\n"), true);
  const lines = rawText.trimEnd().split(/\r?\n/);
  const records = lines.map((line) => JSON.parse(line));
  for (const record of records) {
    assert.equal(typeof record, "object");
    assert.notEqual(record, null);
    assert.equal(Array.isArray(record), false);

    if (record.type === "round-end") {
      assert.deepEqual(Object.keys(record).sort(), ["round", "time", "type"]);
    } else if (record.type === "load") {
      assert.deepEqual(Object.keys(record).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(validCauses.has(record.cause), true);
    } else if (record.type === "use" || record.type === "unload") {
      assert.deepEqual(Object.keys(record).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`unexpected event type: ${String(record.type)}`);
    }

    if ("item" in record) {
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(record.item.kind), true);
      assert.equal(record.item.id, expectedId);
    }

    assert.equal(typeof record.time, "string");
    assert.equal(new Date(record.time).toISOString(), record.time);
    assert.equal(Number.isSafeInteger(record.round) && record.round >= 1, true);
  }
  return records;
}

const makeTime = (second) =>
  `2026-12-30T12:00:${String(second).padStart(2, "0")}.000Z`;
const load = (item, cause, round, second) => ({
  type: "load",
  item,
  cause,
  round,
  time: makeTime(second),
});
const use = (item, round, second) => ({
  type: "use",
  item,
  round,
  time: makeTime(second),
});
const unload = (item, round, second) => ({
  type: "unload",
  item,
  round,
  time: makeTime(second),
});
const roundEnd = (round, second) => ({
  type: "round-end",
  round,
  time: makeTime(second),
});

test("persisted session log separates shared-ID skill and tool after cause reversal and reopen", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-kind-exchange-session";
  const clock = makeClock();
  const reopen = () =>
    openSessionEvents({ root, sessionId, files, now: clock });

  // Round 1: load skill (user) and tool (automatic), use only skill, remove both.
  let session = await reopen();
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  const firstSkillUse = await session.record({ type: "use", item: skill });
  assert.notEqual(firstSkillUse, null);
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });

  // Round 2: reload both with user/automatic causes reversed, leave tool's first use in unfinished round.
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: tool, cause: "user" });
  const suppressedSkillUse = await session.record({ type: "use", item: skill });
  assert.equal(suppressedSkillUse, null);
  const firstToolUse = await session.record({ type: "use", item: tool });
  assert.notEqual(firstToolUse, null);

  const historyBeforeReopen = summarizeUnusedLoadHistory(session.list());
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(session.list(), 1, 2),
    TypeError,
  );

  // Reopen before completing round 2.
  session = await reopen();
  const historyAfterReopen = summarizeUnusedLoadHistory(session.list());
  assert.deepEqual(historyAfterReopen, historyBeforeReopen);
  assert.equal(historyAfterReopen.completedRounds, 1);
  assert.equal(historyAfterReopen.currentRound, 2);
  assert.equal(historyAfterReopen.unfinishedRound, true);
  assert.deepEqual(
    historyAfterReopen.lifetimes.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      usedRound: entry.usedRound,
      unloadedRound: entry.unloadedRound,
      priorUseRound: entry.priorUseRound,
      outcome: entry.outcome,
    })),
    [
      {
        item: skill,
        cause: "user",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item: tool,
        cause: "automatic",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 1,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: skill,
        cause: "automatic",
        loadedRound: 2,
        usedRound: null,
        unloadedRound: null,
        priorUseRound: 1,
        outcome: "open-unused",
      },
      {
        item: tool,
        cause: "user",
        loadedRound: 2,
        usedRound: 2,
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-used",
      },
    ],
  );
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(session.list(), 1, 2),
    TypeError,
  );

  // Complete round 2 and reopen again.
  await session.record({ type: "round-end" });
  const beforeFinalReopen = session.list();
  session = await reopen();
  const events = session.list();
  assert.deepEqual(events, beforeFinalReopen);

  const completedHistory = summarizeUnusedLoadHistory(events);
  const originChanges = summarizeRoundFirstUseOriginChanges(events, 1, 2);
  assert.equal(completedHistory.completedRounds, 2);
  assert.equal(completedHistory.currentRound, 3);
  assert.equal(completedHistory.unfinishedRound, false);

  assert.deepEqual(originChanges, {
    rounds: [
      {
        round: 1,
        groups: [{ cause: "user", loadedRound: 1, items: [skill] }],
      },
      {
        round: 2,
        groups: [{ cause: "user", loadedRound: 2, items: [tool] }],
      },
    ],
    changes: {
      added: [{ item: tool, cause: "user", loadedRound: 2 }],
      removed: [{ item: skill, cause: "user", loadedRound: 1 }],
      returningWithChangedCause: [],
    },
    unresolved: [
      {
        item: skill,
        cause: "automatic",
        loadedRound: 2,
        reason: "awaiting-first-use",
      },
    ],
  });

  // Cross-check every unresolved entry against openUnused lifetimes.
  assert.deepEqual(
    originChanges.unresolved.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
    })),
    completedHistory.openUnused.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
    })),
  );

  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const persisted = assertPersistedEventFields(rawText, sharedId);
  assert.deepEqual(persisted, events);
  assert.equal(persisted.length, 10);
});

test("returning items keep exact kind, originating round, and cause across cause exchange and unfinished round", () => {
  const unfinishedEvents = [
    load(skill, "user", 1, 0),
    load(tool, "automatic", 1, 1),
    use(skill, 1, 2),
    unload(skill, 1, 3),
    unload(tool, 1, 4),
    roundEnd(1, 5),

    load(skill, "automatic", 2, 6),
    load(tool, "user", 2, 7),
    use(skill, 2, 8),
    use(tool, 2, 9),
    roundEnd(2, 10),

    unload(skill, 3, 11),
    unload(tool, 3, 12),
    load(skill, "user", 3, 13),
    load(tool, "automatic", 3, 14),
    use(tool, 3, 15),
  ];

  const unfinishedHistory = summarizeUnusedLoadHistory(unfinishedEvents);
  const beforeComplete = summarizeRoundFirstUseOriginChanges(
    unfinishedEvents,
    1,
    2,
  );
  assert.equal(unfinishedHistory.completedRounds, 2);
  assert.equal(unfinishedHistory.unfinishedRound, true);
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(unfinishedEvents, 2, 3),
    TypeError,
  );

  assert.deepEqual(beforeComplete, {
    rounds: [
      {
        round: 1,
        groups: [{ cause: "user", loadedRound: 1, items: [skill] }],
      },
      {
        round: 2,
        groups: [
          { cause: "automatic", loadedRound: 2, items: [skill] },
          { cause: "user", loadedRound: 2, items: [tool] },
        ],
      },
    ],
    changes: {
      added: [{ item: tool, cause: "user", loadedRound: 2 }],
      removed: [],
      returningWithChangedCause: [
        {
          item: skill,
          previousCause: "user",
          previousLoadedRound: 1,
          currentCause: "automatic",
          currentLoadedRound: 2,
        },
      ],
    },
    unresolved: [
      {
        item: skill,
        cause: "user",
        loadedRound: 3,
        reason: "awaiting-first-use",
      },
      {
        item: tool,
        cause: "automatic",
        loadedRound: 3,
        reason: "unfinished-first-use",
      },
    ],
  });

  const completedEvents = [...unfinishedEvents, roundEnd(3, 16)];
  const completedHistory = summarizeUnusedLoadHistory(completedEvents);
  const afterComplete12 = summarizeRoundFirstUseOriginChanges(
    completedEvents,
    1,
    2,
  );
  const afterComplete23 = summarizeRoundFirstUseOriginChanges(
    completedEvents,
    2,
    3,
  );
  assert.equal(completedHistory.completedRounds, 3);
  assert.equal(completedHistory.unfinishedRound, false);

  assert.deepEqual(afterComplete12.changes, beforeComplete.changes);
  assert.deepEqual(afterComplete12.unresolved, [
    {
      item: skill,
      cause: "user",
      loadedRound: 3,
      reason: "awaiting-first-use",
    },
  ]);

  assert.deepEqual(afterComplete23, {
    rounds: [
      {
        round: 2,
        groups: [
          { cause: "automatic", loadedRound: 2, items: [skill] },
          { cause: "user", loadedRound: 2, items: [tool] },
        ],
      },
      {
        round: 3,
        groups: [{ cause: "automatic", loadedRound: 3, items: [tool] }],
      },
    ],
    changes: {
      added: [],
      removed: [{ item: skill, cause: "automatic", loadedRound: 2 }],
      returningWithChangedCause: [
        {
          item: tool,
          previousCause: "user",
          previousLoadedRound: 2,
          currentCause: "automatic",
          currentLoadedRound: 3,
        },
      ],
    },
    unresolved: [
      {
        item: skill,
        cause: "user",
        loadedRound: 3,
        reason: "awaiting-first-use",
      },
    ],
  });

  // Verify unresolved entries match open-unused lifetimes once round 3 finishes.
  assert.deepEqual(
    afterComplete23.unresolved.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
    })),
    completedHistory.openUnused.map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
    })),
  );
  assert.equal(Object.isFrozen(beforeComplete.unresolved), true);
  assert.equal(Object.isFrozen(afterComplete23.changes), true);
});
