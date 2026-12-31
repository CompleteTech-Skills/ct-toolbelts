import test from "node:test";
import assert from "node:assert/strict";
import {
  countCommand,
  messageForUse,
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function load(id, cause, kind = "skill") {
  return { type: "load", item: { kind, id }, cause };
}

function action(type, id) {
  return { type, item: { kind: "skill", id } };
}

function serialized(state) {
  return readStarState(writeStarState(state));
}

const ledger = Array.from({ length: 30 }, (_, index) => {
  const use = index + 1;
  if (use % 10 === 0) return [use, "ask-author"];
  if (use % 5 === 0) return [use, "ask-tool-belts"];
  return null;
}).filter(Boolean);
const boundaries = new Set([3, 8, 14, 21, 27]);

function expectedFor(initial) {
  if (initial.dontAskAgain) return [];
  if (initial.toolBeltsStarred && initial.thanked)
    return [5, 10, 15, 20, 25, 30].map((use) => [use, "credit-author"]);
  return ledger;
}

function commandBatches(shape, commandNumber) {
  const id = `${shape}-${commandNumber}`;
  const userLoads =
    shape === "whole-belt"
      ? [
          load(id, "user", "belt"),
          load(`${id}-a`, "user"),
          load(`${id}-b`, "user"),
          load(`${id}-c`, "user"),
        ]
      : [load(`${id}-a`, "user")];

  // Automatic reloads can share a counted command's batch or arrive in a
  // separate batch between counted commands; neither adds a reminder use.
  if (commandNumber % 3 === 1)
    userLoads.push(load(`${id}-automatic`, "automatic"));
  return userLoads;
}

function runHistory(shape, initial) {
  let state = { ...initial };
  let countedUses = 0;
  const milestones = [];

  function applyBatch(batch, shouldCount) {
    const counted = countCommand(state, batch);
    assert.equal(counted.counted, shouldCount);
    state = counted.state;
    if (!counted.counted) return;
    countedUses += 1;
    const evaluated = messageForUse(state);
    state = evaluated.state;
    if (evaluated.message !== null)
      milestones.push([state.uses, evaluated.message]);
    assert.equal(state.uses, countedUses);
  }

  for (let commandNumber = 1; commandNumber <= 30; commandNumber += 1) {
    applyBatch(commandBatches(shape, commandNumber), true);

    // These batches contain only uses and unloads, so they cannot advance the
    // command ledger or emit a reminder.
    applyBatch(
      [
        action("use", `${shape}-${commandNumber}-a`),
        action("unload", `${shape}-${commandNumber}-b`),
      ],
      false,
    );

    if (commandNumber % 4 === 0) {
      applyBatch(
        [load(`${shape}-reload-${commandNumber}`, "automatic")],
        false,
      );
    }

    if (boundaries.has(commandNumber)) state = serialized(state);
  }

  return { state, milestones, countedUses };
}

for (const [label, initial] of [
  ["unstarred", { ...newStarState }],
  [
    "already thanked starred",
    { ...newStarState, toolBeltsStarred: true, thanked: true },
  ],
  ["opted out", { ...newStarState, dontAskAgain: true }],
]) {
  test(`reminder milestones follow command batches through 30 uses (${label})`, () => {
    const wholeBelt = runHistory("whole-belt", initial);
    const individualRequests = runHistory("individual", initial);
    const expected = expectedFor(initial);

    assert.equal(wholeBelt.countedUses, 30);
    assert.equal(individualRequests.countedUses, 30);
    assert.deepEqual(wholeBelt.milestones, expected);
    assert.deepEqual(individualRequests.milestones, expected);
    assert.deepEqual(wholeBelt.state, individualRequests.state);
    assert.equal(wholeBelt.state.uses, 30);
  });
}
