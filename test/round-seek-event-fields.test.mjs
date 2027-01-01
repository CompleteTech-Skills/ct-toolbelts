import assert from "node:assert/strict";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";

const EQUAL_TIME = "2026-12-30T12:00:00.000Z";

function expectedEventKeys(type) {
  if (type === "round-end") return ["round", "time", "type"];
  if (type === "load") return ["cause", "item", "round", "time", "type"];
  return ["item", "round", "time", "type"];
}

function assertCleanSnapshot(result, expectedStatus) {
  assert.equal(result.status, expectedStatus);
  assert.equal(Object.isFrozen(result.events), true);
  assert.throws(() => result.events.push({}), TypeError);
  for (const event of result.events) {
    assert.equal(Object.isFrozen(event), true);
    assert.deepEqual(
      Object.keys(event).sort(),
      expectedEventKeys(event.type),
      `unexpected keys on ${event.type} event`,
    );
    assert.equal("prompt" in event, false);
    assert.equal("text" in event, false);
    assert.equal("extra" in event, false);
    if (event.type === "round-end") {
      assert.equal("item" in event, false);
      assert.equal("cause" in event, false);
    } else {
      assert.equal(Object.isFrozen(event.item), true);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal("snippet" in event.item, false);
      if (event.type !== "load") {
        assert.equal("cause" in event, false);
      }
    }
  }
}

function makeItem(kind, id, snippet) {
  return { kind, id, snippet };
}

test("round seeks strip extra event and item fields on ingestion, append, and reload", () => {
  const skill = makeItem("skill", "shared-id", "synthetic-item-text-1");
  const tool = makeItem("tool", "shared-id", "synthetic-item-text-2");

  const initialLoad = {
    type: "load",
    item: skill,
    cause: "user",
    time: EQUAL_TIME,
    round: 1,
    prompt: "synthetic-user-prompt-1",
    extra: "synthetic-event-extra-1",
  };
  const initialUse = {
    type: "use",
    item: makeItem("skill", "shared-id", "synthetic-item-text-use-1"),
    cause: "user",
    time: EQUAL_TIME,
    round: 1,
    text: "synthetic-conversation-use-1",
  };
  const initialEnd = {
    type: "round-end",
    item: makeItem("skill", "ignored", "synthetic-end-item-text"),
    cause: "automatic",
    time: EQUAL_TIME,
    round: 1,
    prompt: "synthetic-end-prompt",
  };
  const initialToolLoad = {
    type: "load",
    item: tool,
    cause: "automatic",
    time: EQUAL_TIME,
    round: 2,
    text: "synthetic-tool-load-text",
  };

  const history = [initialLoad, initialUse, initialEnd, initialToolLoad];
  const logSeek = createEventLogRoundSeek(history);
  const itemSeek = createEventItemRoundSeek(history);

  // Check initial whole-round lookups before mutating inputs.
  const round1 = logSeek.getRound(1);
  assertCleanSnapshot(round1, "completed");
  assert.deepEqual(round1.events, [
    {
      type: "load",
      item: { kind: "skill", id: "shared-id" },
      cause: "user",
      time: EQUAL_TIME,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "shared-id" },
      time: EQUAL_TIME,
      round: 1,
    },
    {
      type: "round-end",
      time: EQUAL_TIME,
      round: 1,
    },
  ]);

  const round2Before = logSeek.getRound(2);
  assertCleanSnapshot(round2Before, "unfinished");
  assert.deepEqual(round2Before.events, [
    {
      type: "load",
      item: { kind: "tool", id: "shared-id" },
      cause: "automatic",
      time: EQUAL_TIME,
      round: 2,
    },
  ]);

  // Append unload, automatic reload, first use after automatic reload (equal timestamp).
  const appendedUnload = {
    type: "unload",
    item: makeItem("skill", "shared-id", "synthetic-unload-item-text"),
    cause: "automatic",
    time: EQUAL_TIME,
    round: 2,
    prompt: "synthetic-unload-prompt",
  };
  const appendedAutoReload = {
    type: "load",
    item: makeItem("skill", "shared-id", "synthetic-reload-item-text"),
    cause: "automatic",
    time: EQUAL_TIME,
    round: 2,
    text: "synthetic-reload-text",
  };
  const appendedFirstUseAfterReload = {
    type: "use",
    item: makeItem("skill", "shared-id", "synthetic-first-use-item-text"),
    cause: "automatic",
    time: EQUAL_TIME,
    round: 2,
    prompt: "synthetic-first-use-prompt",
  };

  for (const ev of [
    appendedUnload,
    appendedAutoReload,
    appendedFirstUseAfterReload,
  ]) {
    logSeek.append(ev);
    itemSeek.append(ev);
  }

  // Mutate all originals (both event fields, item fields, and extra text).
  skill.id = "mutated-skill";
  skill.snippet = "mutated-snippet";
  tool.id = "mutated-tool";
  initialLoad.cause = "automatic";
  initialLoad.prompt = "mutated-prompt";
  initialLoad.time = "2099-01-01T00:00:00.000Z";
  initialUse.text = "mutated-text";
  initialEnd.round = 999;
  initialToolLoad.cause = "user";
  appendedUnload.item.id = "mutated-unload-id";
  appendedAutoReload.cause = "user";
  appendedAutoReload.text = "mutated-reload-text";
  appendedFirstUseAfterReload.item.kind = "belt";
  appendedFirstUseAfterReload.prompt = "mutated-first-use-prompt";

  // Earlier snapshot must remain untouched and clean.
  assert.equal(round1.events[0].item.id, "shared-id");
  assert.equal(round1.events[0].cause, "user");
  assert.equal(round1.events[0].time, EQUAL_TIME);
  assert.equal(round2Before.events[0].item.id, "shared-id");
  assert.equal(round2Before.events[0].cause, "automatic");

  // Whole-round lookup for unfinished round 2 preserves order and strips extra fields.
  const round2Unfinished = logSeek.getRound(2);
  assertCleanSnapshot(round2Unfinished, "unfinished");
  assert.deepEqual(
    round2Unfinished.events.map((e) => [e.type, e.item.kind, e.cause ?? null]),
    [
      ["load", "tool", "automatic"],
      ["unload", "skill", null],
      ["load", "skill", "automatic"],
      ["use", "skill", null],
    ],
  );

  // Item lookups (previous and next) across filters on skill.
  const skillRef = { kind: "skill", id: "shared-id" };

  const prevAllFrom3 = itemSeek.previous(skillRef, 3);
  assertCleanSnapshot(prevAllFrom3, "unfinished");
  assert.equal(prevAllFrom3.round, 2);
  assert.deepEqual(
    prevAllFrom3.events.map((e) => [e.type, e.cause ?? null]),
    [
      ["unload", null],
      ["load", "automatic"],
      ["use", null],
    ],
  );

  const prevUserLoad = itemSeek.previous(skillRef, 3, {
    action: "load",
    cause: "user",
  });
  assertCleanSnapshot(prevUserLoad, "completed");
  assert.equal(prevUserLoad.round, 1);
  assert.equal(prevUserLoad.events.length, 1);
  assert.equal(prevUserLoad.events[0].cause, "user");

  const nextAutoLoad = itemSeek.next(skillRef, 0, {
    action: "load",
    cause: "automatic",
  });
  assertCleanSnapshot(nextAutoLoad, "unfinished");
  assert.equal(nextAutoLoad.round, 2);
  assert.equal(nextAutoLoad.events.length, 1);
  assert.equal(nextAutoLoad.events[0].cause, "automatic");

  const nextAnyLoadFrom1 = itemSeek.next(skillRef, 1, { action: "load" });
  assertCleanSnapshot(nextAnyLoadFrom1, "unfinished");
  assert.equal(nextAnyLoadFrom1.round, 2);
  assert.equal(nextAnyLoadFrom1.events[0].cause, "automatic");

  const nextFirstUseFrom1 = itemSeek.next(skillRef, 1, { action: "first-use" });
  assertCleanSnapshot(nextFirstUseFrom1, "unfinished");
  assert.equal(nextFirstUseFrom1.round, 2);
  assert.equal(nextFirstUseFrom1.events[0].type, "use");

  const prevUnload = itemSeek.previous(skillRef, 3, { action: "unload" });
  assertCleanSnapshot(prevUnload, "unfinished");
  assert.equal(prevUnload.round, 2);
  assert.equal(prevUnload.events[0].type, "unload");

  // Later round-end transitions round 2 from unfinished to completed.
  const laterEnd = {
    type: "round-end",
    item: makeItem("belt", "ignored-end", "synthetic-end-snippet"),
    cause: "user",
    time: EQUAL_TIME,
    round: 2,
    extra: "synthetic-later-end-extra",
  };
  logSeek.append(laterEnd);
  itemSeek.append(laterEnd);
  laterEnd.extra = "mutated-later-end";

  // Old unfinished snapshot stays unfinished.
  assert.equal(round2Unfinished.status, "unfinished");
  assert.equal(prevAllFrom3.status, "unfinished");

  // New lookups show completed and clean snapshots.
  const round2Completed = logSeek.getRound(2);
  assertCleanSnapshot(round2Completed, "completed");
  assert.equal(round2Completed.events.length, 5);
  assert.equal(round2Completed.events[4].type, "round-end");

  const nextAutoLoadCompleted = itemSeek.next(skillRef, 0, {
    action: "load",
    cause: "automatic",
  });
  assertCleanSnapshot(nextAutoLoadCompleted, "completed");
  assert.equal(nextAutoLoadCompleted.round, 2);
  assert.equal(nextAutoLoadCompleted.events[0].cause, "automatic");

  const prevFirstUseCompleted = itemSeek.previous(skillRef, 3, {
    action: "first-use",
  });
  assertCleanSnapshot(prevFirstUseCompleted, "completed");
  assert.equal(prevFirstUseCompleted.round, 2);
  assert.equal(prevFirstUseCompleted.events[0].type, "use");

  // Missing round and missing item remain missing.
  assert.deepEqual(logSeek.getRound(4), { status: "missing" });
  assert.deepEqual(itemSeek.next({ kind: "belt", id: "shared-id" }, 0), {
    status: "missing",
  });
});
