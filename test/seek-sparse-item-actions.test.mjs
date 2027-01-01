import assert from "node:assert/strict";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";

const time = "2026-12-30T12:00:00.000Z";

function event(type, round, item, cause) {
  if (type === "round-end") return { type, time, round };
  return {
    type,
    item: { kind: item.kind, id: item.id },
    ...(type === "load" ? { cause } : {}),
    time,
    round,
  };
}

function scan(history, item, boundary, direction, filter) {
  const rounds = new Map();
  for (const current of history) {
    let row = rounds.get(current.round);
    if (!row) {
      row = { events: [], completed: false };
      rounds.set(current.round, row);
    }
    if (current.type === "round-end") row.completed = true;
    else if (current.item.kind === item.kind && current.item.id === item.id) {
      const selected =
        !filter ||
        (filter.action === "load" &&
          current.type === "load" &&
          (!filter.cause || current.cause === filter.cause)) ||
        (filter.action === "first-use" && current.type === "use") ||
        (filter.action === "unload" && current.type === "unload");
      if (selected) row.events.push(current);
    }
  }
  const selectedRounds = [...rounds.keys()]
    .filter((round) =>
      direction === "previous" ? round < boundary : round > boundary,
    )
    .sort((a, b) => (direction === "previous" ? b - a : a - b));
  for (const round of selectedRounds) {
    const row = rounds.get(round);
    if (row.events.length)
      return {
        status: row.completed ? "completed" : "unfinished",
        round,
        events: row.events,
      };
  }
  return { status: "missing" };
}

test("all action and cause filters match a scan through interleaved appends", () => {
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  const history = [
    event("load", 1, skill, "user"),
    event("load", 1, tool, "automatic"),
    event("use", 1, skill),
    event("unload", 1, skill),
    event("round-end", 1),
    event("load", 4, skill, "automatic"),
    event("load", 4, skill, "user"),
    event("use", 4, skill),
    event("round-end", 4),
    event("unload", 7, skill),
  ];
  const seek = createEventItemRoundSeek(history);
  const filters = [
    undefined,
    { action: "load" },
    { action: "load", cause: "user" },
    { action: "load", cause: "automatic" },
    { action: "first-use" },
    { action: "unload" },
  ];
  for (const filter of filters) {
    for (const direction of ["previous", "next"]) {
      for (let boundary = 0; boundary <= 9; boundary++) {
        assert.deepEqual(
          seek[direction](skill, boundary, filter),
          scan(history, skill, boundary, direction, filter),
        );
      }
    }
  }

  const prior = seek.previous(skill, 8);
  const appended = event("load", 7, skill, "automatic");
  seek.append(appended);
  history.push(appended);
  assert.deepEqual(
    prior.events.map((entry) => entry.type),
    ["unload"],
  );
  for (const filter of filters) {
    assert.deepEqual(
      seek.previous(skill, 8, filter),
      scan(history, skill, 8, "previous", filter),
    );
    assert.deepEqual(
      seek.next(skill, 4, filter),
      scan(history, skill, 4, "next", filter),
    );
  }
  seek.append(event("round-end", 7));
  assert.equal(seek.previous(skill, 8).status, "completed");
});

test("sparse action indexes seek long histories with logarithmic lookup work", () => {
  const target = { kind: "belt", id: "rare" };
  const history = [];
  const totalRounds = 80_000;
  const rareCount = Math.floor(totalRounds / 313);
  for (let round = 1; round <= totalRounds; round++) {
    if (round % 313 === 0) {
      history.push(
        event("load", round, target, round % 2 ? "user" : "automatic"),
      );
      history.push(event("use", round, target));
    } else {
      history.push(
        event("load", round, { kind: "skill", id: `other-${round}` }, "user"),
      );
    }
    history.push(event("round-end", round));
  }
  assert.equal(
    history.filter(
      (entry) => entry.type === "load" && entry.item.id === target.id,
    ).length,
    rareCount,
  );
  const seek = createEventItemRoundSeek(history);
  const filters = [
    undefined,
    { action: "load" },
    { action: "load", cause: "user" },
    { action: "load", cause: "automatic" },
    { action: "first-use" },
    { action: "unload" },
  ];
  const maxBinarySearchSteps = Math.ceil(Math.log2(rareCount + 1));
  for (let request = 0; request < 2_000; request++) {
    const boundary = (request * 37) % (totalRounds + 1);
    const filter = filters[request % filters.length];
    const direction = request % 2 ? "previous" : "next";
    const matches = (round) =>
      round % 313 === 0 &&
      (filter?.action !== "load" ||
        !filter.cause ||
        (round % 2 ? "user" : "automatic") === filter.cause) &&
      filter?.action !== "unload";
    let expectedRound =
      direction === "previous"
        ? Math.floor((boundary - 1) / 313) * 313
        : Math.ceil((boundary + 1) / 313) * 313;
    if (filter?.action === "load" && filter.cause) {
      while (
        expectedRound > 0 &&
        expectedRound <= totalRounds &&
        !matches(expectedRound)
      )
        expectedRound += direction === "previous" ? -313 : 313;
    }
    const expectedEvents =
      filter?.action === "first-use"
        ? [event("use", expectedRound, target)]
        : filter?.action === "load"
          ? [
              event(
                "load",
                expectedRound,
                target,
                expectedRound % 2 ? "user" : "automatic",
              ),
            ]
          : [
              event(
                "load",
                expectedRound,
                target,
                expectedRound % 2 ? "user" : "automatic",
              ),
              event("use", expectedRound, target),
            ];
    const expected =
      expectedRound > 0 &&
      expectedRound <= totalRounds &&
      matches(expectedRound)
        ? {
            status: "completed",
            round: expectedRound,
            events: expectedEvents,
          }
        : { status: "missing" };
    assert.deepEqual(seek[direction](target, boundary, filter), expected);
    assert.ok(
      seek.getLastLookupSteps() <= maxBinarySearchSteps + 2,
      `lookup used ${seek.getLastLookupSteps()} steps at boundary ${boundary}`,
    );
  }
});
