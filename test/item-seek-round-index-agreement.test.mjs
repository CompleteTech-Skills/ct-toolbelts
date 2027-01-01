import assert from "node:assert/strict";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";

const sharedName = "shared-name";
const skillItem = { kind: "skill", id: sharedName };
const toolItem = { kind: "tool", id: sharedName };
const beltItem = { kind: "belt", id: sharedName };
const absentItem = { kind: "skill", id: "absent-item" };
const checkedItems = [skillItem, toolItem, beltItem, absentItem];

const filters = [
  undefined,
  { action: undefined },
  { action: "load" },
  { action: "load", cause: "user" },
  { action: "load", cause: "automatic" },
  { action: "first-use" },
  { action: "unload" },
];

const directions = ["previous", "next"];

function makeEvent(type, round, tick, item, cause) {
  const time = new Date(Date.UTC(2026, 11, 30, 12, 0, tick)).toISOString();
  if (type === "round-end") return { type, time, round };
  return {
    type,
    item: { kind: item.kind, id: item.id },
    ...(type === "load" ? { cause } : {}),
    time,
    round,
  };
}

function matchesFilter(event, filter) {
  if (event.type === "round-end") return false;
  if (!filter || filter.action === undefined) return true;
  if (filter.action === "load") {
    return (
      event.type === "load" && (!filter.cause || event.cause === filter.cause)
    );
  }
  if (filter.action === "first-use") return event.type === "use";
  if (filter.action === "unload") return event.type === "unload";
  return false;
}

function collectRoundSlices(logSeek) {
  const slices = [];
  for (let round = 1; ; round++) {
    const result = logSeek.getRound(round);
    if (result.status === "missing") break;
    slices.push({
      round,
      status: result.status,
      events: result.events,
    });
  }
  return slices;
}

function expectedFromRoundSlices(slices, item, fromRound, direction, filter) {
  if (!Number.isSafeInteger(fromRound) || fromRound < 0) {
    return { status: "missing" };
  }
  const ordered = direction === "previous" ? [...slices].reverse() : slices;
  for (const slice of ordered) {
    if (
      direction === "previous"
        ? slice.round >= fromRound
        : slice.round <= fromRound
    ) {
      continue;
    }
    const matching = slice.events.filter(
      (event) =>
        event.type !== "round-end" &&
        event.item.kind === item.kind &&
        event.item.id === item.id &&
        matchesFilter(event, filter),
    );
    if (matching.length > 0) {
      return {
        status: slice.status,
        round: slice.round,
        events: matching,
      };
    }
  }
  return { status: "missing" };
}

function assertAgreement(itemSeek, logSeek, prefix, label) {
  const rebuiltItemSeek = createEventItemRoundSeek(prefix);
  const rebuiltLogSeek = createEventLogRoundSeek(prefix);

  const slices = collectRoundSlices(logSeek);
  const rebuiltSlices = collectRoundSlices(rebuiltLogSeek);
  assert.deepEqual(slices, rebuiltSlices, `${label}: round slices`);

  const maxRound = slices.length;
  assert.deepEqual(
    logSeek.getRound(0),
    rebuiltLogSeek.getRound(0),
    `${label}: round 0`,
  );
  assert.deepEqual(
    logSeek.getRound(maxRound + 1),
    { status: "missing" },
    `${label}: past last round`,
  );

  const boundaries = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
  for (let round = 0; round <= maxRound + 2; round++) {
    boundaries.push(round);
  }

  for (const item of checkedItems) {
    for (const filter of filters) {
      for (const direction of directions) {
        for (const fromRound of boundaries) {
          const expected = expectedFromRoundSlices(
            slices,
            item,
            fromRound,
            direction,
            filter,
          );
          const actual = itemSeek[direction](item, fromRound, filter);
          const rebuilt = rebuiltItemSeek[direction](item, fromRound, filter);
          const context = `${label}: ${direction} ${item.kind}:${item.id} from ${String(fromRound)} filter=${JSON.stringify(filter)}`;

          assert.deepEqual(actual, expected, context);
          assert.deepEqual(rebuilt, expected, `${context} (rebuilt)`);
        }
      }
    }
  }
}

test("item round seek agrees with round log seek across appends and rebuilds", () => {
  let tick = 0;
  const ev = (type, round, item, cause) =>
    makeEvent(type, round, tick++, item, cause);

  // Rounds 1-4 are finished with empty rounds and shared names across kinds;
  // round 5 starts unfinished with an automatic reload before first use.
  const initialPrefix = [
    ev("round-end", 1),
    ev("load", 2, skillItem, "user"),
    ev("load", 2, toolItem, "automatic"),
    ev("use", 2, toolItem),
    ev("load", 2, beltItem, "user"),
    ev("unload", 2, beltItem),
    ev("round-end", 2),
    ev("round-end", 3),
    ev("round-end", 4),
    ev("load", 5, skillItem, "automatic"),
  ];

  const prefix = [...initialPrefix];
  const itemSeek = createEventItemRoundSeek(initialPrefix);
  const logSeek = createEventLogRoundSeek(initialPrefix);

  assertAgreement(itemSeek, logSeek, prefix, "initial");

  // Appends complete round 5 with automatic reload -> first use and repeated
  // unload/reload cycles, add an empty round 6, and close trailing round 7
  // without another matching action for skillItem.
  const appendedEvents = [
    ev("use", 5, skillItem),
    ev("unload", 5, skillItem),
    ev("load", 5, skillItem, "automatic"),
    ev("unload", 5, skillItem),
    ev("load", 5, skillItem, "user"),
    ev("load", 5, toolItem, "user"),
    ev("unload", 5, toolItem),
    ev("load", 5, toolItem, "automatic"),
    ev("round-end", 5),
    ev("round-end", 6),
    ev("load", 7, beltItem, "automatic"),
    ev("use", 7, beltItem),
    ev("round-end", 7),
  ];

  for (const [index, nextEvent] of appendedEvents.entries()) {
    prefix.push(nextEvent);
    itemSeek.append(nextEvent);
    logSeek.append(nextEvent);
    assertAgreement(
      itemSeek,
      logSeek,
      prefix,
      `after append ${index + 1} (${nextEvent.type} r${nextEvent.round})`,
    );
  }
});

test("empty prefix and trailing empty round stay in agreement after every append", () => {
  let tick = 100;
  const ev = (type, round, item, cause) =>
    makeEvent(type, round, tick++, item, cause);

  const prefix = [];
  const itemSeek = createEventItemRoundSeek(prefix);
  const logSeek = createEventLogRoundSeek(prefix);

  assertAgreement(itemSeek, logSeek, prefix, "empty prefix");

  const sequence = [
    ev("round-end", 1),
    ev("load", 2, toolItem, "automatic"),
    ev("use", 2, toolItem),
    ev("round-end", 2),
    ev("round-end", 3),
  ];

  for (const [index, nextEvent] of sequence.entries()) {
    prefix.push(nextEvent);
    itemSeek.append(nextEvent);
    logSeek.append(nextEvent);
    assertAgreement(
      itemSeek,
      logSeek,
      prefix,
      `empty-start append ${index + 1} (${nextEvent.type} r${nextEvent.round})`,
    );
  }

  // Verify the final trailing empty round 3 yields missing matches while
  // previous still finds the completed round 2 automatic reload and first use.
  const slices = collectRoundSlices(logSeek);
  assert.equal(slices.length, 4);
  assert.equal(slices[2].status, "completed");
  assert.equal(slices[2].events.length, 1);
  assert.equal(slices[3].status, "unfinished");
  assert.equal(slices[3].events.length, 0);

  assert.deepEqual(
    itemSeek.next(toolItem, 2, { action: "load" }),
    expectedFromRoundSlices(slices, toolItem, 2, "next", { action: "load" }),
  );
  assert.deepEqual(itemSeek.next(toolItem, 2, { action: "load" }), {
    status: "missing",
  });
  assert.deepEqual(
    itemSeek.previous(toolItem, 4, { action: "load", cause: "automatic" }),
    {
      status: "completed",
      round: 2,
      events: [sequence[1]],
    },
  );
  assert.deepEqual(itemSeek.previous(toolItem, 4, { action: "first-use" }), {
    status: "completed",
    round: 2,
    events: [sequence[2]],
  });
});
