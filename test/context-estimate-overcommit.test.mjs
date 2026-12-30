import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

test("mid-session saved estimate handles overcommit and can be edited and reopened", async () => {
  const key = { agent: "codex", model: "model-a" };
  const report = { totalWindow: null, freeSpace: null };
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));

  await flow.open({ key, report, personPresent: true });
  const manual = await flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: ["10000"],
  });
  assert.equal(manual.freeSpaceLabel, "Free space: 10000 tokens (estimate)");

  const cases = [
    { loadedTokens: 9_999, label: "Free space: 1 tokens (estimate)" },
    { loadedTokens: 10_000, label: "Free space: 0 tokens (estimate)" },
    { loadedTokens: 10_001, label: "Free space not known" },
  ];

  for (const scenario of cases) {
    const request = {
      key,
      report,
      personPresent: true,
      phase: "mid-session",
      previousContext: manual.context,
      change: {
        type: "load",
        items: [
          { id: "loaded-skill", kind: "skill", tokens: scenario.loadedTokens },
          {
            id: "deferred-tool",
            kind: "tool",
            tokens: 500,
            definitionInContext: false,
          },
        ],
      },
    };
    const state = await flow.open(request);

    assert.deepEqual(state.saved, { state: "set", tokens: 10_000 });
    assert.deepEqual(state.chosen, { tokens: 10_000, estimate: true });
    assert.equal(state.userSetting, 10_000);
    assert.equal(state.context.available.basis, "user-setting");
    assert.equal(state.context.available.tokens, 10_000);
    assert.equal(state.context.available.estimate, true);
    assert.equal(state.estimate, true);
    assert.equal(state.freeSpaceLabel, scenario.label);
    assert.deepEqual(state.scoreInput, {
      items: [
        { kind: "skill", tokens: scenario.loadedTokens, loaded: true },
        {
          kind: "tool",
          tokens: 500,
          loaded: true,
          definitionInContext: false,
        },
      ],
      totalContext: 10_000,
    });
  }

  const occupied = {
    key,
    report,
    personPresent: true,
    phase: "mid-session",
    previousContext: manual.context,
    change: {
      type: "load",
      items: [
        { id: "loaded-skill", kind: "skill", tokens: 10_001 },
        {
          id: "deferred-tool",
          kind: "tool",
          tokens: 500,
          definitionInContext: false,
        },
      ],
    },
  };
  const overcommitted = await flow.open(occupied);
  assert.equal(overcommitted.scoreInput.totalContext, 10_000);
  assert.equal(overcommitted.freeSpaceLabel, "Free space not known");

  await flow.edit();
  const edited = await flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: ["20000"],
  });
  assert.deepEqual(edited.chosen, { tokens: 20_000, estimate: true });
  assert.equal(edited.freeSpaceLabel, "Free space: 9999 tokens (estimate)");
  assert.equal(edited.scoreInput.totalContext, 20_000);

  const reopened = await createContextPromptFlow(openContextSizes(file)).open(
    occupied,
  );
  assert.deepEqual(reopened.saved, { state: "set", tokens: 20_000 });
  assert.deepEqual(reopened.chosen, { tokens: 20_000, estimate: true });
  assert.equal(reopened.context.available.estimate, true);
  assert.equal(reopened.estimate, true);
  assert.equal(reopened.freeSpaceLabel, "Free space: 9999 tokens (estimate)");
  assert.deepEqual(reopened.scoreInput, edited.scoreInput);
  assert.equal(file.writes.length, 2);
});
