import assert from "node:assert/strict";
import test from "node:test";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function deferredStore() {
  let release;
  let started;
  const readStarted = new Promise((resolve) => {
    started = resolve;
  });
  const store = {
    async get() {
      started();
      await new Promise((resolve) => {
        release = resolve;
      });
      return { state: "unasked" };
    },
    async set() {},
    async skip() {},
    async setIfUnasked() {
      return true;
    },
    async skipIfUnasked() {
      return true;
    },
  };
  return { store, readStarted, release: () => release() };
}

function request(change) {
  return {
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: 100 },
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: 500, basis: "user-setting", estimate: true },
      items: [
        { id: "a", kind: "skill", tokens: 20 },
        { id: "b", kind: "tool", tokens: 30 },
      ],
      measurement: {
        freeSpace: 100,
        residentItems: [
          { id: "a", kind: "skill", tokens: 20 },
          { id: "b", kind: "tool", tokens: 30 },
        ],
      },
    },
    change,
  };
}

function mutateRequest(input) {
  input.key.agent = "other";
  input.report.freeSpace = 900;
  input.previousContext.available.tokens = 9000;
  input.previousContext.items[0].tokens = 9000;
  input.previousContext.items.push({
    id: "caller-added",
    kind: "skill",
    tokens: 1,
  });
  input.previousContext.measurement.freeSpace = 9000;
  input.previousContext.measurement.residentItems[0].tokens = 9000;
  input.previousContext.measurement.residentItems.push({
    id: "caller-resident",
    kind: "skill",
    tokens: 1,
  });
  if (input.change.type === "unload") {
    input.change.ids[0] = "b";
    input.change.ids.push("caller-added");
    input.change.removedIds[0] = "b";
    input.change.removedIds.push("caller-added");
  } else {
    input.change.items[0].tokens = 9000;
    input.change.items.push({ id: "caller-added", kind: "skill", tokens: 1 });
  }
}

function observable(state) {
  return {
    context: state.context,
    scoreInput: state.scoreInput,
    estimate: state.estimate,
    freeSpaceLabel: state.freeSpaceLabel,
  };
}

async function delayedOpen(input) {
  const gate = deferredStore();
  const flow = createContextPromptFlow(gate.store);
  const pending = flow.open(input);
  await gate.readStarted;
  mutateRequest(input);
  gate.release();
  return { flow, state: await pending };
}

test("snapshots nested context inputs before delayed reads and correction retries", async () => {
  for (const change of [
    { type: "expand", items: [{ id: "a", kind: "skill", tokens: 40 }] },
    { type: "unload", ids: ["a", "b"], removedIds: ["a"] },
  ]) {
    const cleanRequest = request(structuredClone(change));
    const controlGate = deferredStore();
    const controlledFlow = createContextPromptFlow(controlGate.store);
    const controlledPending = controlledFlow.open(cleanRequest);
    await controlGate.readStarted;
    controlGate.release();
    const expected = observable(await controlledPending);

    const source = request(structuredClone(change));
    const { state } = await delayedOpen(source);
    assert.deepEqual(
      observable(state),
      expected,
      `${change.type} open snapshot`,
    );
  }

  const skippedInput = request({
    type: "load",
    items: [{ id: "c", kind: "skill", tokens: 12 }],
  });
  const { flow: skipFlow, state: opened } = await delayedOpen(skippedInput);
  assert.equal(opened.freeSpaceLabel, "Free space: 100 tokens");
  const skipped = await skipFlow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["model-a"],
  });
  assert.equal(skipped.saved.state, "skipped");

  const editGate = deferredStore();
  const editFlow = createContextPromptFlow(editGate.store);
  const initialGate = deferredStore();
  const initialFlow = createContextPromptFlow(initialGate.store);
  const initialPending = initialFlow.open(request({ type: "load", items: [] }));
  await initialGate.readStarted;
  initialGate.release();
  await initialPending;

  const correction = request({
    type: "expand",
    items: [{ id: "a", kind: "skill", tokens: 40 }],
  });
  const editPending = editFlow.edit(correction);
  await editGate.readStarted;
  mutateRequest(correction);
  editGate.release();
  const editState = await editPending;
  assert.equal(editState.freeSpaceLabel, "Free space: 100 tokens");

  const invalid = await editFlow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["invalid"],
  });
  assert.ok(invalid.problem);
  assert.ok(invalid.view);
  const retried = await editFlow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["64000"],
  });
  assert.equal(retried.userSetting, 64_000);
  assert.equal(retried.freeSpaceLabel, "Free space: 100 tokens");
});
