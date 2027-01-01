import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function controlledFile(initial) {
  let content = initial;
  const writes = [];
  const readGates = [];
  const replaceGates = [];

  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    queueReadGate() {
      const gate = deferred();
      readGates.push(gate);
      return gate;
    },
    queueReplaceGate() {
      const gate = deferred();
      replaceGates.push(gate);
      return gate;
    },
    async read() {
      const gate = readGates.shift();
      if (gate) {
        await gate.promise;
      }
      return content;
    },
    async replace(text) {
      const gate = replaceGates.shift();
      if (gate) {
        await gate.promise;
      }
      writes.push(text);
      content = text;
    },
  };
}

function loadedTools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));
}

test("open and a queued edit snapshot a tool's loaded getter separately", async () => {
  let loaded = true;
  class Tool {
    kind = "tool";
    tokens = 40_000;
    get loaded() {
      return loaded;
    }
  }

  const flow = createScorePreferencesFlow({
    file: controlledFile(undefined),
    loadInput: { items: [new Tool()], totalContext: 100_000 },
    estimate: false,
    personPresent: false,
  });

  const opening = flow.open();
  loaded = false;
  const resetting = flow.handle({ action: ["reset-levels"] });
  loaded = true;

  const [opened, reset] = await Promise.all([opening, resetting]);
  assert.equal(opened.score.display, "100.5");
  assert.equal(opened.warning.level, "strong-warning");
  assert.equal(opened.warning.confirm, "waiting");
  assert.equal(reset.score.display, "0");
  assert.equal(reset.warning.level, "good");
  assert.equal(reset.warning.confirm, "none");
});

test("an edit counts resident and new items once with inherited and non-enumerable fields", async () => {
  const resident = Object.create({
    kind: "skill",
    tokens: 12_000,
    loaded: false,
    resident: true,
    residentTokens: 8_000,
  });
  const retained = Object.defineProperty(
    { kind: "skill", tokens: 1_000, loaded: false },
    "inContext",
    { value: true },
  );
  const deferredTool = Object.create({
    kind: "tool",
    definitionInContext: false,
  });
  deferredTool.loaded = true;
  deferredTool.tokens = 50_000;
  const flow = createScorePreferencesFlow({
    file: controlledFile(undefined),
    loadInput: {
      items: [
        resident,
        retained,
        deferredTool,
        { kind: "tool", tokens: 3_000, loaded: true },
      ],
      freeContext: 90_000,
      residentTokens: 2_000,
      residentCount: 1,
    },
    estimate: false,
    personPresent: true,
  });

  const resetting = flow.handle({ action: ["reset-levels"] });
  resident.tokens = 1;
  deferredTool.definitionInContext = true;

  const { score } = await resetting;
  assert.equal(score.itemCount, 4);
  assert.equal(score.tokensUsed, 18_000);
  assert.equal(score.contextCapacity, 100_000);
  assert.equal(score.display, "47");
});

test("open uses the first context reading from a getter", async () => {
  let capacity = 100_000;
  const flow = createScorePreferencesFlow({
    file: controlledFile(undefined),
    loadInput: {
      items: loadedTools(1, 40_000),
      get totalContext() {
        const reading = capacity;
        capacity += 100_000;
        return reading;
      },
    },
    estimate: false,
    personPresent: false,
  });

  const opened = await flow.open();
  assert.equal(opened.score.contextCapacity, 100_000);
  assert.equal((await flow.open()).score.contextCapacity, 200_000);
});

test("delayed open snapshots load input, estimate, and presence when open starts", async () => {
  const file = controlledFile(undefined);
  const readGate = file.queueReadGate();

  const loadInput = {
    items: loadedTools(20, 900),
    totalContext: 200_000,
  };
  const input = {
    file,
    loadInput,
    estimate: true,
    personPresent: false,
  };
  const flow = createScorePreferencesFlow(input);

  // Score with defaults: (20 + 5 * 9) / 2 = 32.5 -> warning.
  const opening = flow.open();

  // Mutate item sizes, membership, context, estimate, and presence while read is pending.
  loadInput.items[0].tokens = 50_000;
  loadInput.items.push({ kind: "skill", tokens: 30_000, loaded: true });
  loadInput.totalContext = 100_000;
  input.estimate = false;
  input.personPresent = true;

  readGate.resolve();
  const opened = await opening;

  assert.deepEqual(opened.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(opened.score.itemCount, 20);
  assert.equal(opened.score.tokensUsed, 18_000);
  assert.equal(opened.score.contextCapacity, 200_000);
  assert.equal(opened.score.display, "32.5");
  assert.equal(opened.warning.level, "warning");
  assert.equal(opened.warning.confirm, "none");
  assert.equal(
    opened.warning.note,
    "Estimate: the agent did not report its context size.",
  );

  // A later open observes the newer inputs.
  const reopened = await flow.open();
  assert.equal(reopened.score.itemCount, 21);
  assert.equal(reopened.score.tokensUsed, 97_100);
  assert.equal(reopened.score.contextCapacity, 100_000);
  assert.equal(reopened.warning.level, "strong-warning");
  assert.equal(reopened.warning.confirm, "click");
  assert.equal(reopened.warning.note, null);
});

test("queued open, save, and reset each preview against their own observation snapshot", async () => {
  const initialSettings = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 5,
  };
  const file = controlledFile(JSON.stringify(initialSettings, null, 2) + "\n");
  const readGate = file.queueReadGate();
  const saveGate = file.queueReplaceGate();
  const resetGate = file.queueReplaceGate();

  const loadInput = {
    items: loadedTools(20, 900),
    totalContext: 200_000,
  };
  const input = {
    file,
    loadInput,
    estimate: true,
    personPresent: false,
  };
  const flow = createScorePreferencesFlow(input);

  // Action 1 (open): 20 * 900 / 200_000 = 9%, score = 32.5 -> strong-warning, waiting.
  const openPromise = flow.open();

  // Mutate for Action 2 (save): 10 * 2_000 / 100_000 = 20%, score = (10 + 5 * 20) / 2 = 55 -> strong-warning, click.
  loadInput.items.splice(0, loadInput.items.length, ...loadedTools(10, 2_000));
  loadInput.totalContext = 100_000;
  input.estimate = false;
  input.personPresent = true;

  const savePromise = flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["55"],
    multiplier: ["5"],
  });

  // Mutate for Action 3 (reset): freeContext + resident item.
  // capacity = 60_000 + 40_000 = 100_000, tokens = 40_000 (40%), score = (1 + 5 * 40) / 2 = 100.5.
  delete loadInput.totalContext;
  loadInput.freeContext = 60_000;
  loadInput.items = [
    { kind: "tool", tokens: 40_000, loaded: true, resident: true },
  ];
  input.estimate = true;
  input.usageBasis = "estimated";
  input.contextBasis = "free-space";
  input.personPresent = false;

  const resetPromise = flow.handle({ action: ["reset-levels"] });

  // Mutate again while all queued actions are still pending.
  loadInput.freeContext = 10_000;
  loadInput.residentTokens = 5_000;
  loadInput.residentCount = 1;
  loadInput.items = [];
  input.estimate = false;
  input.usageBasis = "measured";
  input.contextBasis = "total-window";
  input.personPresent = true;

  // Release actions in order.
  readGate.resolve();
  saveGate.resolve();
  resetGate.resolve();

  const [opened, saved, restored] = await Promise.all([
    openPromise,
    savePromise,
    resetPromise,
  ]);

  assert.deepEqual(opened.settings, initialSettings);
  assert.equal(opened.score.itemCount, 20);
  assert.equal(opened.score.tokensUsed, 18_000);
  assert.equal(opened.score.display, "32.5");
  assert.equal(opened.warning.level, "strong-warning");
  assert.equal(opened.warning.confirm, "waiting");
  assert.equal(
    opened.warning.note,
    "Estimate: the agent did not report its context size.",
  );

  assert.deepEqual(saved.settings, {
    warning: 20,
    slowDown: 40,
    strongWarning: 55,
    multiplier: 5,
  });
  assert.equal(saved.score.itemCount, 10);
  assert.equal(saved.score.tokensUsed, 20_000);
  assert.equal(saved.score.contextCapacity, 100_000);
  assert.equal(saved.score.display, "55");
  assert.equal(saved.warning.level, "strong-warning");
  assert.equal(saved.warning.confirm, "click");
  assert.equal(saved.warning.note, null);

  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.itemCount, 1);
  assert.equal(restored.score.tokensUsed, 40_000);
  assert.equal(restored.score.contextCapacity, 100_000);
  assert.equal(restored.score.display, "100.5");
  assert.equal(restored.warning.level, "strong-warning");
  assert.equal(restored.warning.confirm, "waiting");
  assert.equal(restored.warning.note, "Estimate: item sizes are estimated.");

  // File only contains settings JSON with defaults after reset (no session data).
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  assert.equal(file.writes.length, 2);

  // Follow-up action uses the newest observation (freeContext 10_000 + residentTokens 5_000).
  const latest = await flow.handle({ action: ["reset-levels"] });
  assert.equal(latest.score.itemCount, 1);
  assert.equal(latest.score.tokensUsed, 5_000);
  assert.equal(latest.score.contextCapacity, 15_000);
  assert.equal(latest.warning.level, "strong-warning");
  assert.equal(latest.warning.confirm, "click");
  assert.equal(latest.warning.note, null);
});

test("validation and write failure paths use each action's own snapshot", async () => {
  const file = controlledFile(undefined);
  const flowInput = {
    file,
    loadInput: {
      items: loadedTools(20, 900),
      totalContext: 200_000,
    },
    estimate: true,
    personPresent: false,
  };
  const flow = createScorePreferencesFlow(flowInput);

  await flow.open();
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["5"],
  });
  const savedContent = file.content;
  const writesBefore = file.writes.length;

  // Delay a failing save while mutating the live input right after queuing.
  const saveFailGate = file.queueReplaceGate();
  const failedSavePromise = flow.handle({
    action: ["save-levels"],
    warning: ["40"],
    slowDown: ["60"],
    strongWarning: ["80"],
    multiplier: ["2"],
  });

  // Queue an invalid save (warning >= slowDown) under a new observation.
  // 10 * 2_000 / 100_000 = 20%, score = 55 -> strong-warning, click.
  flowInput.loadInput.items = loadedTools(10, 2_000);
  flowInput.loadInput.totalContext = 100_000;
  flowInput.estimate = false;
  flowInput.personPresent = true;

  const invalidPromise = flow.handle({
    action: ["save-levels"],
    warning: ["50"],
    slowDown: ["40"],
    strongWarning: ["80"],
    multiplier: ["5"],
  });

  // Queue a failing reset under a third observation.
  // 2 * 5_000 / 200_000 = 5%, score = (2 + 5 * 5) / 2 = 13.5 -> warning (since warning=10).
  flowInput.loadInput.items = loadedTools(2, 5_000);
  flowInput.loadInput.totalContext = 200_000;
  flowInput.estimate = true;
  flowInput.personPresent = false;

  const resetFailGate = file.queueReplaceGate();
  const failedResetPromise = flow.handle({ action: ["reset-levels"] });

  // Mutate live input again before resolving any queued failure.
  flowInput.loadInput.items = [];
  flowInput.loadInput.totalContext = 50_000;
  flowInput.estimate = false;
  flowInput.personPresent = true;

  saveFailGate.reject(new Error("EIO: save failed"));
  resetFailGate.reject(new Error("EIO: reset failed"));

  const [failedSave, invalidSave, failedReset] = await Promise.all([
    failedSavePromise,
    invalidPromise,
    failedResetPromise,
  ]);

  // Previous settings and file content remain untouched across all three failures.
  assert.equal(file.content, savedContent);
  assert.equal(file.writes.length, writesBefore);

  assert.deepEqual(failedSave.settings, saved.settings);
  assert.equal(failedSave.score.display, "32.5");
  assert.equal(failedSave.warning.level, "strong-warning");
  assert.equal(failedSave.warning.confirm, "waiting");
  assert.equal(
    failedSave.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.match(failedSave.problems[0], /could not save/i);

  assert.deepEqual(invalidSave.settings, saved.settings);
  assert.equal(invalidSave.score.display, "55");
  assert.equal(invalidSave.warning.level, "strong-warning");
  assert.equal(invalidSave.warning.confirm, "click");
  assert.equal(invalidSave.warning.note, null);
  assert.match(invalidSave.problems[0], /lower than slow down limit/i);

  assert.deepEqual(failedReset.settings, saved.settings);
  assert.equal(failedReset.score.display, "13.5");
  assert.equal(failedReset.warning.level, "warning");
  assert.equal(failedReset.warning.confirm, "none");
  assert.equal(
    failedReset.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.match(failedReset.problems[0], /could not restore/i);
});

test("handle before open snapshots observation before its implicit delayed read", async () => {
  const file = controlledFile(undefined);
  const readGate = file.queueReadGate();

  const loadInput = {
    items: loadedTools(20, 900),
    totalContext: 200_000,
  };
  const input = {
    file,
    loadInput,
    estimate: true,
    personPresent: false,
  };
  const flow = createScorePreferencesFlow(input);

  const firstHandle = flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["5"],
  });

  // Mutate while implicit read is still pending.
  loadInput.items[0].tokens = 40_000;
  loadInput.totalContext = 100_000;
  input.estimate = false;
  input.personPresent = true;

  readGate.resolve();
  const saved = await firstHandle;

  assert.equal(saved.score.tokensUsed, 18_000);
  assert.equal(saved.score.contextCapacity, 200_000);
  assert.equal(saved.score.display, "32.5");
  assert.equal(saved.warning.level, "strong-warning");
  assert.equal(saved.warning.confirm, "waiting");
  assert.equal(
    saved.warning.note,
    "Estimate: the agent did not report its context size.",
  );
});
