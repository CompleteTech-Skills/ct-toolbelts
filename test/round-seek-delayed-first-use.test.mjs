import assert from "node:assert/strict";
import test from "node:test";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";

function createEventBuilder() {
  let tick = 0;
  return (type, round, extra = {}) => ({
    type,
    ...extra,
    time: new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)).toISOString(),
    round,
  });
}

function readCompletedPrefix(seek, throughRound) {
  const prefix = [];
  for (let round = 1; round <= throughRound; round++) {
    const result = seek.getRound(round);
    assert.equal(
      result.status,
      "completed",
      `expected round ${round} complete`,
    );
    prefix.push(...result.events);
  }
  return prefix;
}

function wholeLogThroughRound(events, throughRound) {
  return events.filter((event) => event.round <= throughRound);
}

test("round seek recovers delayed first uses across empty rounds, reload, and closed tail", () => {
  const event = createEventBuilder();
  const item = { kind: "skill", id: "manual-delayed" };
  const events = [
    event("load", 1, { item, cause: "user" }),
    event("round-end", 1),
    event("round-end", 2),
    event("round-end", 3),
    event("use", 4, { item }),
    event("round-end", 4),
    event("unload", 5, { item }),
    event("load", 5, { item, cause: "automatic" }),
    event("round-end", 5),
    event("use", 6, { item }),
  ];

  const userLifetime = {
    item,
    cause: "user",
    loadedRound: 1,
    usedRound: 4,
  };
  const automaticLifetime = {
    item,
    cause: "automatic",
    loadedRound: 5,
    usedRound: 6,
  };
  const expectedByRound = new Map([
    [1, []],
    [2, []],
    [3, []],
    [4, [userLifetime]],
    [5, [userLifetime]],
  ]);

  const seek = createEventLogRoundSeek(events);

  for (let round = 1; round <= 5; round++) {
    const prefix = readCompletedPrefix(seek, round);
    const whole = wholeLogThroughRound(events, round);
    const expected = expectedByRound.get(round);
    assert.deepEqual(summarizeRoundUseCarryover(prefix), expected);
    assert.deepEqual(summarizeRoundUseCarryover(whole), expected);
  }

  const tailBefore = seek.getRound(6);
  assert.equal(tailBefore.status, "unfinished");
  assert.equal(tailBefore.events.length, 1);
  assert.equal(tailBefore.events[0].type, "use");
  assert.deepEqual(seek.getRound(7), { status: "missing" });
  assert.deepEqual(summarizeRoundUseCarryover(events), [userLifetime]);

  const closing = event("round-end", 6);
  seek.append(closing);
  events.push(closing);

  assert.equal(seek.getRound(6).status, "completed");
  const fullPrefix = readCompletedPrefix(seek, 6);
  const expectedFinal = [userLifetime, automaticLifetime];
  assert.deepEqual(summarizeRoundUseCarryover(fullPrefix), expectedFinal);
  assert.deepEqual(summarizeRoundUseCarryover(events), expectedFinal);
});

test("repeated seeks preserve earlier origins and avoid duplicate uses", () => {
  const event = createEventBuilder();
  const item = { kind: "tool", id: "repeat-check" };
  const events = [
    event("load", 1, { item, cause: "user" }),
    event("round-end", 1),
    event("load", 2, { item, cause: "automatic" }),
    event("round-end", 2),
    event("use", 3, { item }),
    event("use", 3, { item }),
    event("round-end", 3),
    event("use", 4, { item }),
    event("round-end", 4),
    event("unload", 5, { item }),
    event("load", 5, { item, cause: "automatic" }),
    event("round-end", 5),
    event("use", 6, { item }),
    event("round-end", 6),
  ];

  const expected = [
    { item, cause: "user", loadedRound: 1, usedRound: 3 },
    { item, cause: "automatic", loadedRound: 5, usedRound: 6 },
  ];

  const seek = createEventLogRoundSeek(events);
  const order = [1, 6, 3, 1, 5, 2, 4, 6, 3, 5];
  for (const round of order) {
    assert.equal(seek.getRound(round).status, "completed");
  }

  for (let pass = 0; pass < 3; pass++) {
    const prefix = readCompletedPrefix(seek, 6);
    assert.deepEqual(summarizeRoundUseCarryover(prefix), expected);
    assert.deepEqual(summarizeRoundUseCarryover(events), expected);
  }

  const first = seek.getRound(1);
  assert.throws(() => first.events.push({}), TypeError);
  assert.throws(() => {
    first.events[0].item.id = "mutated";
  }, TypeError);
  assert.deepEqual(
    summarizeRoundUseCarryover(readCompletedPrefix(seek, 6)),
    expected,
  );
});
