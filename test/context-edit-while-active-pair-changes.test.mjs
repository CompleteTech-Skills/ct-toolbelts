import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleContextPromptEdit } from "../packages/picker/src/context-edit-propagation.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function deferredMemoryFile(initial) {
  let content = initial;
  const writes = [];
  const pendingWrites = [];

  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    get pendingWrites() {
      return pendingWrites;
    },
    async read() {
      return content;
    },
    async replace(text) {
      const gate = deferred();
      const entry = {
        text,
        started: true,
        resolve() {
          writes.push(text);
          content = text;
          gate.resolve();
        },
        reject(error) {
          gate.reject(error);
        },
      };
      pendingWrites.push(entry);
      return gate.promise;
    },
  };
}

async function waitForPendingWrite(file, count = 1) {
  for (let i = 0; i < 50; i += 1) {
    if (file.pendingWrites.length >= count) {
      return file.pendingWrites[count - 1];
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for pending write #${count}`);
}

function storageKey(agent, model) {
  return JSON.stringify([agent, model]);
}

test("does not apply a mismatched submission when options are reused while save is pending", async () => {
  const file = deferredMemoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };

  const stateForModelA = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 100_000 }),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "alpha",
          tokens: 2_000,
          loaded: true,
          resident: false,
        },
      ],
    },
  );
  const stateForModelB = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 64_000 }),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "beta",
          tokens: 4_000,
          loaded: true,
          resident: false,
        },
      ],
    },
  );

  await flow.open({
    key: { agent: "claude", model: "model-a" },
    report: unreported,
    personPresent: true,
  });

  const options = {
    flow,
    key: { agent: "claude", model: "model-b" },
    state: stateForModelB,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["model-a"],
      tokens: ["200000"],
    },
  };

  const pending = handleContextPromptEdit(options);
  const write = await waitForPendingWrite(file);

  // Caller reuses options while storage is pending so they now match model-a.
  options.key.model = "model-a";
  options.state = stateForModelA;

  write.resolve();
  const result = await pending;

  assert.equal(result.applied, false);
  assert.match(result.problem, /does not match/i);
  assert.equal(result.state, stateForModelB);
  assert.equal(result.state.contextBasis, "user-setting");
  assert.equal(result.state.context.available.tokens, 64_000);
  assert.deepEqual(result.state.items, stateForModelB.items);
  assert.equal(result.scoreInput.totalContext, 64_000);
  assert.equal(result.scoreInput.items.length, 1);
  assert.equal(result.scoreInput.items[0].tokens, 4_000);
  assert.equal(result.estimate, true);
  assert.equal(result.freeSpaceLabel, "Free space: 60000 tokens (estimate)");

  const stored = JSON.parse(file.content);
  assert.equal(stored[storageKey("claude", "model-a")], 200_000);
  assert.equal(storageKey("claude", "model-b") in stored, false);
});

test("still applies to the original matching pair when options change while save is pending", async () => {
  const file = deferredMemoryFile(
    JSON.stringify({ [storageKey("claude", "model-a")]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };

  const stateForModelA = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 100_000 }),
    {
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
    },
  );
  const stateForModelB = startUsageContext({
    report: unreported,
    userSetting: 64_000,
  });

  await flow.edit({
    key: { agent: "claude", model: "model-a" },
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: stateForModelA.context,
  });

  const options = {
    flow,
    key: { agent: "claude", model: "model-a" },
    state: stateForModelA,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["model-a"],
      tokens: ["200000"],
    },
  };

  const pending = handleContextPromptEdit(options);
  const write = await waitForPendingWrite(file);

  // Caller switches options in place to model-b while model-a's save is pending.
  options.key.model = "model-b";
  options.state = stateForModelB;

  write.resolve();
  const result = await pending;

  assert.equal(result.applied, true);
  assert.equal(result.problem, null);
  assert.notEqual(result.state, stateForModelB);
  assert.equal(result.state.contextBasis, "user-setting");
  assert.equal(result.state.context.available.tokens, 200_000);
  assert.deepEqual(result.state.items, stateForModelA.items);
  assert.equal(result.state.context.items.length, 1);
  assert.equal(result.state.context.items[0].tokens, 4_500);
  assert.equal(result.scoreInput.totalContext, 200_000);
  assert.equal(result.scoreInput.items.length, 1);
  assert.equal(result.scoreInput.items[0].tokens, 4_500);
  assert.equal(result.estimate, true);
  assert.equal(result.freeSpaceLabel, "Free space: 195500 tokens (estimate)");

  const stored = JSON.parse(file.content);
  assert.equal(stored[storageKey("claude", "model-a")], 200_000);
  assert.equal(storageKey("claude", "model-b") in stored, false);
});

test("isolates a second agent using the same model across a pending save", async () => {
  const file = deferredMemoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };

  const claudeState = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 80_000 }),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "docs",
          tokens: 3_000,
          loaded: true,
          resident: false,
        },
      ],
    },
  );
  const codexState = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 50_000 }),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "search",
          tokens: 5_000,
          loaded: true,
          resident: false,
        },
      ],
    },
  );

  // Direction 1: started for codex while prompt belongs to claude.
  await flow.open({
    key: { agent: "claude", model: "shared-model" },
    report: unreported,
    personPresent: true,
  });

  const mismatchOptions = {
    flow,
    key: { agent: "codex", model: "shared-model" },
    state: codexState,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["shared-model"],
      tokens: ["160000"],
    },
  };

  const pendingMismatch = handleContextPromptEdit(mismatchOptions);
  const write1 = await waitForPendingWrite(file, 1);

  mismatchOptions.key.agent = "claude";
  mismatchOptions.state = claudeState;

  write1.resolve();
  const mismatchResult = await pendingMismatch;

  assert.equal(mismatchResult.applied, false);
  assert.match(mismatchResult.problem, /does not match/i);
  assert.equal(mismatchResult.state, codexState);
  assert.equal(mismatchResult.scoreInput.totalContext, 50_000);
  assert.equal(mismatchResult.scoreInput.items[0].tokens, 5_000);
  assert.equal(mismatchResult.estimate, true);
  assert.equal(
    mismatchResult.freeSpaceLabel,
    "Free space: 45000 tokens (estimate)",
  );

  const storedAfter1 = JSON.parse(file.content);
  assert.equal(storedAfter1[storageKey("claude", "shared-model")], 160_000);
  assert.equal(storageKey("codex", "shared-model") in storedAfter1, false);

  // Direction 2: started matching claude, options mutated to codex while pending.
  await flow.edit({
    key: { agent: "claude", model: "shared-model" },
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: claudeState.context,
  });

  const matchOptions = {
    flow,
    key: { agent: "claude", model: "shared-model" },
    state: claudeState,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["shared-model"],
      tokens: ["180000"],
    },
  };

  const pendingMatch = handleContextPromptEdit(matchOptions);
  const write2 = await waitForPendingWrite(file, 2);

  matchOptions.key.agent = "codex";
  matchOptions.state = codexState;

  write2.resolve();
  const matchResult = await pendingMatch;

  assert.equal(matchResult.applied, true);
  assert.equal(matchResult.problem, null);
  assert.notEqual(matchResult.state, codexState);
  assert.equal(matchResult.state.context.available.tokens, 180_000);
  assert.equal(matchResult.scoreInput.totalContext, 180_000);
  assert.equal(matchResult.scoreInput.items[0].tokens, 3_000);
  assert.equal(matchResult.estimate, true);
  assert.equal(
    matchResult.freeSpaceLabel,
    "Free space: 177000 tokens (estimate)",
  );

  const storedAfter2 = JSON.parse(file.content);
  assert.equal(storedAfter2[storageKey("claude", "shared-model")], 180_000);
  assert.equal(storageKey("codex", "shared-model") in storedAfter2, false);
});

test("keeps original state for skipped answers when options change while save is pending", async () => {
  const file = deferredMemoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };

  const stateOther = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 90_000 }),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "lint",
          tokens: 1_500,
          loaded: true,
          resident: false,
        },
      ],
    },
  );
  const stateSkip = startUsageContext({
    report: unreported,
    userSetting: null,
  });

  // Case 1: mismatched skip must stay refused with original stateOther.
  await flow.open({
    key: { agent: "codex", model: "model-skip" },
    report: unreported,
    personPresent: true,
  });

  const mismatchOptions = {
    flow,
    key: { agent: "codex", model: "model-other" },
    state: stateOther,
    values: {
      action: ["skip-context-size"],
      agent: ["codex"],
      model: ["model-skip"],
    },
  };

  const pendingMismatch = handleContextPromptEdit(mismatchOptions);
  const write1 = await waitForPendingWrite(file, 1);

  mismatchOptions.key.model = "model-skip";
  mismatchOptions.state = stateSkip;

  write1.resolve();
  const mismatchResult = await pendingMismatch;

  assert.equal(mismatchResult.applied, false);
  assert.match(mismatchResult.problem, /does not match/i);
  assert.equal(mismatchResult.state, stateOther);
  assert.equal(mismatchResult.scoreInput.totalContext, 90_000);
  assert.equal(mismatchResult.scoreInput.items[0].tokens, 1_500);
  assert.equal(mismatchResult.estimate, true);
  assert.equal(
    mismatchResult.freeSpaceLabel,
    "Free space: 88500 tokens (estimate)",
  );

  // Case 2: matching skip stays quiet and keeps original stateSkip.
  await flow.open({
    key: { agent: "codex", model: "model-skip-match" },
    report: unreported,
    personPresent: true,
  });

  const matchOptions = {
    flow,
    key: { agent: "codex", model: "model-skip-match" },
    state: stateSkip,
    values: {
      action: ["skip-context-size"],
      agent: ["codex"],
      model: ["model-skip-match"],
    },
  };

  const pendingMatch = handleContextPromptEdit(matchOptions);
  const write2 = await waitForPendingWrite(file, 2);

  matchOptions.key.model = "model-other";
  matchOptions.state = stateOther;

  write2.resolve();
  const matchResult = await pendingMatch;

  assert.equal(matchResult.applied, false);
  assert.equal(matchResult.problem, null);
  assert.equal(matchResult.state, stateSkip);
  assert.equal(matchResult.state.contextBasis, "unknown");
  assert.equal(matchResult.scoreInput.totalContext, undefined);
  assert.equal(matchResult.scoreInput.freeContext, undefined);
  assert.equal(matchResult.estimate, true);
  assert.equal(matchResult.freeSpaceLabel, "Free space not known");
  assert.deepEqual(matchResult.prompt.saved, { state: "skipped" });

  const stored = JSON.parse(file.content);
  assert.equal(stored[storageKey("codex", "model-skip")], "skipped");
  assert.equal(stored[storageKey("codex", "model-skip-match")], "skipped");
  assert.equal(storageKey("codex", "model-other") in stored, false);
});

test("keeps original state on rejected save even when options change while pending", async () => {
  const file = deferredMemoryFile(
    JSON.stringify({ [storageKey("claude", "model-fail")]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };

  const stateFail = applyUsageContext(
    startUsageContext({ report: unreported, userSetting: 100_000 }),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "check",
          tokens: 2_500,
          loaded: true,
          resident: false,
        },
      ],
    },
  );
  const stateOther = startUsageContext({
    report: unreported,
    userSetting: 64_000,
  });

  await flow.edit({
    key: { agent: "claude", model: "model-fail" },
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: stateFail.context,
  });

  const options = {
    flow,
    key: { agent: "claude", model: "model-fail" },
    state: stateFail,
    values: {
      action: ["save-context-size"],
      agent: ["claude"],
      model: ["model-fail"],
      tokens: ["200000"],
    },
  };

  const pending = handleContextPromptEdit(options);
  const write = await waitForPendingWrite(file);

  options.key.model = "model-other";
  options.state = stateOther;

  write.reject(new Error("EIO: disk full"));
  const result = await pending;

  assert.equal(result.applied, false);
  assert.match(result.problem, /Could not save context size/i);
  assert.equal(result.state, stateFail);
  assert.equal(result.state.context.available.tokens, 100_000);
  assert.equal(result.scoreInput.totalContext, 100_000);
  assert.equal(result.scoreInput.items[0].tokens, 2_500);
  assert.equal(result.estimate, true);
  assert.equal(result.freeSpaceLabel, "Free space: 97500 tokens (estimate)");
  assert.equal(file.writes.length, 0);
  assert.equal(
    JSON.parse(file.content)[storageKey("claude", "model-fail")],
    100_000,
  );
});

test("preserves reported capacity precedence when options change while save is pending", async () => {
  const file = deferredMemoryFile(
    JSON.stringify({ [storageKey("codex", "model-reported")]: 100_000 }),
  );
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);

  const reportedState = applyUsageContext(
    startUsageContext({
      report: { totalWindow: null, freeSpace: null },
      userSetting: 100_000,
    }),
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
  const fallbackState = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 100_000,
  });

  await flow.edit({
    key: { agent: "codex", model: "model-reported" },
    report: { totalWindow: null, freeSpace: 140_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: reportedState.context,
  });

  const options = {
    flow,
    key: { agent: "codex", model: "model-reported" },
    state: reportedState,
    values: {
      action: ["save-context-size"],
      agent: ["codex"],
      model: ["model-reported"],
      tokens: ["250000"],
    },
  };

  const pending = handleContextPromptEdit(options);
  const write = await waitForPendingWrite(file);

  options.key.model = "model-other";
  options.state = fallbackState;

  write.resolve();
  const result = await pending;

  assert.equal(result.applied, false);
  assert.equal(result.problem, null);
  assert.equal(result.state, reportedState);
  assert.equal(result.state.contextBasis, "free-space");
  assert.equal(result.scoreInput.freeContext, 140_000);
  assert.equal(result.estimate, false);
  assert.equal(result.freeSpaceLabel, "Free space: 140000 tokens");
});
