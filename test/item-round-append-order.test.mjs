import assert from "node:assert/strict";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = { kind: "skill", id: "shared" };
const tool = { kind: "tool", id: "shared" };
const load = (round, cause, item = skill) => ({
  type: "load",
  round,
  time,
  item,
  cause,
});
const end = (round) => ({ type: "round-end", round, time });

const open = [
  load(1, "user"),
  end(1),
  end(3),
  load(5, "automatic"),
  load(5, "user", tool),
  { type: "use", round: 5, time, item: skill },
  { type: "unload", round: 5, time, item: skill },
  load(5, "user"),
  // Advancing without a recorded end leaves round 5 unfinished.
  load(8, "automatic"),
];
const finish = [
  { type: "use", round: 8, time, item: tool },
  { type: "unload", round: 8, time, item: skill },
  end(8),
];
const later = [load(12, "user"), end(12)];

const filters = [
  [undefined, () => true],
  [{ action: undefined }, () => true],
  [{ action: "load" }, (e) => e.type === "load"],
  [{ action: "load", cause: "user" }, (e) => e.cause === "user"],
  [{ action: "load", cause: "automatic" }, (e) => e.cause === "automatic"],
  [{ action: "first-use" }, (e) => e.type === "use"],
  [{ action: "unload" }, (e) => e.type === "unload"],
];

function scan(history, events, direction, boundary) {
  const nearest =
    direction === "previous"
      ? events.findLast((e) => e.round < boundary)
      : events.find((e) => e.round > boundary);
  if (!nearest) return { status: "missing" };
  const { round } = nearest;
  const completed = history.some(
    (e) => e.type === "round-end" && e.round === round,
  );
  return {
    status: completed ? "completed" : "unfinished",
    round,
    events: events.filter((e) => e.round === round),
  };
}

function checkLookups(seek, history) {
  const rebuilt = createEventItemRoundSeek(history);
  const boundaries = new Set([0, Number.MAX_SAFE_INTEGER]);
  for (const { round } of history) {
    boundaries.add(round - 1);
    boundaries.add(round);
    if (round < Number.MAX_SAFE_INTEGER) boundaries.add(round + 1);
  }
  for (const item of [skill, tool]) {
    const actions = history.filter(
      (e) => e.item?.kind === item.kind && e.item.id === item.id,
    );
    for (const [filter, matches] of filters) {
      const events = actions.filter(matches);
      for (const direction of ["previous", "next"]) {
        for (const boundary of boundaries) {
          const expected = scan(history, events, direction, boundary);
          const label = `${item.kind} ${direction} from ${boundary} with ${JSON.stringify(filter)}`;
          assert.deepEqual(
            seek[direction](item, boundary, filter),
            expected,
            label,
          );
          assert.deepEqual(
            rebuilt[direction](item, boundary, filter),
            expected,
            label,
          );
        }
      }
    }
  }
}

function checkAppends(seek, prefix, additions) {
  const history = [...prefix];
  checkLookups(seek, history);
  for (const event of additions) {
    seek.append(event);
    history.push(event);
    checkLookups(seek, history);
  }
}

function checkRejection(prefix, rejected, recovery) {
  const label = `${rejected.type} at round ${rejected.round}`;
  assert.throws(
    () => createEventItemRoundSeek([...prefix, rejected]),
    TypeError,
    label,
  );
  // Reach the same last round by appending events or building from history.
  for (const initialSize of new Set([0, prefix.length])) {
    const seek = createEventItemRoundSeek(prefix.slice(0, initialSize));
    for (const event of prefix.slice(initialSize)) seek.append(event);
    assert.throws(() => seek.append(rejected), TypeError, label);
    checkAppends(seek, prefix, recovery);
  }
}

test("sparse rounds with equal timestamps match a linear scan after every append", () => {
  checkAppends(
    createEventItemRoundSeek([]),
    [],
    [...open, ...finish, ...later],
  );
});

test("stale actions and late ends cannot change earlier rounds across items", () => {
  for (const rejected of [
    load(6, "automatic"),
    load(7, "user", tool),
    { type: "use", round: 5, time, item: tool },
    { type: "unload", round: 7, time, item: skill },
    end(5),
  ]) {
    checkRejection(open, rejected, [...finish, ...later]);
  }
});

test("a round end bars further actions and duplicate ends even for an empty round", () => {
  const closed = [...open, ...finish];
  for (const rejected of [
    load(8, "user"),
    { type: "use", round: 8, time, item: skill },
    { type: "unload", round: 8, time, item: tool },
    end(8),
  ]) {
    checkRejection(closed, rejected, later);
  }
  const empty = [...closed, end(10)];
  for (const rejected of [
    load(9, "user"),
    end(9),
    load(10, "automatic", tool),
    end(10),
  ]) {
    checkRejection(empty, rejected, later);
  }
});

test("only positive safe integers can identify recorded rounds", () => {
  for (const round of [
    0,
    -1,
    8.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "9",
    undefined,
  ]) {
    checkRejection([], load(round, "user"), [load(1, "user"), end(1)]);
    checkRejection(open, end(round), [...finish, ...later]);
  }
  const last = Number.MAX_SAFE_INTEGER;
  checkAppends(createEventItemRoundSeek(open), open, [
    load(last, "user"),
    end(last),
  ]);
});
