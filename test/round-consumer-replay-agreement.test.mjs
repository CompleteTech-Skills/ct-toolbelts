import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";

const ITEM_KINDS = new Set(["skill", "tool", "belt"]);
const LOAD_CAUSES = new Set(["user", "automatic"]);

function createMemoryStore(sessionId) {
  const root = resolve("memory-session-events");
  const path = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const store = new Map();
  const locks = new Map();
  let tick = 0;

  const files = {
    async mkdir() {},
    async read(target) {
      return store.get(target) ?? null;
    },
    async append(target, text) {
      store.set(target, (store.get(target) ?? "") + text);
    },
    async truncate(target, byteLength) {
      const current = Buffer.from(store.get(target) ?? "", "utf8");
      store.set(target, current.subarray(0, byteLength).toString("utf8"));
    },
    async withLock(target, action) {
      const previous = locks.get(target) ?? Promise.resolve();
      let release;
      const current = new Promise((done) => {
        release = done;
      });
      locks.set(target, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(target) === current) locks.delete(target);
        release();
      }
    },
  };

  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const open = () => openSessionEvents({ root, sessionId, files, now });

  return {
    path,
    open,
    rawText: () => store.get(path) ?? "",
    replaceRawText(text) {
      store.set(path, text);
    },
    rawEvents() {
      const text = store.get(path) ?? "";
      return text
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line));
    },
  };
}

function assertExactKeys(value, expected) {
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort());
}

function assertDocumentedMetadataOnly(rawEvents) {
  for (const event of rawEvents) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);
    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);

    if (event.type === "round-end") {
      assertExactKeys(event, ["type", "time", "round"]);
      continue;
    }

    assert.equal(typeof event.item, "object");
    assert.notEqual(event.item, null);
    assertExactKeys(event.item, ["kind", "id"]);
    assert.equal(ITEM_KINDS.has(event.item.kind), true);
    assert.equal(typeof event.item.id, "string");

    if (event.type === "load") {
      assertExactKeys(event, ["type", "item", "cause", "time", "round"]);
      assert.equal(LOAD_CAUSES.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assertExactKeys(event, ["type", "item", "time", "round"]);
    } else {
      assert.fail(`Unexpected event type: ${String(event.type)}`);
    }
  }
}

const load = (item, cause = "user") => ({ type: "load", item, cause });
const use = (item) => ({ type: "use", item });
const unload = (item) => ({ type: "unload", item });
const roundEnd = () => ({ type: "round-end" });

test("consumers agree with fresh full reads across pause boundaries, empty round, and open round", async () => {
  const store = createMemoryStore("replay-agreement-boundaries");
  const writer = await store.open();
  const reader = await store.open();

  const alpha = { kind: "skill", id: "alpha" };
  const beta = { kind: "tool", id: "beta" };
  const gamma = { kind: "belt", id: "gamma" };
  const openSkill = { kind: "skill", id: "open-item" };

  let checkpoint = [];
  let accumulated = [];
  const stops = [];

  async function pauseAndCompare(label, originPairs = []) {
    const catchup = await catchUpSessionEvents({ events: reader, checkpoint });
    assert.equal(
      catchup.rebuildRequired,
      false,
      `${label}: unexpected rebuild`,
    );
    accumulated = [...accumulated, ...catchup.newEvents];
    checkpoint = catchup.checkpoint;
    assert.deepEqual(accumulated, checkpoint, `${label}: checkpoint mismatch`);

    const freshReader = await store.open();
    const freshEvents = await freshReader.refresh();
    assert.deepEqual(accumulated, freshEvents, `${label}: events mismatch`);

    const accumulatedActivity = projectRoundActivity(accumulated);
    const freshActivity = projectRoundActivity(freshEvents);
    assert.deepEqual(
      accumulatedActivity,
      freshActivity,
      `${label}: round activity mismatch`,
    );

    for (const [prev, curr] of originPairs) {
      const fromCatchup = summarizeRoundFirstUseOriginChanges(
        accumulated,
        prev,
        curr,
      );
      const fromFresh = summarizeRoundFirstUseOriginChanges(
        freshEvents,
        prev,
        curr,
      );
      assert.deepEqual(
        fromCatchup,
        fromFresh,
        `${label}: origin report (${prev},${curr}) mismatch`,
      );
    }

    assertDocumentedMetadataOnly(store.rawEvents());
    stops.push(label);
    return { activity: accumulatedActivity, freshEvents };
  }

  // Round 1: manual loads, pause before and after first use, unload, automatic reload, round completion.
  await writer.record(load(alpha, "user"));
  await writer.record(load(beta, "user"));
  await pauseAndCompare("before-first-use");

  const firstUse = await writer.record(use(alpha));
  assert.notEqual(firstUse, null);
  await pauseAndCompare("after-first-use");

  const duplicateUse = await writer.record(use(alpha));
  assert.equal(duplicateUse, null);
  await pauseAndCompare("after-duplicate-use-noop");

  await writer.record(unload(beta));
  await pauseAndCompare("after-unload");

  await writer.record(load(beta, "automatic"));
  await pauseAndCompare("after-automatic-reload");

  // Before round 2 completes, the completed-round origin comparison must refuse.
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(accumulated, 1, 2),
    TypeError,
  );

  await writer.record(roundEnd());
  const afterRound1 = await pauseAndCompare("after-round-1-end");
  assert.equal(afterRound1.activity[0].completed, true);
  assert.equal(afterRound1.activity[1].completed, false);

  // Round 2: empty completed round.
  await writer.record(roundEnd());
  const afterRound2 = await pauseAndCompare("after-empty-round-2-end", [
    [1, 2],
  ]);
  assert.equal(afterRound2.activity[1].completed, true);
  assert.deepEqual(afterRound2.activity[1].userLoads, []);
  assert.deepEqual(afterRound2.activity[1].automaticLoads, []);
  assert.deepEqual(afterRound2.activity[1].unloads, []);
  assert.deepEqual(afterRound2.activity[1].firstUses, []);

  // Round 3: first use of automatically reloaded beta, plus an unused manual load.
  await writer.record(use(beta));
  await pauseAndCompare("after-round-3-first-use", [[1, 2]]);

  await writer.record(load(gamma, "user"));
  await writer.record(roundEnd());
  await pauseAndCompare("after-round-3-end", [
    [1, 2],
    [1, 3],
  ]);

  // Round 4: open final round with load and first use.
  await writer.record(load(openSkill, "automatic"));
  await pauseAndCompare("after-open-round-load", [[1, 3]]);

  await writer.record(use(openSkill));
  const finalStop = await pauseAndCompare("after-open-round-first-use", [
    [1, 3],
  ]);

  assert.equal(finalStop.activity.length, 4);
  assert.equal(finalStop.activity[0].completed, true);
  assert.equal(finalStop.activity[1].completed, true);
  assert.equal(finalStop.activity[2].completed, true);
  assert.equal(finalStop.activity[3].completed, false);
  assert.deepEqual(finalStop.activity[0].userLoads, [alpha, beta]);
  assert.deepEqual(finalStop.activity[0].automaticLoads, [beta]);
  assert.deepEqual(finalStop.activity[0].unloads, [beta]);
  assert.deepEqual(finalStop.activity[0].firstUses, [alpha]);
  assert.deepEqual(finalStop.activity[2].firstUses, [beta]);
  assert.deepEqual(finalStop.activity[3].firstUses, [openSkill]);

  const report = summarizeRoundFirstUseOriginChanges(accumulated, 1, 3);
  assert.deepEqual(report.rounds, [
    {
      round: 1,
      groups: [{ cause: "user", loadedRound: 1, items: [alpha] }],
    },
    {
      round: 3,
      groups: [{ cause: "automatic", loadedRound: 1, items: [beta] }],
    },
  ]);
  assert.deepEqual(report.changes, {
    added: [{ item: beta, cause: "automatic", loadedRound: 1 }],
    removed: [{ item: alpha, cause: "user", loadedRound: 1 }],
    returningWithChangedCause: [],
  });
  assert.deepEqual(report.unresolved, [
    {
      item: gamma,
      cause: "user",
      loadedRound: 3,
      reason: "awaiting-first-use",
    },
    {
      item: openSkill,
      cause: "automatic",
      loadedRound: 4,
      reason: "unfinished-first-use",
    },
  ]);
  assert.equal(stops.length, 11);
});

test("unchanged reads emit no duplicate events and cause no second round completion", async () => {
  const store = createMemoryStore("replay-agreement-unchanged-reads");
  const writer = await store.open();
  const reader = await store.open();

  const skill = { kind: "skill", id: "steady" };
  await writer.record(load(skill, "user"));
  await writer.record(use(skill));
  await writer.record(roundEnd());
  await writer.record(roundEnd());

  const initial = await catchUpSessionEvents({
    events: reader,
    checkpoint: [],
  });
  assert.equal(initial.rebuildRequired, false);
  const initialActivity = projectRoundActivity(initial.checkpoint);
  const initialReport = summarizeRoundFirstUseOriginChanges(
    initial.checkpoint,
    1,
    2,
  );
  const completedCount = (events) =>
    events.filter((event) => event.type === "round-end").length;
  assert.equal(completedCount(initial.checkpoint), 2);

  let checkpoint = initial.checkpoint;
  for (let i = 0; i < 3; i++) {
    const reread = await catchUpSessionEvents({ events: reader, checkpoint });
    assert.equal(reread.rebuildRequired, false);
    assert.deepEqual(reread.newEvents, []);
    assert.deepEqual(reread.checkpoint, initial.checkpoint);
    assert.equal(completedCount(reread.checkpoint), 2);
    assert.deepEqual(projectRoundActivity(reread.checkpoint), initialActivity);
    assert.deepEqual(
      summarizeRoundFirstUseOriginChanges(reread.checkpoint, 1, 2),
      initialReport,
    );
    checkpoint = reread.checkpoint;
  }

  assert.equal(initialActivity[2].completed, false);
  assertDocumentedMetadataOnly(store.rawEvents());
});

test("distinguishes automatic reload from manual selection across pause boundaries", async () => {
  const store = createMemoryStore("replay-agreement-reload-vs-manual");
  const writer = await store.open();
  const reader = await store.open();

  const autoItem = { kind: "tool", id: "auto-reloaded" };
  const manualItem = { kind: "tool", id: "manual-reselected" };

  await writer.record(load(autoItem, "user"));
  await writer.record(load(manualItem, "user"));
  let state = await catchUpSessionEvents({ events: reader, checkpoint: [] });
  assert.equal(state.rebuildRequired, false);

  await writer.record(unload(autoItem));
  await writer.record(load(autoItem, "automatic"));
  await writer.record(unload(manualItem));
  await writer.record(load(manualItem, "user"));
  state = await catchUpSessionEvents({
    events: reader,
    checkpoint: state.checkpoint,
  });
  assert.equal(state.rebuildRequired, false);

  await writer.record(use(autoItem));
  await writer.record(roundEnd());
  await writer.record(use(manualItem));
  await writer.record(roundEnd());
  state = await catchUpSessionEvents({
    events: reader,
    checkpoint: state.checkpoint,
  });
  assert.equal(state.rebuildRequired, false);

  const fresh = await (await store.open()).refresh();
  const activity = projectRoundActivity(state.checkpoint);
  assert.deepEqual(activity, projectRoundActivity(fresh));
  assert.deepEqual(activity[0].automaticLoads, [autoItem]);
  assert.deepEqual(activity[0].userLoads, [autoItem, manualItem, manualItem]);

  const report = summarizeRoundFirstUseOriginChanges(state.checkpoint, 1, 2);
  assert.deepEqual(report, summarizeRoundFirstUseOriginChanges(fresh, 1, 2));
  assert.deepEqual(report.rounds, [
    {
      round: 1,
      groups: [{ cause: "automatic", loadedRound: 1, items: [autoItem] }],
    },
    {
      round: 2,
      groups: [{ cause: "user", loadedRound: 1, items: [manualItem] }],
    },
  ]);
  assertDocumentedMetadataOnly(store.rawEvents());
});

test("forces rebuild when stored history is replaced at equal length", async () => {
  const store = createMemoryStore("replay-agreement-replaced-log");
  const writer = await store.open();
  const reader = await store.open();

  const item = { kind: "skill", id: "swapped" };
  await writer.record(load(item, "user"));
  await writer.record(use(item));
  await writer.record(roundEnd());
  await writer.record(roundEnd());

  const before = await catchUpSessionEvents({ events: reader, checkpoint: [] });
  assert.equal(before.rebuildRequired, false);

  const replacement = before.checkpoint.map((event) =>
    event.type === "load" ? { ...event, cause: "automatic" } : event,
  );
  store.replaceRawText(
    replacement.map((event) => JSON.stringify(event)).join("\n") + "\n",
  );

  const after = await catchUpSessionEvents({
    events: reader,
    checkpoint: before.checkpoint,
  });
  assert.equal(after.rebuildRequired, true);
  assert.deepEqual(after.newEvents, []);
  assert.equal(after.checkpoint.length, before.checkpoint.length);

  const fresh = await (await store.open()).refresh();
  assert.deepEqual(
    projectRoundActivity(after.checkpoint),
    projectRoundActivity(fresh),
  );
  assert.deepEqual(
    summarizeRoundFirstUseOriginChanges(after.checkpoint, 1, 2),
    summarizeRoundFirstUseOriginChanges(fresh, 1, 2),
  );
  assert.deepEqual(projectRoundActivity(after.checkpoint)[0].userLoads, []);
  assert.deepEqual(projectRoundActivity(after.checkpoint)[0].automaticLoads, [
    item,
  ]);
  assertDocumentedMetadataOnly(store.rawEvents());
});
