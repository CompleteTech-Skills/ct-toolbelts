import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalSequence } from "../packages/picker/src/pin-removal-sequence-preview.ts";

const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");

function memoryStore(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

function delayedStore(pins) {
  let entered;
  let release;
  const reachedRead = new Promise((resolveRead) => {
    entered = resolveRead;
  });
  const readGate = new Promise((resolveRead) => {
    release = resolveRead;
  });
  let contents = JSON.stringify({ format: 1, pins });
  const store = openPinStore({
    async read() {
      entered();
      await readGate;
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
  return { store, reachedRead, release: () => release() };
}

const pin = (belt, agent, project) => ({ belt, agent, project });
const clone = (value) => structuredClone(value);

test("parallel previews keep their validated request while delayed reads yield", async () => {
  const sharedProjectPin = pin("shared-one", "codex", alpha);
  const sharedGlobalPin = pin("shared-one", "codex", null);
  const pinsOne = [
    sharedGlobalPin,
    sharedProjectPin,
    pin("shared-one", "pi", alpha),
  ];
  const pinsTwo = [
    pin("shared-two", "claude-code", null),
    pin("shared-two", "claude-code", beta),
    pin("shared-two", "antigravity", beta),
  ];
  const firstInput = {
    store: delayedStore(pinsOne),
    belt: "shared-one",
    agents: ["codex", "pi"],
    projects: [alpha],
    removals: [sharedProjectPin, sharedGlobalPin],
  };
  const secondInput = {
    store: delayedStore(pinsTwo),
    belt: "shared-two",
    agents: ["claude-code", "antigravity"],
    projects: [beta],
    removals: [
      pin("shared-two", "claude-code", beta),
      pin("shared-two", "claude-code", null),
    ],
  };
  const baseline = (input) => ({
    belt: input.belt,
    agents: clone(input.agents),
    projects: clone(input.projects),
    removals: clone(input.removals),
  });
  const expectedOneInput = baseline(firstInput);
  const expectedTwoInput = baseline(secondInput);
  const expectedOne = previewPinRemovalSequence({
    ...expectedOneInput,
    store: memoryStore(pinsOne),
  });
  const expectedTwo = previewPinRemovalSequence({
    ...expectedTwoInput,
    store: memoryStore(pinsTwo),
  });

  const firstPreview = previewPinRemovalSequence({
    ...firstInput,
    store: firstInput.store.store,
  });
  const secondPreview = previewPinRemovalSequence({
    ...secondInput,
    store: secondInput.store.store,
  });
  await Promise.all([
    firstInput.store.reachedRead,
    secondInput.store.reachedRead,
  ]);

  sharedProjectPin.project = beta;
  sharedProjectPin.belt = "changed";
  sharedGlobalPin.belt = "changed";
  firstInput.removals.splice(1, 1);
  firstInput.projects[0] = beta;
  firstInput.agents.reverse();
  firstInput.belt = "changed";
  secondInput.removals[0].project = alpha;
  secondInput.removals.pop();
  secondInput.projects[0] = alpha;
  secondInput.agents.reverse();
  secondInput.belt = "changed";

  firstInput.store.release();
  secondInput.store.release();
  const [actualOne, actualTwo, baselineOne, baselineTwo] = await Promise.all([
    firstPreview,
    secondPreview,
    expectedOne,
    expectedTwo,
  ]);
  assert.deepEqual(actualOne, baselineOne);
  assert.deepEqual(actualTwo, baselineTwo);
  assert.deepEqual(await memoryStore(pinsOne).list(), pinsOne);
  assert.deepEqual(await memoryStore(pinsTwo).list(), pinsTwo);
});
