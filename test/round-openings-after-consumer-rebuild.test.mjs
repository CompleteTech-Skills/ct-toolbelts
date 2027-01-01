import assert from "node:assert/strict";
import test from "node:test";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";

const time = "2026-12-30T12:00:00.000Z";
const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "tool", id: "tool:beta" };
const gamma = { kind: "belt", id: "belt:gamma" };

const load = (item, cause, round) => ({
  type: "load",
  item,
  cause,
  time,
  round,
});
const unload = (item, round) => ({ type: "unload", item, time, round });
const use = (item, round) => ({ type: "use", item, time, round });
const end = (round) => ({ type: "round-end", time, round });

const originalHistory = [
  load(alpha, "automatic", 1),
  end(1),
  unload(alpha, 2),
  load(alpha, "automatic", 2),
  load(beta, "automatic", 2),
  unload(beta, 2),
  end(2),
  load(gamma, "user", 3),
  use(gamma, 3),
];

const correctedHistory = originalHistory.map((event, position) =>
  position === 3 ? { ...event, cause: "user" } : event,
);

const entry = (item, eventPosition, cause) => ({
  item,
  eventPosition,
  cause,
});

const expectedOpenings = [
  {
    round: 1,
    completed: true,
    opening: [],
    added: [entry(alpha, 0, "automatic")],
    closing: [entry(alpha, 0, "automatic")],
  },
  {
    round: 2,
    completed: true,
    opening: [entry(alpha, 0, "automatic")],
    added: [entry(beta, 4, "automatic")],
    closing: [entry(alpha, 3, "user")],
  },
  {
    round: 3,
    completed: false,
    opening: [entry(alpha, 3, "user")],
    added: [entry(gamma, 7, "user")],
    closing: [entry(alpha, 3, "user"), entry(gamma, 7, "user")],
  },
];

async function catchUp(history, checkpoint) {
  return catchUpSessionEvents({
    events: { refresh: async () => history },
    checkpoint,
  });
}

function assertOpeningTable(history, expected = expectedOpenings) {
  assert.equal(
    history.some((event) => "text" in event),
    false,
  );
  assert.deepEqual(
    expected.map(({ round }) => replayRoundOpeningState(history, round)),
    expected,
  );
}

test("consumer rebuild restores round openings after an already-read event changes", async () => {
  assert.equal(originalHistory.length, correctedHistory.length);
  assert.deepEqual(originalHistory.slice(0, 3), correctedHistory.slice(0, 3));
  assert.equal(originalHistory[3].cause, "automatic");
  assert.equal(correctedHistory[3].cause, "user");
  assert.deepEqual(originalHistory[3].item, correctedHistory[3].item);

  // Each cut before the changed event can append; every cut including it must rebuild.
  for (let cut = 0; cut <= originalHistory.length; cut++) {
    const result = await catchUp(
      correctedHistory,
      originalHistory.slice(0, cut),
    );
    const rebuildRequired = cut > 3;
    assert.equal(
      result.rebuildRequired,
      rebuildRequired,
      `checkpoint cut ${cut}`,
    );
    assert.deepEqual(
      result.newEvents,
      rebuildRequired ? [] : correctedHistory.slice(cut),
      `new events at checkpoint cut ${cut}`,
    );
    assert.deepEqual(result.checkpoint, correctedHistory);
    assertOpeningTable(result.checkpoint);
  }

  // A shorter log invalidates the former full checkpoint and is replayed from scratch.
  const shortened = correctedHistory.slice(0, -1);
  const shortenedCatchup = await catchUp(shortened, correctedHistory);
  assert.equal(shortenedCatchup.rebuildRequired, true);
  assert.deepEqual(shortenedCatchup.newEvents, []);
  assert.deepEqual(shortenedCatchup.checkpoint, shortened);
  assertOpeningTable(shortenedCatchup.checkpoint, [
    expectedOpenings[0],
    expectedOpenings[1],
    {
      ...expectedOpenings[2],
      closing: [entry(alpha, 3, "user"), entry(gamma, 7, "user")],
    },
  ]);

  // A later clean append is delivered once and preserves the rebuilt history exactly.
  const appendedEvent = use(gamma, 3);
  const afterAppend = [...shortened, appendedEvent];
  const appendCatchup = await catchUp(afterAppend, shortenedCatchup.checkpoint);
  assert.equal(appendCatchup.rebuildRequired, false);
  assert.deepEqual(appendCatchup.newEvents, [appendedEvent]);
  assert.deepEqual(
    [...shortenedCatchup.checkpoint, ...appendCatchup.newEvents],
    afterAppend,
  );
  assert.deepEqual(appendCatchup.checkpoint, afterAppend);
  assertOpeningTable(appendCatchup.checkpoint, [
    expectedOpenings[0],
    expectedOpenings[1],
    { ...expectedOpenings[2], completed: false },
  ]);
});
