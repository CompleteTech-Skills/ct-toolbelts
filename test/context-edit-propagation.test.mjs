import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  applyContextPromptEdit,
  handleContextPromptEdit,
} from "../packages/picker/src/context-edit-propagation.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
      writes.push(text);
      content = text;
    },
  };
}

test("unknown window becomes known by user entry and keeps labelled estimate", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const key = { agent: "codex", model: "model-a" };
  const unreported = { totalWindow: null, freeSpace: null };

  const initialState = startUsageContext({
    report: unreported,
    userSetting: null,
  });
  assert.equal(initialState.contextBasis, "unknown");
  assert.equal(initialState.estimate, true);

  const opened = await flow.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assert.equal(opened.shouldPrompt, true);

  const stillOpen = applyContextPromptEdit({
    key,
    prompt: opened,
    state: initialState,
  });
  assert.equal(stillOpen.applied, false);
  assert.equal(stillOpen.state, initialState);
  assert.equal(stillOpen.freeSpaceLabel, "Free space not known");
  assert.equal(stillOpen.estimate, true);

  const result = await handleContextPromptEdit({
    flow,
    key,
    state: initialState,
    values: {
      action: ["save-context-size"],
      agent: ["codex"],
      model: ["model-a"],
      tokens: ["128000"],
    },
  });

  assert.equal(result.applied, true);
  assert.equal(result.problem, null);
  assert.equal(result.state.contextBasis, "user-setting");
  assert.equal(result.state.context.available.tokens, 128_000);
  assert.equal(result.state.contextEstimate, true);
  assert.equal(result.estimate, true);
  assert.equal(result.scoreInput.totalContext, 128_000);
  assert.equal(result.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.equal(file.writes.length, 1);
});

test("an unasked prompt does not clear an existing user setting", async () => {
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));
  const key = { agent: "codex", model: "model-unasked" };
  const report = { totalWindow: null, freeSpace: null };
  const state = startUsageContext({ report, userSetting: 150_000 });

  const prompt = await flow.open({
    key,
    report,
    personPresent: false,
  });
  assert.deepEqual(prompt.saved, { state: "unasked" });
  assert.equal(prompt.view, null);

  const result = applyContextPromptEdit({ key, prompt, state });

  assert.equal(result.applied, false);
  assert.equal(result.problem, null);
  assert.equal(result.state, state);
  assert.equal(result.state.contextBasis, "user-setting");
  assert.equal(result.state.context.available.tokens, 150_000);
  assert.equal(result.scoreInput.totalContext, 150_000);
  assert.equal(result.freeSpaceLabel, "Free space: 150000 tokens (estimate)");
  assert.equal(file.writes.length, 0);
});

test("editing later preserves existing item observations and expanded instructions", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify(["claude", "sonnet"])]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const key = { agent: "claude", model: "sonnet" };
  const unreported = { totalWindow: null, freeSpace: null };

  let usageState = startUsageContext({
    report: unreported,
    userSetting: 100_000,
  });
  usageState = applyUsageContext(usageState, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "review",
        tokens: 1_200,
        loaded: true,
        resident: false,
      },
      {
        kind: "tool",
        serverId: "code",
        name: "deferred",
        tokens: 800,
        loaded: true,
        definitionInContext: false,
        resident: false,
      },
    ],
  });
  // Expand the skill instructions later.
  usageState = applyUsageContext(usageState, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "review",
        tokens: 4_500,
        loaded: true,
        resident: false,
      },
      {
        kind: "tool",
        serverId: "code",
        name: "deferred",
        tokens: 800,
        loaded: true,
        definitionInContext: false,
        resident: false,
      },
    ],
  });

  const opened = await flow.edit({
    key,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: usageState.context,
  });
  assert.ok(opened.view !== null);

  const edited = await handleContextPromptEdit({
    flow,
    key,
    state: usageState,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["sonnet"],
      tokens: ["200000"],
    },
  });

  assert.equal(edited.applied, true);
  assert.equal(edited.problem, null);
  assert.equal(edited.state.contextBasis, "user-setting");
  assert.equal(edited.state.context.available.tokens, 200_000);
  assert.deepEqual(edited.state.items, usageState.items);
  assert.equal(edited.state.items.length, 2);
  assert.equal(edited.state.context.items.length, 1);
  const expandedSkill = edited.state.context.items.find(
    (item) => item.kind === "skill",
  );
  assert.equal(expandedSkill.tokens, 4_500);
  const deferredTool = edited.state.items.find((item) => item.kind === "tool");
  assert.equal(deferredTool.definitionInContext, false);
  assert.equal(deferredTool.inContext, false);
  assert.equal(edited.scoreInput.totalContext, 200_000);
  assert.equal(edited.scoreInput.items.length, 1);
  assert.equal(edited.estimate, true);
  // Only the 4500-token resident skill counts against free space.
  assert.equal(edited.freeSpaceLabel, "Free space: 195500 tokens (estimate)");
});

test("skipping keeps context unknown and reopening stays quiet", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const key = { agent: "codex", model: "model-b" };
  const unreported = { totalWindow: null, freeSpace: null };

  const initialState = startUsageContext({
    report: unreported,
    userSetting: null,
  });
  await flow.open({ key, report: unreported, personPresent: true });

  const skipped = await handleContextPromptEdit({
    flow,
    key,
    state: initialState,
    values: {
      action: ["skip-context-size"],
      agent: ["codex"],
      model: ["model-b"],
    },
  });

  assert.equal(skipped.applied, false);
  assert.equal(skipped.problem, null);
  assert.equal(skipped.state, initialState);
  assert.equal(skipped.state.contextBasis, "unknown");
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(skipped.estimate, true);
  assert.deepEqual(skipped.prompt.saved, { state: "skipped" });

  const reopenedFlow = createContextPromptFlow(openContextSizes(file));
  const reopened = await reopenedFlow.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assert.equal(reopened.shouldPrompt, false);
  assert.equal(reopened.view, null);
  assert.deepEqual(reopened.saved, { state: "skipped" });
});

test("refuses answer when active model or agent changes while prompt is open", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const originalKey = { agent: "claude", model: "model-a" };
  const changedModelKey = { agent: "claude", model: "model-b" };
  const unreported = { totalWindow: null, freeSpace: null };

  const stateForModelB = startUsageContext({
    report: unreported,
    userSetting: 64_000,
  });

  await flow.open({
    key: originalKey,
    report: unreported,
    personPresent: true,
  });

  // Case 1: submitted form matches original prompt key, but active state switched to model-b.
  const mismatchActive = await handleContextPromptEdit({
    flow,
    key: changedModelKey,
    state: stateForModelB,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["model-a"],
      tokens: ["200000"],
    },
  });
  assert.equal(mismatchActive.applied, false);
  assert.match(mismatchActive.problem, /does not match/i);
  assert.equal(mismatchActive.state, stateForModelB);
  assert.equal(mismatchActive.state.context.available.tokens, 64_000);
  assert.equal(
    mismatchActive.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  // Case 2: submitted form carries a different model than the open prompt.
  await flow.edit({
    key: originalKey,
    report: unreported,
    personPresent: true,
  });
  const writesBefore = file.writes.length;
  const mismatchForm = await handleContextPromptEdit({
    flow,
    key: originalKey,
    state: stateForModelB,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["model-b"],
      tokens: ["200000"],
    },
  });
  assert.equal(mismatchForm.applied, false);
  assert.match(mismatchForm.problem, /does not match/i);
  assert.equal(mismatchForm.state, stateForModelB);
  assert.equal(file.writes.length, writesBefore);
});

test("later real report replaces fallback and honours reported capacity over user edits", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify(["codex", "model-c"])]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const key = { agent: "codex", model: "model-c" };

  let usageState = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 100_000,
  });
  assert.equal(usageState.contextBasis, "user-setting");
  assert.equal(usageState.estimate, true);

  // Real mid-session report arrives with free-space and a resident skill.
  usageState = applyUsageContext(
    usageState,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "docs",
          tokens: 3_000,
          loaded: true,
          resident: true,
          residentTokens: 2_500,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 140_000 },
      userSetting: 100_000,
    },
  );
  assert.equal(usageState.contextBasis, "free-space");
  assert.equal(usageState.contextEstimate, false);
  assert.deepEqual(usageState.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "docs"]), kind: "skill", tokens: 2_500 },
  ]);

  // User tries to edit fallback setting after real report is already present.
  await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 140_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: usageState.context,
  });
  const result = await handleContextPromptEdit({
    flow,
    key,
    state: usageState,
    values: {
      action: ["save-context-size"],
      agent: ["codex"],
      model: ["model-c"],
      tokens: ["250000"],
    },
  });

  assert.equal(result.applied, false);
  assert.equal(result.problem, null);
  assert.equal(result.state, usageState);
  assert.equal(result.state.contextBasis, "free-space");
  assert.equal(result.state.context.measurement.freeSpace, 140_000);
  assert.deepEqual(result.state.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "docs"]), kind: "skill", tokens: 2_500 },
  ]);
  assert.equal(result.scoreInput.freeContext, 140_000);
  assert.equal(result.estimate, false);
  assert.equal(result.freeSpaceLabel, "Free space: 140000 tokens");
});

test("failed storage produces no optimistic change", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify(["claude", "opus"])]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const key = { agent: "claude", model: "opus" };
  const unreported = { totalWindow: null, freeSpace: null };

  const initialState = startUsageContext({
    report: unreported,
    userSetting: 100_000,
  });
  await flow.edit({ key, report: unreported, personPresent: true });

  file.failReplace = true;
  const failedSave = await handleContextPromptEdit({
    flow,
    key,
    state: initialState,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["opus"],
      tokens: ["200000"],
    },
  });

  assert.equal(failedSave.applied, false);
  assert.match(failedSave.problem, /Could not save context size/i);
  assert.equal(failedSave.state, initialState);
  assert.equal(failedSave.state.context.available.tokens, 100_000);
  assert.equal(failedSave.scoreInput.totalContext, 100_000);
  assert.equal(failedSave.estimate, true);
  assert.equal(
    failedSave.freeSpaceLabel,
    "Free space: 100000 tokens (estimate)",
  );
  assert.equal(file.writes.length, 0);
  assert.equal(
    JSON.parse(file.content)[JSON.stringify(["claude", "opus"])],
    100_000,
  );
});

test("honours reported totalWindow over fallback and handles exact key and negative remaining", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify(["claude", "Model-A"])]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const key = { agent: "claude", model: "Model-A" };

  // Reported totalWindow takes precedence over user setting.
  const reportedState = startUsageContext({
    report: { totalWindow: 200_000, freeSpace: null },
    userSetting: 100_000,
  });
  await flow.edit({
    key,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });
  const ignored = await handleContextPromptEdit({
    flow,
    key,
    state: reportedState,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["Model-A"],
      tokens: ["50000"],
    },
  });
  assert.equal(ignored.applied, false);
  assert.equal(ignored.state, reportedState);
  assert.equal(ignored.state.contextBasis, "total-window");
  assert.equal(ignored.state.context.available.tokens, 200_000);
  assert.equal(ignored.estimate, true);
  assert.equal(ignored.freeSpaceLabel, "Free space: 200000 tokens (estimate)");

  // Case difference is rejected by exact key matching.
  const fallbackState = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 100_000,
  });
  const wrongCase = applyContextPromptEdit({
    key: { agent: "claude", model: "model-a" },
    prompt: ignored.prompt,
    state: fallbackState,
  });
  assert.equal(wrongCase.applied, false);
  assert.match(wrongCase.problem, /does not match/i);
  assert.equal(wrongCase.state, fallbackState);

  // User setting smaller than resident items reports unknown free space instead of negative.
  const loadedState = applyUsageContext(fallbackState, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "large",
        tokens: 2_500,
        loaded: true,
        resident: false,
      },
    ],
  });
  await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: loadedState.context,
  });
  const tooSmall = await handleContextPromptEdit({
    flow,
    key,
    state: loadedState,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["Model-A"],
      tokens: ["1000"],
    },
  });
  assert.equal(tooSmall.applied, true);
  assert.equal(tooSmall.state.context.available.tokens, 1_000);
  assert.equal(tooSmall.estimate, true);
  assert.equal(tooSmall.freeSpaceLabel, "Free space not known");
});

test("labels reported capacity minus loaded item estimates as estimated free space", async () => {
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));
  const key = { agent: "codex", model: "model-a" };
  const report = { totalWindow: 200_000, freeSpace: null };
  const initialState = startUsageContext({ report, userSetting: null });
  const state = applyUsageContext(initialState, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "loaded-skill",
        tokens: 2_500,
        loaded: true,
        resident: false,
      },
    ],
  });

  const prompt = await flow.open({
    key,
    report,
    personPresent: true,
    phase: "mid-session",
    previousContext: state.context,
  });
  const result = applyContextPromptEdit({ key, prompt, state });

  assert.equal(result.applied, false);
  assert.equal(result.freeSpaceLabel, "Free space: 197500 tokens (estimate)");
  assert.equal(result.freeSpaceLabel, prompt.freeSpaceLabel);
  assert.equal(result.estimate, true);
});
