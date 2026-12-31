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

const item = { kind: "belt", id: "synthetic-belt" };

function userLoad(use) {
  return {
    type: "load",
    item,
    cause: "user",
    time: `2026-12-30T12:00:${String(use).padStart(2, "0")}.000Z`,
    round: 1,
  };
}

function ignoredEvents(use) {
  return [
    {
      type: "unload",
      item,
      time: `2026-12-30T12:01:${String(use).padStart(2, "0")}.000Z`,
      round: 1,
    },
    {
      type: "load",
      item,
      cause: "automatic",
      time: `2026-12-30T12:02:${String(use).padStart(2, "0")}.000Z`,
      round: 1,
    },
  ];
}

function roundTrip(state) {
  return readStarState(writeStarState(state));
}

function runHistory(observationCount, timing) {
  let state = roundTrip({ ...newStarState });
  const outputs = [];
  const creditUses = [];
  let userUses = 0;
  let observed = false;
  const finalUse = Math.max(30, (Math.floor(observationCount / 5) + 2) * 5);

  for (let use = 1; use <= finalUse; use += 1) {
    if (!observed && userUses === observationCount) {
      observed = true;
      const result = noticeStar(state, timing);
      state = roundTrip(result.state);
      outputs.push(result.message);
      assert.equal(result.state.toolBeltsStarred, true);

      // Repeated observations and unload/reload events must not complete a
      // pending thanks or change the user-use count, including after reopen.
      const repeated = noticeStar(state, timing);
      state = roundTrip(repeated.state);
      outputs.push(repeated.message);
      const ignored = countCommand(state, ignoredEvents(use));
      state = roundTrip(ignored.state);
      outputs.push(ignored.message);
      assert.equal(ignored.counted, false);
      assert.equal(ignored.state.uses, userUses);
      assert.equal(state.uses, userUses);
      assert.equal(state.thanked, timing === "straight-away");
    }

    const counted = countCommand(state, [userLoad(use)]);
    assert.equal(counted.counted, true);
    const step = messageForUse(counted.state);
    state = roundTrip(step.state);
    outputs.push(step.message);
    userUses += 1;
    if (step.message === "credit-author") creditUses.push(userUses);
    assert.equal(state.uses, userUses);

    const ignored = countCommand(state, ignoredEvents(use));
    state = roundTrip(ignored.state);
    outputs.push(ignored.message);
    assert.equal(ignored.counted, false);
    assert.equal(ignored.state.uses, userUses);
    assert.equal(state.uses, userUses);
  }

  // A repeat after the history is a no-op too.
  const repeat = noticeStar(state, timing);
  state = roundTrip(repeat.state);
  outputs.push(repeat.message);
  assert.equal(repeat.message, null);
  assert.equal(repeat.state.uses, userUses);
  assert.equal(state.uses, userUses);

  return { outputs, state, userUses, creditUses };
}

test("first star observation around every fifth use through thirty", async (t) => {
  for (const milestone of [5, 10, 15, 20, 25, 30]) {
    for (const [position, firstObservationUse] of [
      ["before", milestone - 1],
      ["at", milestone],
      ["after", milestone + 1],
    ]) {
      await t.test(`${position} use ${milestone}`, async () => {
        const observationCount = firstObservationUse;
        const straight = runHistory(observationCount, "straight-away");
        const deferred = runHistory(observationCount, "next-fifth-use");

        assert.equal(straight.userUses, deferred.userUses);
        assert.equal(straight.state.uses, deferred.state.uses);
        assert.equal(straight.state.toolBeltsStarred, true);
        assert.equal(deferred.state.toolBeltsStarred, true);
        assert.equal(straight.state.thanked, true);
        assert.equal(deferred.state.thanked, true);

        const thankCount = (result) =>
          result.outputs.filter((message) => message === "thank").length;
        assert.equal(thankCount(straight), 1);
        assert.equal(thankCount(deferred), 1);

        const firstStraightCredit = (Math.floor(observationCount / 5) + 1) * 5;
        const firstDeferredCredit = (Math.floor(observationCount / 5) + 2) * 5;
        const expectedCredits = (firstUse, lastUse) => {
          const uses = [];
          for (let use = firstUse; use <= lastUse; use += 5) uses.push(use);
          return uses;
        };
        assert.deepEqual(
          straight.creditUses,
          expectedCredits(firstStraightCredit, straight.userUses),
        );
        assert.deepEqual(
          deferred.creditUses,
          expectedCredits(firstDeferredCredit, deferred.userUses),
        );
      });
    }
  }
});

test("no star observation preserves the ordinary reminder schedule", () => {
  let state = { ...newStarState };
  const messages = [];
  for (let use = 1; use <= 30; use += 1) {
    state = countCommand(state, [userLoad(use)]).state;
    const result = messageForUse(state);
    state = result.state;
    if (result.message !== null) messages.push([use, result.message]);
  }
  assert.deepEqual(messages, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
  assert.equal(state.toolBeltsStarred, false);
  assert.equal(state.thanked, false);
});
