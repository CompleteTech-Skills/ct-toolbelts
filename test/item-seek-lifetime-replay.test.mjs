import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";
import { createEventRoundSeekLifetime } from "../packages/core/src/event-round-seek-lifetime.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 11, 30, 12, 0, 0);
const SESSION_ID = "item-seek-lifetime-replay-session";
const MEMORY_ROOT = resolve("memory-session-events");

function createClock() {
  let step = 0;
  return () => new Date(BASE_TIME_MS + step++ * 1000);
}

function createInMemoryEventFiles() {
  const contents = new Map();
  const locks = new Map();

  return {
    contents,
    async mkdir() {},
    async read(filePath) {
      return contents.has(filePath) ? contents.get(filePath) : null;
    },
    async append(filePath, text) {
      const previous = contents.get(filePath) ?? "";
      contents.set(filePath, previous + text);
    },
    async truncate(filePath, byteLength) {
      const previous = contents.get(filePath) ?? "";
      const buffer = Buffer.from(previous, "utf8");
      contents.set(filePath, buffer.subarray(0, byteLength).toString("utf8"));
    },
    async withLock(filePath, action) {
      const previous = locks.get(filePath) ?? Promise.resolve();
      let release;
      const current = new Promise((done) => {
        release = done;
      });
      locks.set(filePath, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(filePath) === current) locks.delete(filePath);
        release();
      }
    },
  };
}

function sessionLogPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function parsePersistedJsonl(raw) {
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function assertMetadataOnlyRecords(records) {
  const validKinds = new Set(["skill", "tool", "belt"]);
  const validCauses = new Set(["user", "automatic"]);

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
    } else {
      assert.equal(record.type === "use" || record.type === "unload", true);
      assert.deepEqual(Object.keys(record).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    }

    assert.equal(Number.isSafeInteger(record.round), true);
    assert.equal(record.round >= 1, true);
    assert.equal(typeof record.time, "string");
    assert.equal(new Date(record.time).toISOString(), record.time);

    if (record.type !== "round-end") {
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(record.item.kind), true);
      assert.equal(typeof record.item.id, "string");
      assert.equal(record.item.id.length > 0, true);
    }
  }
}

const FILTERS = [
  undefined,
  { action: "load" },
  { action: "load", cause: "user" },
  { action: "load", cause: "automatic" },
  { action: "first-use" },
  { action: "unload" },
];

function summarizeItemSeek(result) {
  if (result.status === "missing") return { status: "missing" };
  return {
    status: result.status,
    round: result.round,
    events: result.events.map((event) =>
      event.type === "load"
        ? {
            type: event.type,
            kind: event.item.kind,
            id: event.item.id,
            cause: event.cause,
            round: event.round,
          }
        : {
            type: event.type,
            kind: event.item.kind,
            id: event.item.id,
            round: event.round,
          },
    ),
  };
}

function summarizeLifetime(result) {
  if (result.status === "missing") return { status: "missing" };
  return {
    status: result.status,
    loads: result.loads.map(({ item, load }) => ({
      item: { kind: item.kind, id: item.id },
      load: load
        ? {
            kind: load.item.kind,
            id: load.item.id,
            cause: load.cause,
            loadedRound: load.loadedRound,
          }
        : null,
    })),
  };
}

function snapshotAll(itemSeek, lifetime, references, maxRound) {
  const seekAnswers = [];
  for (const item of references) {
    for (const filter of FILTERS) {
      for (const direction of ["previous", "next"]) {
        for (let round = 0; round <= maxRound; round++) {
          seekAnswers.push({
            item,
            direction,
            round,
            filter: filter ?? null,
            result: summarizeItemSeek(itemSeek[direction](item, round, filter)),
          });
        }
      }
    }
  }
  const lifetimeAnswers = [];
  for (let round = 0; round <= maxRound; round++) {
    lifetimeAnswers.push({
      round,
      result: summarizeLifetime(lifetime.getActiveLoads(round, references)),
    });
  }
  return { seekAnswers, lifetimeAnswers };
}

function expectedLoad(item, cause, loadedRound) {
  return {
    kind: item.kind,
    id: item.id,
    cause,
    loadedRound,
  };
}

function expectedSeekEvent(type, item, round, cause) {
  return type === "load"
    ? { type, kind: item.kind, id: item.id, cause, round }
    : { type, kind: item.kind, id: item.id, round };
}

test("incremental seek and lifetime answers match persisted replay and hand-written timeline", async () => {
  const primarySkill = { kind: "skill", id: "shared-item" };
  const shadowTool = { kind: "tool", id: "shared-item" };
  const missingBelt = { kind: "belt", id: "absent-item" };
  const references = [primarySkill, shadowTool, missingBelt];

  const files = createInMemoryEventFiles();
  const logPath = sessionLogPath(MEMORY_ROOT, SESSION_ID);
  const now = createClock();
  const session = await openSessionEvents({
    root: MEMORY_ROOT,
    sessionId: SESSION_ID,
    files,
    now,
  });

  const liveSeek = createEventItemRoundSeek([]);
  const liveLifetime = createEventRoundSeekLifetime([]);

  async function recordAndAppend(input) {
    const stored = await session.record(input);
    assert.notEqual(stored, null);
    liveSeek.append(stored);
    liveLifetime.append(stored);
    return stored;
  }

  async function rebuildFromPersisted() {
    const reopened = await openSessionEvents({
      root: MEMORY_ROOT,
      sessionId: SESSION_ID,
      files,
      now,
    });
    const raw = await files.read(logPath);
    assert.equal(typeof raw, "string");
    const parsed = parsePersistedJsonl(raw);
    assertMetadataOnlyRecords(parsed);
    const events = reopened.list();
    assert.deepEqual(parsed, events);
    return {
      events,
      itemSeek: createEventItemRoundSeek(events),
      lifetime: createEventRoundSeekLifetime(events),
    };
  }

  const completedRounds = [
    // Round 1: initial loads for two items sharing the same visible id.
    {
      round: 1,
      inputs: [
        { type: "load", item: primarySkill, cause: "user" },
        { type: "load", item: shadowTool, cause: "automatic" },
        { type: "round-end" },
      ],
      expectedLoadsAtBoundary: [
        {
          round: 1,
          status: "completed",
          loads: [null, null, null],
        },
        {
          round: 2,
          status: "unfinished",
          loads: [
            expectedLoad(primarySkill, "user", 1),
            expectedLoad(shadowTool, "automatic", 1),
            null,
          ],
        },
      ],
      expectedLatestPrimary: {
        status: "completed",
        round: 1,
        events: [expectedSeekEvent("load", primarySkill, 1, "user")],
      },
      expectedLatestShadow: {
        status: "completed",
        round: 1,
        events: [expectedSeekEvent("load", shadowTool, 1, "automatic")],
      },
    },
    // Round 2: idle round with no item events.
    {
      round: 2,
      inputs: [{ type: "round-end" }],
      expectedLoadsAtBoundary: [
        {
          round: 2,
          status: "completed",
          loads: [
            expectedLoad(primarySkill, "user", 1),
            expectedLoad(shadowTool, "automatic", 1),
            null,
          ],
        },
        {
          round: 3,
          status: "unfinished",
          loads: [
            expectedLoad(primarySkill, "user", 1),
            expectedLoad(shadowTool, "automatic", 1),
            null,
          ],
        },
      ],
      expectedLatestPrimary: {
        status: "completed",
        round: 1,
        events: [expectedSeekEvent("load", primarySkill, 1, "user")],
      },
      expectedLatestShadow: {
        status: "completed",
        round: 1,
        events: [expectedSeekEvent("load", shadowTool, 1, "automatic")],
      },
    },
    // Round 3: first use of primarySkill after idle round 2; unload+reload of shadowTool in one round.
    {
      round: 3,
      inputs: [
        { type: "use", item: primarySkill },
        { type: "unload", item: shadowTool },
        { type: "load", item: shadowTool, cause: "user" },
        { type: "round-end" },
      ],
      expectedLoadsAtBoundary: [
        {
          round: 3,
          status: "completed",
          loads: [
            expectedLoad(primarySkill, "user", 1),
            expectedLoad(shadowTool, "automatic", 1),
            null,
          ],
        },
        {
          round: 4,
          status: "unfinished",
          loads: [
            expectedLoad(primarySkill, "user", 1),
            expectedLoad(shadowTool, "user", 3),
            null,
          ],
        },
      ],
      expectedLatestPrimary: {
        status: "completed",
        round: 3,
        events: [expectedSeekEvent("use", primarySkill, 3)],
      },
      expectedLatestShadow: {
        status: "completed",
        round: 3,
        events: [
          expectedSeekEvent("unload", shadowTool, 3),
          expectedSeekEvent("load", shadowTool, 3, "user"),
        ],
      },
    },
    // Round 4: automatic reload of primarySkill; first use of shadowTool belongs to its round-3 reload.
    {
      round: 4,
      inputs: [
        { type: "unload", item: primarySkill },
        { type: "load", item: primarySkill, cause: "automatic" },
        { type: "use", item: shadowTool },
        { type: "round-end" },
      ],
      expectedLoadsAtBoundary: [
        {
          round: 4,
          status: "completed",
          loads: [
            expectedLoad(primarySkill, "user", 1),
            expectedLoad(shadowTool, "user", 3),
            null,
          ],
        },
        {
          round: 5,
          status: "unfinished",
          loads: [
            expectedLoad(primarySkill, "automatic", 4),
            expectedLoad(shadowTool, "user", 3),
            null,
          ],
        },
      ],
      expectedLatestPrimary: {
        status: "completed",
        round: 4,
        events: [
          expectedSeekEvent("unload", primarySkill, 4),
          expectedSeekEvent("load", primarySkill, 4, "automatic"),
        ],
      },
      expectedLatestShadow: {
        status: "completed",
        round: 4,
        events: [expectedSeekEvent("use", shadowTool, 4)],
      },
    },
    // Round 5: completed quiet round confirming post-reload lifetimes.
    {
      round: 5,
      inputs: [{ type: "round-end" }],
      expectedLoadsAtBoundary: [
        {
          round: 5,
          status: "completed",
          loads: [
            expectedLoad(primarySkill, "automatic", 4),
            expectedLoad(shadowTool, "user", 3),
            null,
          ],
        },
        {
          round: 6,
          status: "unfinished",
          loads: [
            expectedLoad(primarySkill, "automatic", 4),
            expectedLoad(shadowTool, "user", 3),
            null,
          ],
        },
      ],
      expectedLatestPrimary: {
        status: "completed",
        round: 4,
        events: [
          expectedSeekEvent("unload", primarySkill, 4),
          expectedSeekEvent("load", primarySkill, 4, "automatic"),
        ],
      },
      expectedLatestShadow: {
        status: "completed",
        round: 4,
        events: [expectedSeekEvent("use", shadowTool, 4)],
      },
    },
  ];

  for (const step of completedRounds) {
    for (const input of step.inputs) {
      await recordAndAppend(input);
    }

    const rebuilt = await rebuildFromPersisted();
    const maxRound = step.round + 2;

    assert.deepEqual(
      snapshotAll(liveSeek, liveLifetime, references, maxRound),
      snapshotAll(rebuilt.itemSeek, rebuilt.lifetime, references, maxRound),
      `round ${step.round} incremental answers match rebuilt persisted replay`,
    );

    for (const check of step.expectedLoadsAtBoundary) {
      const expected = {
        status: check.status,
        loads: references.map((item, idx) => ({
          item: { kind: item.kind, id: item.id },
          load: check.loads[idx],
        })),
      };
      assert.deepEqual(
        summarizeLifetime(liveLifetime.getActiveLoads(check.round, references)),
        expected,
        `round ${step.round} boundary ${check.round}`,
      );
      assert.deepEqual(
        summarizeLifetime(
          rebuilt.lifetime.getActiveLoads(check.round, references),
        ),
        expected,
        `rebuilt round ${step.round} boundary ${check.round}`,
      );
    }

    assert.deepEqual(
      summarizeItemSeek(liveSeek.previous(primarySkill, step.round + 1)),
      step.expectedLatestPrimary,
    );
    assert.deepEqual(
      summarizeItemSeek(liveSeek.previous(shadowTool, step.round + 1)),
      step.expectedLatestShadow,
    );
    assert.deepEqual(liveLifetime.getActiveLoads(step.round + 2, references), {
      status: "missing",
    });
  }

  // Hand-written check: each first use belongs to the exact active load lifetime.
  const primaryUseRound = liveSeek.next(primarySkill, 0, {
    action: "first-use",
  });
  assert.deepEqual(summarizeItemSeek(primaryUseRound), {
    status: "completed",
    round: 3,
    events: [expectedSeekEvent("use", primarySkill, 3)],
  });
  assert.deepEqual(
    summarizeLifetime(
      liveLifetime.getActiveLoads(primaryUseRound.round, [primarySkill]),
    ),
    {
      status: "completed",
      loads: [
        {
          item: primarySkill,
          load: expectedLoad(primarySkill, "user", 1),
        },
      ],
    },
  );

  const shadowUseRound = liveSeek.next(shadowTool, 0, { action: "first-use" });
  assert.deepEqual(summarizeItemSeek(shadowUseRound), {
    status: "completed",
    round: 4,
    events: [expectedSeekEvent("use", shadowTool, 4)],
  });
  assert.deepEqual(
    summarizeLifetime(
      liveLifetime.getActiveLoads(shadowUseRound.round, [shadowTool]),
    ),
    {
      status: "completed",
      loads: [
        {
          item: shadowTool,
          load: expectedLoad(shadowTool, "user", 3),
        },
      ],
    },
  );

  // Automatic reload filter distinguishes primarySkill's round-4 reload from round-1 user load.
  assert.deepEqual(
    summarizeItemSeek(
      liveSeek.next(primarySkill, 0, { action: "load", cause: "automatic" }),
    ),
    {
      status: "completed",
      round: 4,
      events: [expectedSeekEvent("load", primarySkill, 4, "automatic")],
    },
  );
  assert.deepEqual(
    summarizeItemSeek(
      liveSeek.next(shadowTool, 0, { action: "load", cause: "user" }),
    ),
    {
      status: "completed",
      round: 3,
      events: [expectedSeekEvent("load", shadowTool, 3, "user")],
    },
  );

  // Round 6 unfinished tail: never invents a round-6 completion or round-7 boundary.
  await recordAndAppend({ type: "unload", item: primarySkill });
  await recordAndAppend({ type: "load", item: primarySkill, cause: "user" });

  const rebuiltTail = await rebuildFromPersisted();
  assert.deepEqual(
    snapshotAll(liveSeek, liveLifetime, references, 8),
    snapshotAll(rebuiltTail.itemSeek, rebuiltTail.lifetime, references, 8),
  );

  assert.deepEqual(summarizeItemSeek(liveSeek.previous(primarySkill, 7)), {
    status: "unfinished",
    round: 6,
    events: [
      expectedSeekEvent("unload", primarySkill, 6),
      expectedSeekEvent("load", primarySkill, 6, "user"),
    ],
  });
  assert.deepEqual(liveSeek.next(primarySkill, 6), { status: "missing" });
  assert.deepEqual(summarizeItemSeek(liveSeek.next(primarySkill, 5)), {
    status: "unfinished",
    round: 6,
    events: [
      expectedSeekEvent("unload", primarySkill, 6),
      expectedSeekEvent("load", primarySkill, 6, "user"),
    ],
  });
  assert.deepEqual(
    summarizeLifetime(liveLifetime.getActiveLoads(6, references)),
    {
      status: "unfinished",
      loads: [
        {
          item: primarySkill,
          load: expectedLoad(primarySkill, "automatic", 4),
        },
        {
          item: shadowTool,
          load: expectedLoad(shadowTool, "user", 3),
        },
        {
          item: missingBelt,
          load: null,
        },
      ],
    },
  );
  assert.deepEqual(liveLifetime.getActiveLoads(7, references), {
    status: "missing",
  });
  assert.deepEqual(rebuiltTail.lifetime.getActiveLoads(7, references), {
    status: "missing",
  });

  // Duplicate use for an already-used item is ignored and adds no persisted record.
  const countBefore = rebuiltTail.events.length;
  assert.equal(await session.record({ type: "use", item: primarySkill }), null);
  const afterDuplicate = await rebuildFromPersisted();
  assert.equal(afterDuplicate.events.length, countBefore);
});
