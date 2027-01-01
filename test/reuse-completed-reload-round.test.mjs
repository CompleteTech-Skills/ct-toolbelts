import assert from "node:assert/strict";
import test from "node:test";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = Object.freeze({ kind: "skill", id: "shared-id" });
const tool = Object.freeze({ kind: "tool", id: "shared-id" });

function event(type, round, extra = {}) {
  return { type, time, round, ...extra };
}

function independentPrefix(history, round) {
  const end = history.findIndex(
    (entry) => entry.type === "round-end" && entry.round === round,
  );
  return history.slice(0, end < 0 ? history.length : end + 1);
}

test("reuses the last completed round without slicing history again", () => {
  const history = [
    event("load", 1, { item: skill, cause: "user" }),
    event("load", 1, { item: tool, cause: "user" }),
    event("use", 1, { item: skill }),
    event("unload", 1, { item: skill }),
    event("round-end", 1),
    event("round-end", 2),
    event("load", 3, { item: skill, cause: "automatic" }),
    event("use", 3, { item: skill }),
    event("round-end", 3),
    event("round-end", 4),
    event("unload", 5, { item: tool }),
    event("load", 5, { item: tool, cause: "automatic" }),
    event("use", 5, { item: tool }),
  ];

  const projection = createEventSeekReloadOrigin(history);

  const originalSlice = Array.prototype.slice;
  let sliceCalls = 0;
  Array.prototype.slice = function (...args) {
    sliceCalls += 1;
    return originalSlice.apply(this, args);
  };

  try {
    const first = projection.getRound(3);
    assert.equal(first.status, "completed");
    assert.ok(sliceCalls > 0, "cold read slices the prefix through round end");

    sliceCalls = 0;
    const second = projection.getRound(3);
    assert.equal(
      sliceCalls,
      0,
      "repeated read of the same completed round skips slicing",
    );
    assert.equal(second, first);

    // Reading an unfinished round stays fresh and does not evict round 3.
    const openBefore = projection.getRound(5);
    assert.equal(openBefore.status, "unfinished");
    assert.deepEqual(
      openBefore.reloadUseOrigin,
      summarizeReloadUseOrigin(independentPrefix(history, 5)),
    );

    sliceCalls = 0;
    const third = projection.getRound(3);
    assert.equal(
      sliceCalls,
      0,
      "unfinished round read does not evict last completed round",
    );
    assert.equal(third, first);

    // Appending to the unfinished round keeps completed round 3 reusable.
    const extraUse = event("use", 5, { item: skill });
    projection.append(extraUse);
    const updatedHistory = [...history, extraUse];

    sliceCalls = 0;
    const fourth = projection.getRound(3);
    assert.equal(sliceCalls, 0);
    assert.equal(fourth, first);

    const openAfter = projection.getRound(5);
    assert.notEqual(openAfter, openBefore);
    assert.deepEqual(
      openAfter.reloadUseOrigin,
      summarizeReloadUseOrigin(independentPrefix(updatedHistory, 5)),
    );

    // Reading a different completed round backward replaces the single-slot cache.
    sliceCalls = 0;
    const round1First = projection.getRound(1);
    assert.ok(sliceCalls > 0, "switching to round 1 recomputes");
    assert.equal(round1First.status, "completed");
    assert.deepEqual(
      round1First.reloadUseOrigin,
      summarizeReloadUseOrigin(independentPrefix(updatedHistory, 1)),
    );

    sliceCalls = 0;
    const round1Second = projection.getRound(1);
    assert.equal(sliceCalls, 0, "repeated backward read reuses round 1");
    assert.equal(round1Second, round1First);

    sliceCalls = 0;
    const round3AfterEviction = projection.getRound(3);
    assert.ok(
      sliceCalls > 0,
      "bounded cache evicts round 3 after caching round 1",
    );
    assert.notEqual(round3AfterEviction, first);
    assert.deepEqual(round3AfterEviction, first);
  } finally {
    Array.prototype.slice = originalSlice;
  }
});

test("matches independent prefixes across empty rounds, use before unload, automatic reload, and identical IDs", () => {
  const history = [
    event("load", 1, { item: skill, cause: "user" }),
    event("load", 1, { item: tool, cause: "user" }),
    event("use", 1, { item: skill }),
    event("unload", 1, { item: skill }),
    event("round-end", 1),
    event("round-end", 2),
    event("round-end", 3),
    event("load", 4, { item: skill, cause: "automatic" }),
    event("use", 4, { item: skill }),
    event("round-end", 4),
    event("use", 5, { item: tool }),
    event("unload", 5, { item: tool }),
    event("load", 5, { item: tool, cause: "automatic" }),
    event("round-end", 5),
    event("round-end", 6),
    event("use", 7, { item: tool }),
  ];

  const projection = createEventSeekReloadOrigin(history);

  // Read forward, backward, and repeatedly.
  const order = [6, 6, 4, 1, 1, 5, 2, 3, 7, 4, 5, 6];
  for (const round of order) {
    const result = projection.getRound(round);
    const expectedPrefix = independentPrefix(history, round);
    assert.deepEqual(
      result.reloadUseOrigin,
      summarizeReloadUseOrigin(expectedPrefix),
    );
    if (round < 7) {
      assert.equal(result.status, "completed");
    } else {
      assert.equal(result.status, "unfinished");
    }
  }

  // Verify identical IDs across skill and tool stay isolated.
  const round4 = projection.getRound(4);
  assert.deepEqual(round4.loads, [
    {
      item: skill,
      cause: "automatic",
      precedingLoad: { cause: "user", round: 1 },
    },
  ]);
  assert.deepEqual(round4.uses, [
    {
      item: skill,
      cause: "automatic",
      loadedRound: 4,
      precedingLoad: { cause: "user", round: 1 },
    },
  ]);

  const round5 = projection.getRound(5);
  assert.deepEqual(round5.uses, [
    {
      item: tool,
      cause: "user",
      loadedRound: 1,
      precedingLoad: null,
    },
  ]);
  assert.deepEqual(round5.loads, [
    {
      item: tool,
      cause: "automatic",
      precedingLoad: { cause: "user", round: 1 },
    },
  ]);

  const round7 = projection.getRound(7);
  assert.deepEqual(round7.uses, [
    {
      item: tool,
      cause: "automatic",
      loadedRound: 5,
      precedingLoad: { cause: "user", round: 1 },
    },
  ]);
});

test("isolates nested summaries and returned data against mutation attempts", () => {
  const inputSkill = { kind: "skill", id: "isolated-skill" };
  const inputEvent = event("load", 1, { item: inputSkill, cause: "user" });
  const history = [
    inputEvent,
    event("use", 1, { item: inputSkill }),
    event("unload", 1, { item: inputSkill }),
    event("round-end", 1),
    event("load", 2, { item: inputSkill, cause: "automatic" }),
    event("use", 2, { item: inputSkill }),
    event("round-end", 2),
  ];

  const projection = createEventSeekReloadOrigin(history);

  // Mutate caller input after construction.
  inputSkill.id = "tampered";
  inputEvent.round = 99;

  const first = projection.getRound(2);
  const snapshot = structuredClone(first);

  assert.throws(() => {
    first.events.push(event("round-end", 2));
  }, TypeError);
  assert.throws(() => {
    first.events[0].item.id = "mutated";
  }, TypeError);
  assert.throws(() => {
    first.loads.push({
      item: { kind: "skill", id: "extra" },
      cause: "user",
      precedingLoad: null,
    });
  }, TypeError);
  assert.throws(() => {
    first.loads[0].item.id = "mutated";
  }, TypeError);
  assert.throws(() => {
    first.loads[0].precedingLoad.round = 42;
  }, TypeError);
  assert.throws(() => {
    first.uses[0].item.kind = "tool";
  }, TypeError);
  assert.throws(() => {
    first.reloadUseOrigin.transitions.push(
      first.reloadUseOrigin.transitions[0],
    );
  }, TypeError);
  assert.throws(() => {
    first.reloadUseOrigin.transitions[0].total = 999;
  }, TypeError);
  assert.throws(() => {
    first.reloadUseOrigin.firstUseByPreviousCause.user = 999;
  }, TypeError);
  assert.throws(() => {
    first.reloadUseOrigin.firstUseByCurrentCause.automatic = 999;
  }, TypeError);
  assert.throws(() => {
    first.reloadUseOrigin.totals.totalLifetimes = 999;
  }, TypeError);
  assert.throws(() => {
    first.reloadUseOrigin.matrixReconciliation.matches = false;
  }, TypeError);

  const second = projection.getRound(2);
  assert.equal(second, first);
  assert.deepEqual(second, snapshot);
  assert.equal(second.loads[0].item.id, "isolated-skill");
});

test("unfinished round returns fresh data after every append and caches once completed", () => {
  const projection = createEventSeekReloadOrigin([]);

  assert.deepEqual(projection.getRound(2), { status: "missing" });
  const initial = projection.getRound(1);
  assert.equal(initial.status, "unfinished");
  assert.deepEqual(initial.events, []);
  assert.deepEqual(initial.loads, []);
  assert.deepEqual(initial.uses, []);

  projection.append(event("load", 1, { item: skill, cause: "user" }));
  const afterLoad = projection.getRound(1);
  assert.equal(afterLoad.status, "unfinished");
  assert.notEqual(afterLoad, initial);
  assert.equal(afterLoad.loads.length, 1);
  assert.equal(afterLoad.uses.length, 0);

  projection.append(event("use", 1, { item: skill }));
  const afterUse = projection.getRound(1);
  assert.equal(afterUse.status, "unfinished");
  assert.notEqual(afterUse, afterLoad);
  assert.equal(afterUse.uses.length, 1);
  assert.equal(afterLoad.uses.length, 0);

  projection.append(event("round-end", 1));
  const completed1 = projection.getRound(1);
  assert.equal(completed1.status, "completed");
  assert.equal(completed1.events.length, 3);
  assert.equal(afterUse.status, "unfinished");
  assert.equal(afterUse.events.length, 2);

  const completed2 = projection.getRound(1);
  assert.equal(completed2, completed1);

  // Confirm no conversation text field leaks into projected results.
  const serialized = JSON.stringify(completed1);
  assert.equal(serialized.includes("conversation"), false);
  assert.equal(serialized.includes("prompt"), false);
  assert.equal(serialized.includes("message"), false);
});
