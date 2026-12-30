import test from "node:test";
import assert from "node:assert/strict";
import {
  countCommand,
  messageForUse,
  newStarState,
  noticeStar,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const userLoad = (id = "belt") => ({
  type: "load",
  item: { kind: "belt", id },
  cause: "user",
  time: "2026-12-30T00:00:00.000Z",
  round: 1,
});
const automaticLoad = { ...userLoad(), cause: "automatic" };

test("unstarred reminders follow the schedule through use 30", () => {
  let state = { ...newStarState };
  const messages = [];
  for (let use = 1; use <= 30; use++) {
    state = countCommand(state, [userLoad()]).state;
    messages.push(messageForUse(state).message);
  }
  assert.deepEqual(
    messages.flatMap((message, index) =>
      message ? [[index + 1, message]] : [],
    ),
    [
      [5, "ask-tool-belts"],
      [10, "ask-author"],
      [15, "ask-tool-belts"],
      [20, "ask-author"],
      [25, "ask-tool-belts"],
      [30, "ask-author"],
    ],
  );
  state = countCommand(state, [userLoad()]).state;
  assert.equal(messageForUse(state).message, null);
});

test("one or more user loads in one command count once", () => {
  const initial = { ...newStarState };
  const result = countCommand(initial, [userLoad("a"), userLoad("b")]);
  assert.deepEqual(result, {
    state: { ...initial, uses: 1 },
    counted: true,
  });
  assert.deepEqual(initial, newStarState);
});

test("automatic loads, unloads, uses, round ends and searches do not count", () => {
  const ignored = [
    automaticLoad,
    { type: "unload", item: { kind: "belt", id: "belt" }, time: "x", round: 1 },
    { type: "use", item: { kind: "belt", id: "belt" }, time: "x", round: 1 },
    { type: "round-end", time: "x", round: 1 },
    { type: "search", time: "x", round: 1 },
  ];
  assert.deepEqual(countCommand({ ...newStarState }, ignored), {
    state: { ...newStarState },
    counted: false,
  });
});

test("starred reminders credit the author every fifth use", () => {
  let state = { ...newStarState, toolBeltsStarred: true, thanked: true };
  const messages = [];
  for (let use = 1; use <= 30; use++) {
    state = countCommand(state, [userLoad()]).state;
    messages.push(messageForUse(state).message);
  }
  assert.deepEqual(
    messages.flatMap((message, index) =>
      message ? [[index + 1, message]] : [],
    ),
    [5, 10, 15, 20, 25, 30].map((use) => [use, "credit-author"]),
  );
});

test("star notice thanks once straight away or at the next fifth use", () => {
  const straight = noticeStar({ ...newStarState }, "straight-away");
  assert.equal(straight.message, "thank");
  assert.equal(straight.state.thanked, true);
  assert.equal(noticeStar(straight.state, "straight-away").message, null);

  let next = noticeStar({ ...newStarState, uses: 4 }, "next-fifth-use");
  assert.equal(next.message, null);
  assert.equal(next.state.thanked, false);
  next = countCommand(next.state, [userLoad()]).state;
  assert.deepEqual(messageForUse(next), {
    state: { ...next, thanked: true },
    message: "thank",
  });
  assert.equal(
    messageForUse({ ...next, thanked: true }).message,
    "credit-author",
  );
});

test("don't ask again silences all messages and still counts", () => {
  let state = { ...newStarState, dontAskAgain: true };
  for (let uses = 1; uses <= 10; uses++) {
    state = countCommand(state, [userLoad()]).state;
    assert.equal(messageForUse(state).message, null);
  }
  const notice = noticeStar(state, "straight-away");
  assert.equal(notice.message, null);
  assert.equal(notice.state.toolBeltsStarred, true);
});

test("saved state round-trips only the five state fields", () => {
  const state = {
    version: 1,
    uses: 19,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: true,
  };
  const text = writeStarState(state);
  assert.deepEqual(Object.keys(JSON.parse(text)), [
    "version",
    "uses",
    "toolBeltsStarred",
    "thanked",
    "dontAskAgain",
  ]);
  assert.deepEqual(readStarState(text), state);
  assert.deepEqual(readStarState(null), newStarState);
});

test("malformed state, unknown fields and invalid counts throw", () => {
  for (const text of [
    "{",
    JSON.stringify({ ...newStarState, extra: true }),
    JSON.stringify({ ...newStarState, uses: -1 }),
    JSON.stringify({ ...newStarState, uses: 1.5 }),
    JSON.stringify({ ...newStarState, uses: Number.MAX_SAFE_INTEGER + 1 }),
    JSON.stringify({ ...newStarState, uses: "1" }),
    JSON.stringify({ ...newStarState, version: 2 }),
    JSON.stringify({ ...newStarState, thanked: 1 }),
  ]) {
    assert.throws(() => readStarState(text), TypeError);
  }
  assert.throws(() => writeStarState({ ...newStarState, uses: -1 }), TypeError);
});
