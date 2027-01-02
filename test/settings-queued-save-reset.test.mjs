import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function controlledSettingsFile(initial) {
  let content = initial;
  let inFlight = 0;
  let maxInFlight = 0;
  const handlers = [];
  const persisted = [];

  return {
    get content() {
      return content;
    },
    get persisted() {
      return persisted;
    },
    get maxInFlight() {
      return maxInFlight;
    },
    queueReplace(handler) {
      handlers.push(handler);
    },
    async read() {
      return content;
    },
    async replace(text) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const handler = handlers.shift();
        if (handler) await handler(text);
        content = text;
        persisted.push(JSON.parse(text));
      } finally {
        inFlight -= 1;
      }
    },
  };
}

const edit = (warning, slowDown, strongWarning, multiplier) => ({
  action: ["save-levels"],
  warning: [String(warning)],
  slowDown: [String(slowDown)],
  strongWarning: [String(strongWarning)],
  multiplier: [String(multiplier)],
});

function makeFlow(file, loadInput, personPresent = false) {
  return createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent,
  });
}

function assertForm(state, settings) {
  const html = renderPage(state.view);
  for (const [key, value] of Object.entries(settings)) {
    assert.match(
      html,
      new RegExp(
        `<input id="score-setting-${key}" name="${key}" type="text" inputmode="decimal" value="${value}">`,
      ),
    );
  }
}

function assertState(state, settings, display, level, confirm = "none") {
  assert.deepEqual(state.settings, settings);
  assert.equal(state.score.display, display);
  assert.equal(state.warning.level, level);
  assert.equal(state.warning.confirm, confirm);
  assert.deepEqual(state.problems, []);
  assertForm(state, settings);
}

test("queued save, reset, and save return action snapshots and persist in order", async () => {
  const loadInput = {
    items: [{ kind: "tool", tokens: 9784, loaded: true }],
    totalContext: 100_000,
  };
  const file = controlledSettingsFile(undefined);
  const flow = makeFlow(file, loadInput, true);
  const initial = await flow.open();
  assertState(initial, DEFAULT_SCORE_SETTINGS, "25", "warning");

  const firstGate = deferred();
  const firstStarted = deferred();
  file.queueReplace(async () => {
    firstStarted.resolve();
    await firstGate.promise;
  });

  const firstSettings = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 10,
  };
  const finalSettings = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const firstPromise = flow.handle(edit(10, 20, 30, 10));
  await firstStarted.promise;
  const resetPromise = flow.handle({ action: ["reset-levels"] });
  const finalPromise = flow.handle(edit(25, 50, 75, 5));

  firstGate.resolve();
  const [first, reset, final] = await Promise.all([
    firstPromise,
    resetPromise,
    finalPromise,
  ]);

  assert.equal(file.maxInFlight, 1);
  assertState(first, firstSettings, "49.4", "strong-warning", "click");
  assertState(reset, DEFAULT_SCORE_SETTINGS, "25", "warning");
  assertState(final, finalSettings, "25", "warning");
  assert.deepEqual(file.persisted, [
    firstSettings,
    DEFAULT_SCORE_SETTINGS,
    finalSettings,
  ]);

  const reopened = await makeFlow(file, loadInput, true).open();
  assertState(reopened, finalSettings, "25", "warning");
});

test("invalid queued middle edit has no persisted snapshot and later valid edit works", async () => {
  const loadInput = {
    items: [{ kind: "tool", tokens: 9784, loaded: true }],
    totalContext: 100_000,
  };
  const file = controlledSettingsFile(undefined);
  const flow = makeFlow(file, loadInput);
  await flow.open();

  const gate = deferred();
  const started = deferred();
  file.queueReplace(async () => {
    started.resolve();
    await gate.promise;
  });
  const firstSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 5,
  };
  const finalSettings = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 5,
  };
  const firstPromise = flow.handle(edit(20, 40, 60, 5));
  await started.promise;
  const invalidPromise = flow.handle(edit(40, 40, 60, 9));
  const finalPromise = flow.handle(edit(15, 30, 45, 5));

  gate.resolve();
  const [first, invalid, final] = await Promise.all([
    firstPromise,
    invalidPromise,
    finalPromise,
  ]);

  assertState(first, firstSettings, "25", "warning");
  assert.deepEqual(invalid.settings, firstSettings);
  assert.equal(invalid.score.display, "25");
  assert.equal(invalid.warning.level, "warning");
  assert.ok(invalid.problems.length > 0);
  assert.match(invalid.view.announcement, /lower than slow down limit/i);
  assertForm(invalid, firstSettings);
  assertState(final, finalSettings, "25", "warning");
  assert.deepEqual(file.persisted, [firstSettings, finalSettings]);
  assert.equal(file.maxInFlight, 1);
  assert.equal(JSON.stringify(file.persisted).includes('"warning":40'), false);
});

test("later reset and valid edit remain usable after the first write rejects", async () => {
  const loadInput = {
    items: [{ kind: "tool", tokens: 9784, loaded: true }],
    totalContext: 100_000,
  };
  const file = controlledSettingsFile(undefined);
  const flow = makeFlow(file, loadInput);
  await flow.open();

  const gate = deferred();
  const started = deferred();
  file.queueReplace(async () => {
    started.resolve();
    await gate.promise;
    throw new Error("synthetic write failure");
  });
  const failedPromise = flow.handle(edit(10, 20, 30, 10));
  await started.promise;
  const resetPromise = flow.handle({ action: ["reset-levels"] });
  const finalSettings = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const finalPromise = flow.handle(edit(25, 50, 75, 5));

  gate.resolve();
  const [failed, reset, final] = await Promise.all([
    failedPromise,
    resetPromise,
    finalPromise,
  ]);

  assert.deepEqual(failed.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(failed.score.display, "25");
  assert.equal(failed.warning.level, "warning");
  assert.equal(failed.problems.length, 1);
  assert.match(failed.problems[0], /could not save/i);
  assertForm(failed, DEFAULT_SCORE_SETTINGS);
  assertState(reset, DEFAULT_SCORE_SETTINGS, "25", "warning");
  assertState(final, finalSettings, "25", "warning");
  assert.deepEqual(file.persisted, [DEFAULT_SCORE_SETTINGS, finalSettings]);
  assert.equal(file.maxInFlight, 1);

  const reopened = await makeFlow(file, loadInput).open();
  assertState(reopened, finalSettings, "25", "warning");
});
