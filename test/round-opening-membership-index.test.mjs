import assert from "node:assert/strict";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";

const baseTime = Date.parse("2026-12-30T12:00:00.000Z");

function at(offsetSeconds) {
  return new Date(baseTime + offsetSeconds * 1000).toISOString();
}

function ev(type, round, offset, extra = {}) {
  return { type, time: at(offset), round, ...extra };
}

function refKey(item) {
  return `${item.kind}\0${item.id}`;
}

function referenceReplay(events, round) {
  const active = new Map();
  let opening = null;
  let added = new Map();
  let closing = null;
  let completed = false;
  let found = false;
  let expectedRound = 1;

  for (let position = 0; position < events.length; position++) {
    const event = events[position];
    if (event.round !== expectedRound) {
      throw new TypeError("Invalid session event");
    }
    if (event.round === round && opening === null) {
      opening = Array.from(active.values());
      found = true;
    }
    if (event.type === "load") {
      const key = refKey(event.item);
      if (!active.has(key)) {
        const entry = {
          item: event.item,
          eventPosition: position,
          cause: event.cause,
        };
        active.set(key, entry);
        if (
          event.round === round &&
          !opening.some((openEntry) => refKey(openEntry.item) === key) &&
          !added.has(key)
        ) {
          added.set(key, entry);
        }
      }
    } else if (event.type === "unload") {
      active.delete(refKey(event.item));
    } else if (event.type === "round-end") {
      if (event.round === round) {
        completed = true;
        closing = Array.from(active.values());
      }
      expectedRound++;
    }
  }

  if (!found) {
    if (round === expectedRound) {
      opening = Array.from(active.values());
    } else {
      throw new RangeError("Round is not present in the event history");
    }
  }

  return {
    round,
    completed,
    opening,
    added: Array.from(added.values()),
    closing: closing ?? Array.from(active.values()),
  };
}

test("matches reference replay across user/automatic loads, first use, repeated removals, and unfinished round", () => {
  const sShared = { kind: "skill", id: "shared" };
  const tShared = { kind: "tool", id: "shared" };
  const bAlpha = { kind: "belt", id: "alpha" };
  const sNew = { kind: "skill", id: "new-one" };
  const tNew = { kind: "tool", id: "new-two" };
  const bTemp = { kind: "belt", id: "temp" };

  const events = [
    // Round 1: build opening state with same-id different-kind items and causes
    ev("load", 1, 0, { item: sShared, cause: "user" }),
    ev("load", 1, 1, { item: tShared, cause: "automatic" }),
    ev("load", 1, 2, { item: bAlpha, cause: "user" }),
    ev("use", 1, 3, { item: sShared }),
    // Duplicate load while active should keep original eventPosition and cause
    ev("load", 1, 4, { item: sShared, cause: "automatic" }),
    ev("load", 1, 5, { item: bTemp, cause: "automatic" }),
    ev("unload", 1, 6, { item: bTemp }),
    ev("unload", 1, 7, { item: bTemp }),
    ev("round-end", 1, 8),

    // Round 2: completed round with returning opening members, repeated removals,
    // first use, and new additions that leave and return
    ev("unload", 2, 9, { item: sShared }),
    ev("unload", 2, 10, { item: sShared }),
    ev("load", 2, 11, { item: sShared, cause: "automatic" }),
    ev("use", 2, 12, { item: sShared }),
    ev("load", 2, 13, { item: sNew, cause: "user" }),
    ev("unload", 2, 14, { item: sNew }),
    ev("load", 2, 15, { item: sNew, cause: "automatic" }),
    ev("load", 2, 16, { item: tNew, cause: "automatic" }),
    ev("unload", 2, 17, { item: tShared }),
    ev("load", 2, 18, { item: tShared, cause: "user" }),
    ev("unload", 2, 19, { item: bAlpha }),
    ev("round-end", 2, 20),

    // Round 3: unfinished round
    ev("unload", 3, 21, { item: tShared }),
    ev("load", 3, 22, { item: tShared, cause: "automatic" }),
    ev("load", 3, 23, { item: bAlpha, cause: "user" }),
    ev("use", 3, 24, { item: bAlpha }),
    ev("load", 3, 25, { item: bTemp, cause: "user" }),
  ];

  for (const targetRound of [1, 2, 3, 4]) {
    if (targetRound <= 3) {
      const actual = replayRoundOpeningState(events, targetRound);
      const expected = referenceReplay(events, targetRound);
      assert.deepEqual(actual, expected);
      assert.equal(Object.isFrozen(actual), true);
      assert.equal(Object.isFrozen(actual.opening), true);
      assert.equal(Object.isFrozen(actual.added), true);
      assert.equal(Object.isFrozen(actual.closing), true);
    } else {
      assert.throws(() => replayRoundOpeningState(events, targetRound), {
        name: "RangeError",
      });
    }
  }
});

test("returns empty opening/added/closing when next unfinished round has no events yet", () => {
  const item = { kind: "tool", id: "carry" };
  const events = [
    ev("load", 1, 0, { item, cause: "user" }),
    ev("round-end", 1, 1),
  ];
  assert.deepEqual(
    replayRoundOpeningState(events, 2),
    referenceReplay(events, 2),
  );
});

test("keeps opening member out of added when it leaves and returns with a new cause and position", () => {
  const item = { kind: "skill", id: "rebound" };
  const other = { kind: "tool", id: "rebound" };
  const events = [
    ev("load", 1, 0, { item, cause: "user" }),
    ev("round-end", 1, 1),
    ev("unload", 2, 2, { item }),
    ev("load", 2, 3, { item, cause: "automatic" }),
    // Same id, different kind is NOT an opening member so it IS added
    ev("load", 2, 4, { item: other, cause: "user" }),
    ev("round-end", 2, 5),
  ];

  const state = replayRoundOpeningState(events, 2);
  assert.deepEqual(state.opening, [{ item, eventPosition: 0, cause: "user" }]);
  assert.deepEqual(state.added, [
    { item: other, eventPosition: 4, cause: "user" },
  ]);
  assert.deepEqual(state.closing, [
    { item, eventPosition: 3, cause: "automatic" },
    { item: other, eventPosition: 4, cause: "user" },
  ]);
});

test("handles a large opening set with many returning and new members accurately", () => {
  const openingCount = 4000;
  const returningCount = 1000;
  const newCount = 1000;
  const events = [];
  let offset = 0;

  const openingItems = [];
  for (let i = 0; i < openingCount; i++) {
    const item = {
      kind: i % 3 === 0 ? "skill" : i % 3 === 1 ? "tool" : "belt",
      id: `open-${i}`,
    };
    openingItems.push(item);
    events.push(
      ev("load", 1, offset++, {
        item,
        cause: i % 2 === 0 ? "user" : "automatic",
      }),
    );
  }
  events.push(ev("round-end", 1, offset++));

  const returningStart = events.length;
  for (let i = 0; i < returningCount; i++) {
    events.push(ev("unload", 2, offset++, { item: openingItems[i] }));
  }
  const reloadStart = events.length;
  for (let i = 0; i < returningCount; i++) {
    events.push(
      ev("load", 2, offset++, {
        item: openingItems[i],
        cause: i % 2 === 0 ? "automatic" : "user",
      }),
    );
  }

  const newStart = events.length;
  for (let i = 0; i < newCount; i++) {
    const item = {
      kind: i % 3 === 0 ? "tool" : i % 3 === 1 ? "belt" : "skill",
      id: `new-${i}`,
    };
    events.push(
      ev("load", 2, offset++, {
        item,
        cause: i % 2 === 0 ? "user" : "automatic",
      }),
    );
  }
  events.push(ev("round-end", 2, offset++));

  const state = replayRoundOpeningState(events, 2);
  assert.equal(state.round, 2);
  assert.equal(state.completed, true);
  assert.equal(state.opening.length, openingCount);
  assert.equal(state.added.length, newCount);
  assert.equal(state.closing.length, openingCount + newCount);

  // Verify ordering and original positions of opening snapshot
  assert.equal(state.opening[0].eventPosition, 0);
  assert.equal(state.opening[0].cause, "user");
  assert.equal(state.opening[openingCount - 1].eventPosition, openingCount - 1);

  // Returning members do not appear in added, and their closing entries reflect reload position and cause
  assert.equal(returningStart, openingCount + 1);
  assert.equal(state.added[0].item.id, "new-0");
  assert.equal(state.added[0].eventPosition, newStart);
  assert.equal(state.added[newCount - 1].item.id, `new-${newCount - 1}`);
  assert.equal(
    state.added[newCount - 1].eventPosition,
    newStart + newCount - 1,
  );

  const closingByKey = new Map(
    state.closing.map((entry) => [refKey(entry.item), entry]),
  );
  const firstReturned = closingByKey.get(refKey(openingItems[0]));
  assert.deepEqual(firstReturned, {
    item: openingItems[0],
    eventPosition: reloadStart,
    cause: "automatic",
  });
  const untouched = closingByKey.get(refKey(openingItems[returningCount]));
  assert.deepEqual(untouched, {
    item: openingItems[returningCount],
    eventPosition: returningCount,
    cause: returningCount % 2 === 0 ? "user" : "automatic",
  });
});

test("preserves full history validation even for events outside the selected round", () => {
  const validRound1 = [
    ev("load", 1, 0, { item: { kind: "skill", id: "ok" }, cause: "user" }),
    ev("round-end", 1, 1),
  ];

  assert.throws(
    () =>
      replayRoundOpeningState(
        [
          ...validRound1,
          {
            type: "load",
            time: at(2),
            round: 3,
            item: { kind: "skill", id: "gap" },
            cause: "user",
          },
        ],
        1,
      ),
    { name: "TypeError" },
  );

  assert.throws(
    () =>
      replayRoundOpeningState(
        [
          ...validRound1,
          {
            type: "load",
            time: at(2),
            round: 2,
            item: { kind: "skill", id: "extra" },
            cause: "user",
            note: "nope",
          },
        ],
        1,
      ),
    { name: "TypeError" },
  );

  assert.throws(() => replayRoundOpeningState("not-an-array", 1), {
    name: "TypeError",
  });

  assert.throws(() => replayRoundOpeningState(validRound1, 0), {
    name: "RangeError",
  });
});
