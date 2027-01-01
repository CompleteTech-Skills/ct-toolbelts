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
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const sharedId = "shared-entry";
const belt = { kind: "belt", id: sharedId };
const skill = { kind: "skill", id: sharedId };
const tool = { kind: "tool", id: sharedId };
const sessionId = "synthetic-same-id-kind-lifetimes";
const validKinds = new Set(["belt", "skill", "tool"]);
const validCauses = new Set(["user", "automatic"]);

function sessionFilePath(root, id) {
  return join(root, `${createHash("sha256").update(id).digest("hex")}.jsonl`);
}

function createEventFiles() {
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

function makeClock(startIso = "2026-12-30T10:00:00.000Z") {
  let ms = Date.parse(startIso);
  return () => {
    const current = new Date(ms);
    ms += 1000;
    return current;
  };
}

function assertAllowedFields(records) {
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
      assert.equal(record.item.id, sharedId);
    }

    assert.equal(typeof record.time, "string");
    assert.equal(new Date(record.time).toISOString(), record.time);
    assert.equal(Number.isSafeInteger(record.round) && record.round >= 1, true);
  }
}

async function readStoredJournal(root, id) {
  const raw = await readFile(sessionFilePath(root, id), "utf8");
  assert.equal(raw.endsWith("\n"), true);
  const lines = raw.slice(0, -1).split(/\r?\n/u);
  const records = lines.map((line) => {
    assert.notEqual(line.length, 0);
    return JSON.parse(line);
  });
  return { raw, records };
}

const steps = [
  // Interleave automatic and user loads for belt, skill, and tool sharing one id.
  {
    event: { type: "load", item: belt, cause: "automatic" },
    expect: "record",
    round: 1,
  },
  {
    event: { type: "load", item: skill, cause: "user" },
    expect: "record",
    round: 1,
  },
  {
    event: { type: "load", item: tool, cause: "automatic" },
    expect: "record",
    round: 1,
  },
  // First use of skill does not suppress belt or tool.
  { event: { type: "use", item: skill }, expect: "record", round: 1 },
  { event: { type: "use", item: skill }, expect: "suppress", round: 1 },
  { event: { type: "use", item: belt }, expect: "record", round: 1 },
  // Remove skill while belt and tool remain loaded; refused use has no side effect.
  { event: { type: "unload", item: skill }, expect: "record", round: 1 },
  { event: { type: "use", item: skill }, expect: "reject", round: 1 },
  { event: { type: "use", item: belt }, expect: "suppress", round: 1 },
  // Reload skill as automatic and confirm its session-wide first-use suppression persists.
  {
    event: { type: "load", item: skill, cause: "automatic" },
    expect: "record",
    round: 1,
  },
  { event: { type: "use", item: skill }, expect: "suppress", round: 1 },
  // Tool has never been used yet, so its first use still records in the same round.
  { event: { type: "use", item: tool }, expect: "record", round: 1 },
  { event: { type: "use", item: tool }, expect: "suppress", round: 1 },
  // End round 1: only now should the round number advance.
  { event: { type: "round-end" }, expect: "record", round: 1 },
  // In round 2, unload and return belt with user cause; suppression remains per kind.
  { event: { type: "unload", item: belt }, expect: "record", round: 2 },
  { event: { type: "use", item: belt }, expect: "reject", round: 2 },
  {
    event: { type: "load", item: belt, cause: "user" },
    expect: "record",
    round: 2,
  },
  { event: { type: "use", item: belt }, expect: "suppress", round: 2 },
  { event: { type: "use", item: skill }, expect: "suppress", round: 2 },
  { event: { type: "use", item: tool }, expect: "suppress", round: 2 },
  // Reload tool as user and end round 2 to confirm round progression stays exact.
  { event: { type: "unload", item: tool }, expect: "record", round: 2 },
  {
    event: { type: "load", item: tool, cause: "user" },
    expect: "record",
    round: 2,
  },
  { event: { type: "round-end" }, expect: "record", round: 2 },
  { event: { type: "use", item: tool }, expect: "suppress", round: 3 },
];

async function runScenario({ root, reopenBetweenSteps }) {
  const files = createEventFiles();
  const now = makeClock();
  const outcomes = [];
  let store = await openSessionEvents({ root, sessionId, files, now });

  for (const step of steps) {
    if (reopenBetweenSteps) {
      store = await openSessionEvents({ root, sessionId, files, now });
    }
    const beforeCount = store.list().length;
    if (step.expect === "reject") {
      await assert.rejects(
        store.record(step.event),
        /Cannot use an item that is not loaded/u,
      );
      assert.equal(store.list().length, beforeCount);
      outcomes.push({ status: "rejected", event: step.event });
      continue;
    }

    const recorded = await store.record(step.event);
    if (step.expect === "suppress") {
      assert.equal(recorded, null);
      assert.equal(store.list().length, beforeCount);
      outcomes.push({ status: "suppressed", event: step.event });
    } else {
      assert.notEqual(recorded, null);
      assert.equal(recorded.type, step.event.type);
      assert.equal(recorded.round, step.round);
      if ("item" in step.event) {
        assert.deepEqual(recorded.item, step.event.item);
      }
      if ("cause" in step.event) {
        assert.equal(recorded.cause, step.event.cause);
      }
      assert.equal(store.list().length, beforeCount + 1);
      outcomes.push({ status: "recorded", record: recorded });
    }
  }

  const finalList = store.list();
  const { raw, records } = await readStoredJournal(root, sessionId);
  assertAllowedFields(records);
  assert.deepEqual(finalList, records);

  return { outcomes, list: finalList, raw, records };
}

test("same-id belt, skill, and tool lifetimes match between uninterrupted and reopened runs", async (t) => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "event-same-id-kind-lifetimes-")),
  );
  t.after(async () => {
    await rm(temp, { recursive: true, force: true });
  });

  const uninterruptedRoot = join(temp, "uninterrupted");
  const reopenedRoot = join(temp, "reopened");

  const uninterrupted = await runScenario({
    root: uninterruptedRoot,
    reopenBetweenSteps: false,
  });
  const reopened = await runScenario({
    root: reopenedRoot,
    reopenBetweenSteps: true,
  });

  assert.deepEqual(reopened.outcomes, uninterrupted.outcomes);
  assert.deepEqual(reopened.list, uninterrupted.list);
  assert.deepEqual(reopened.records, uninterrupted.records);
  assert.equal(reopened.raw, uninterrupted.raw);

  // Check exact transition order: kind, cause, and round number across the whole journal.
  assert.deepEqual(
    reopened.records.map((entry) => [
      entry.type,
      entry.item?.kind ?? null,
      entry.item?.id ?? null,
      entry.cause ?? null,
      entry.round,
    ]),
    [
      ["load", "belt", sharedId, "automatic", 1],
      ["load", "skill", sharedId, "user", 1],
      ["load", "tool", sharedId, "automatic", 1],
      ["use", "skill", sharedId, null, 1],
      ["use", "belt", sharedId, null, 1],
      ["unload", "skill", sharedId, null, 1],
      ["load", "skill", sharedId, "automatic", 1],
      ["use", "tool", sharedId, null, 1],
      ["round-end", null, null, null, 1],
      ["unload", "belt", sharedId, null, 2],
      ["load", "belt", sharedId, "user", 2],
      ["unload", "tool", sharedId, null, 2],
      ["load", "tool", sharedId, "user", 2],
      ["round-end", null, null, null, 2],
    ],
  );

  // Round numbers only increase immediately after a round-end record.
  for (let index = 1; index < reopened.records.length; index++) {
    const previous = reopened.records[index - 1];
    const current = reopened.records[index];
    const expectedRound =
      previous.type === "round-end" ? previous.round + 1 : previous.round;
    assert.equal(current.round, expectedRound);
  }
});
