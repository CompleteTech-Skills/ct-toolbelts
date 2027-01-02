import assert from "node:assert/strict";
import test from "node:test";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = Object.freeze({ kind: "skill", id: "shared-id" });
const tool = Object.freeze({ kind: "tool", id: "shared-id" });
const belt = Object.freeze({ kind: "belt", id: "shared-id" });
const other = Object.freeze({ kind: "skill", id: "other-id" });

function event(type, round, extra = {}) {
  return { type, time, round, ...extra };
}

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

function prefixForRound(history, round) {
  const end = history.findIndex(
    (entry) => entry.type === "round-end" && entry.round === round,
  );
  return end < 0 ? history.slice() : history.slice(0, end + 1);
}

function simpleReplay(history, round) {
  const completedCount = history.filter(
    (entry) => entry.type === "round-end",
  ).length;
  if (!Number.isSafeInteger(round) || round < 1 || round > completedCount + 1) {
    return { status: "missing" };
  }
  const prefix = prefixForRound(history, round);
  const completed = prefix.some(
    (entry) => entry.type === "round-end" && entry.round === round,
  );
  const events = prefix.filter((entry) => entry.round === round);
  const active = new Map();
  const previous = new Map();
  const loads = [];
  const uses = [];

  for (const entry of prefix) {
    if (entry.type === "load") {
      const key = itemKey(entry.item);
      if (entry.round === round) {
        loads.push({
          item: { ...entry.item },
          cause: entry.cause,
          precedingLoad: active.has(key) ? null : (previous.get(key) ?? null),
        });
      }
      if (!active.has(key)) {
        const prior = previous.get(key) ?? null;
        active.set(key, {
          item: { ...entry.item },
          cause: entry.cause,
          loadedRound: entry.round,
          precedingLoad: prior,
        });
        previous.set(key, { cause: entry.cause, round: entry.round });
      }
    } else if (entry.type === "use") {
      const current = active.get(itemKey(entry.item));
      if (entry.round === round && current) uses.push(current);
    } else if (entry.type === "unload") {
      active.delete(itemKey(entry.item));
    }
  }

  return {
    status: completed ? "completed" : "unfinished",
    events,
    loads,
    uses,
    reloadUseOrigin: summarizeReloadUseOrigin(prefix),
  };
}

test("out-of-order prefix reads match simple replay and summarizeReloadUseOrigin", () => {
  const history = [
    // Round 1: initial loads across distinct kinds sharing an id, repeated load while active, unload unused.
    event("load", 1, { item: skill, cause: "user" }),
    event("load", 1, { item: tool, cause: "user" }),
    event("load", 1, { item: belt, cause: "automatic" }),
    event("load", 1, { item: skill, cause: "automatic" }), // Repeated while active.
    event("unload", 1, { item: belt }),
    event("round-end", 1),
    // Round 2-3: empty rounds.
    event("round-end", 2),
    event("round-end", 3),
    // Round 4: first use of skill several rounds later, plus repeated use.
    event("use", 4, { item: skill }),
    event("use", 4, { item: skill }),
    event("unload", 4, { item: skill }),
    event("round-end", 4),
    // Round 5: automatic reload after unload (used) and reload of belt (unused).
    event("load", 5, { item: skill, cause: "automatic" }),
    event("load", 5, { item: belt, cause: "user" }),
    event("load", 5, { item: other, cause: "user" }),
    event("round-end", 5),
    // Round 6: empty round while multiple lifetimes stay open.
    event("round-end", 6),
    // Round 7: delayed first use of tool (from round 1) and skill (from round 5), repeated load of belt while active.
    event("use", 7, { item: tool }),
    event("load", 7, { item: belt, cause: "automatic" }),
    event("use", 7, { item: skill }),
    event("unload", 7, { item: tool }),
    event("round-end", 7),
    // Round 8: unfinished round with automatic reload after unload of tool and unload of used skill.
    event("load", 8, { item: tool, cause: "automatic" }),
    event("use", 8, { item: belt }),
    event("unload", 8, { item: skill }),
  ];

  const projection = createEventSeekReloadOrigin(history);
  const readOrder = [8, 1, 7, 2, 5, 3, 4, 6, 1, 8, 5, 7, 4, 2, 6, 3, 1];

  for (const round of readOrder) {
    assert.deepEqual(
      projection.getRound(round),
      simpleReplay(history, round),
      `round ${round}`,
    );
  }

  // Distinct kinds sharing the same id remain isolated.
  const r5 = projection.getRound(5);
  assert.deepEqual(r5.loads, [
    {
      item: skill,
      cause: "automatic",
      precedingLoad: { cause: "user", round: 1 },
    },
    {
      item: belt,
      cause: "user",
      precedingLoad: { cause: "automatic", round: 1 },
    },
    {
      item: other,
      cause: "user",
      precedingLoad: null,
    },
  ]);

  // Repeated load while active preserves precedingLoad: null and original lifetime cause.
  const r1 = projection.getRound(1);
  assert.deepEqual(r1.loads[3], {
    item: skill,
    cause: "automatic",
    precedingLoad: null,
  });
  assert.deepEqual(projection.getRound(4).uses, [
    { item: skill, cause: "user", loadedRound: 1, precedingLoad: null },
    { item: skill, cause: "user", loadedRound: 1, precedingLoad: null },
  ]);

  // Missing rounds stay missing.
  assert.deepEqual(projection.getRound(0), { status: "missing" });
  assert.deepEqual(projection.getRound(9), { status: "missing" });
  assert.deepEqual(projection.getRound(-1), { status: "missing" });
  assert.deepEqual(projection.getRound(2.5), { status: "missing" });

  // No conversation text leaks into results.
  const serialized = JSON.stringify(r5);
  assert.equal(serialized.includes("conversation"), false);
  assert.equal(serialized.includes("message"), false);
  assert.equal(serialized.includes("prompt"), false);
});

test("rejected appends leave cumulative state unchanged before valid events follow", () => {
  const accepted = [
    event("load", 1, { item: skill, cause: "user" }),
    event("round-end", 1),
    event("round-end", 2),
  ];
  const projection = createEventSeekReloadOrigin(accepted);
  const completed1 = projection.getRound(1);
  const open3Before = projection.getRound(3);

  const rejectedEvents = [
    event("round-end", 2), // Wrong round (already ended).
    event("round-end", 4), // Skipped round.
    event("use", 3, { item: tool }), // Use without active load.
    event("load", 3, { item: skill, cause: "other" }), // Invalid cause.
    { ...event("load", 3, { item: tool, cause: "user" }), message: "nope" }, // Extra field.
    event("unload", 3, { item: { kind: "skill", id: "bad id" } }), // Whitespace in id.
  ];

  for (const bad of rejectedEvents) {
    assert.throws(() => projection.append(bad), {
      name: "TypeError",
      message: "Invalid session event",
    });
    assert.equal(projection.getRound(1), completed1);
    assert.deepEqual(projection.getRound(3), simpleReplay(accepted, 3));
  }

  // Valid events after rejections continue cleanly.
  const followUp = [
    event("unload", 3, { item: skill }),
    event("load", 3, { item: skill, cause: "automatic" }),
    event("load", 3, { item: tool, cause: "user" }),
    event("use", 3, { item: skill }),
    event("round-end", 3),
    event("use", 4, { item: tool }),
  ];

  for (const next of followUp) {
    projection.append(next);
    accepted.push(next);
    for (const round of [4, 2, 3, 1]) {
      assert.deepEqual(
        projection.getRound(round),
        simpleReplay(accepted, round),
        `round ${round} after ${next.type}`,
      );
    }
  }

  assert.equal(open3Before.status, "unfinished");
  assert.deepEqual(open3Before.events, []);
  assert.equal(projection.getRound(3).status, "completed");
});

test("alternating reads across many rounds avoid copying full prefixes", () => {
  const totalRounds = 120;
  const history = [];
  for (let round = 1; round <= totalRounds; round++) {
    if (round % 5 === 0) {
      history.push(event("round-end", round));
      continue;
    }
    const item = round % 2 === 0 ? tool : skill;
    if (round > 2 && round % 3 === 0) {
      history.push(event("unload", round, { item }));
      history.push(event("load", round, { item, cause: "automatic" }));
    } else {
      history.push(event("load", round, { item, cause: "user" }));
    }
    if (round % 4 === 0) {
      history.push(event("use", round, { item }));
    }
    history.push(event("round-end", round));
  }

  const projection = createEventSeekReloadOrigin(history);
  const originalSlice = Array.prototype.slice;
  let maxSliceSize = 0;
  Array.prototype.slice = function (...args) {
    const result = originalSlice.apply(this, args);
    if (result.length > maxSliceSize) maxSliceSize = result.length;
    return result;
  };

  try {
    for (let i = 0; i < 40; i++) {
      const earlier = (i % 10) + 1;
      const later = totalRounds - (i % 10);
      const earlierResult = projection.getRound(earlier);
      const laterResult = projection.getRound(later);
      assert.equal(earlierResult.status, "completed");
      assert.equal(laterResult.status, "completed");
    }
  } finally {
    Array.prototype.slice = originalSlice;
  }

  // No slice should ever span more than a single round's events (at most 3 events here).
  assert.ok(
    maxSliceSize <= 3,
    `expected round-local slices only, got max length ${maxSliceSize}`,
  );

  // Spot-check exact parity with full replay at early, middle, and late rounds.
  for (const round of [1, 2, 15, 60, 119, 120]) {
    assert.deepEqual(
      projection.getRound(round),
      simpleReplay(history, round),
      `round ${round}`,
    );
  }
});

test("completed summaries remain frozen when mutated directly", () => {
  const history = [
    event("load", 1, { item: skill, cause: "user" }),
    event("use", 1, { item: skill }),
    event("unload", 1, { item: skill }),
    event("round-end", 1),
    event("load", 2, { item: skill, cause: "automatic" }),
    event("use", 2, { item: skill }),
    event("round-end", 2),
  ];

  const projection = createEventSeekReloadOrigin(history);
  const r2 = projection.getRound(2);
  const snapshot = structuredClone(r2);

  assert.throws(() => {
    r2.loads[0].precedingLoad.round = 99;
  }, TypeError);
  assert.throws(() => {
    r2.uses[0].item.id = "tampered";
  }, TypeError);
  assert.throws(() => {
    r2.reloadUseOrigin.transitions[0].total = 99;
  }, TypeError);
  assert.throws(() => {
    r2.reloadUseOrigin.totals.totalLifetimes = 99;
  }, TypeError);

  assert.deepEqual(projection.getRound(2), snapshot);
  assert.equal(projection.getRound(2), r2);
});
