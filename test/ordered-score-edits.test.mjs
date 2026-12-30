import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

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
  const events = [];
  const writes = [];
  const handlers = [];
  let inFlight = 0;
  let maxInFlight = 0;

  return {
    get content() {
      return content;
    },
    get events() {
      return events;
    },
    get writes() {
      return writes;
    },
    get maxInFlight() {
      return maxInFlight;
    },
    queueReplace(handler) {
      handlers.push(handler);
    },
    async read() {
      events.push("read");
      return content;
    },
    async replace(text) {
      inFlight += 1;
      if (inFlight > maxInFlight) {
        maxInFlight = inFlight;
      }
      events.push(`replace-start:${writes.length + 1}`);
      const next = handlers.shift();
      try {
        if (next) {
          await next(text);
        }
        writes.push(text);
        content = text;
        events.push(`replace-end:${writes.length}`);
      } catch (error) {
        events.push("replace-fail");
        throw error;
      } finally {
        inFlight -= 1;
      }
    },
  };
}

const loadInput = { items: loadedTools(20, 900), totalContext: 200_000 };

function makeFlow(file, personPresent = false) {
  return createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent,
  });
}

test("delayed save followed by reset keeps defaults as final state", async () => {
  const file = controlledFile(undefined);
  const flow = makeFlow(file);
  await flow.open();

  const saveGate = deferred();
  const saveStarted = deferred();
  file.queueReplace(async () => {
    saveStarted.resolve();
    await saveGate.promise;
  });

  const savePromise = flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["10"],
  });
  await saveStarted.promise;

  // Submit reset while the earlier save write is still pending.
  const resetPromise = flow.handle({ action: ["reset-levels"] });

  // Finish the earlier save write after reset has already been submitted.
  saveGate.resolve();
  const [saved, reset] = await Promise.all([savePromise, resetPromise]);

  assert.equal(file.maxInFlight, 1);
  assert.deepEqual(saved.settings, {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 10,
  });
  // (20 + 10 * 9) / 2 = 55 -> >= 30 -> strong-warning
  assert.equal(saved.score.display, "55");
  assert.equal(saved.warning.level, "strong-warning");

  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);
  // (20 + 5 * 9) / 2 = 32.5 -> >= 25 -> warning
  assert.equal(reset.score.display, "32.5");
  assert.equal(reset.warning.level, "warning");
  assert.deepEqual(reset.problems, []);
  assert.equal(file.writes.length, 2);

  // Reopen the fixture store and verify multiplier, thresholds, and displayed level agree.
  const reopened = await makeFlow(file).open();
  assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(reopened.settings.multiplier, 5);
  assert.equal(reopened.score.display, "32.5");
  assert.equal(reopened.warning.level, "warning");
  assert.deepEqual(reopened.problems, []);
});

test("delayed reset followed by save keeps saved values as final state", async () => {
  const initialSettings = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 4,
  };
  const file = controlledFile(JSON.stringify(initialSettings, null, 2) + "\n");
  const flow = makeFlow(file, true);
  await flow.open();

  const resetGate = deferred();
  const resetStarted = deferred();
  file.queueReplace(async () => {
    resetStarted.resolve();
    await resetGate.promise;
  });

  const resetPromise = flow.handle({ action: ["reset-levels"] });
  await resetStarted.promise;

  // Submit save while reset is still pending.
  const savePromise = flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["55"],
    multiplier: ["10"],
  });

  resetGate.resolve();
  const [reset, saved] = await Promise.all([resetPromise, savePromise]);

  assert.equal(file.maxInFlight, 1);
  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(reset.score.display, "32.5");
  assert.equal(reset.warning.level, "warning");

  assert.deepEqual(saved.settings, {
    warning: 20,
    slowDown: 40,
    strongWarning: 55,
    multiplier: 10,
  });
  // (20 + 10 * 9) / 2 = 55 -> >= 55 -> strong-warning
  assert.equal(saved.score.display, "55");
  assert.equal(saved.warning.level, "strong-warning");
  assert.equal(saved.warning.confirm, "click");
  assert.deepEqual(saved.problems, []);
  assert.equal(file.writes.length, 2);

  // Reopen the fixture store and verify agreement.
  const reopened = await makeFlow(file, true).open();
  assert.deepEqual(reopened.settings, saved.settings);
  assert.equal(reopened.score.display, "55");
  assert.equal(reopened.warning.level, "strong-warning");
  assert.equal(reopened.warning.confirm, "click");
  assert.deepEqual(reopened.problems, []);
});

test("failed first write followed by a valid edit persists the valid edit", async () => {
  const file = controlledFile(undefined);
  const flow = makeFlow(file);
  await flow.open();

  const failGate = deferred();
  const failStarted = deferred();
  file.queueReplace(async () => {
    failStarted.resolve();
    await failGate.promise;
    throw new Error("EIO: write failed");
  });

  const failedPromise = flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["12"],
  });
  await failStarted.promise;

  // Queue a valid edit while the first write is still in flight.
  const validPromise = flow.handle({
    action: ["save-levels"],
    warning: ["35"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });

  failGate.reject(new Error("EIO: write failed"));
  const [failed, valid] = await Promise.all([failedPromise, validPromise]);

  assert.equal(file.maxInFlight, 1);
  assert.deepEqual(failed.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(failed.score.display, "32.5");
  assert.equal(failed.warning.level, "warning");
  assert.equal(failed.problems.length, 1);
  assert.match(failed.problems[0], /could not save/i);

  assert.deepEqual(valid.settings, {
    warning: 35,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  });
  // (20 + 5 * 9) / 2 = 32.5 -> < 35 -> good
  assert.equal(valid.score.display, "32.5");
  assert.equal(valid.warning.level, "good");
  assert.deepEqual(valid.problems, []);
  assert.equal(file.writes.length, 1);

  // Reopen the fixture store and verify agreement.
  const reopened = await makeFlow(file).open();
  assert.deepEqual(reopened.settings, valid.settings);
  assert.equal(reopened.score.display, "32.5");
  assert.equal(reopened.warning.level, "good");
  assert.deepEqual(reopened.problems, []);
});

test("invalid limits submitted while a save is pending wait and keep the saved state", async () => {
  const file = controlledFile(undefined);
  const flow = makeFlow(file);
  await flow.open();

  const saveGate = deferred();
  const saveStarted = deferred();
  file.queueReplace(async () => {
    saveStarted.resolve();
    await saveGate.promise;
  });

  const savePromise = flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["8"],
  });
  await saveStarted.promise;

  // Submit invalid (non-ascending) limits while the valid save is still pending.
  const invalidPromise = flow.handle({
    action: ["save-levels"],
    warning: ["50"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["2"],
  });

  saveGate.resolve();
  const [saved, invalid] = await Promise.all([savePromise, invalidPromise]);

  assert.equal(file.maxInFlight, 1);
  assert.deepEqual(saved.settings, {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 8,
  });
  // (20 + 8 * 9) / 2 = 46 -> >= 40 -> slow-down
  assert.equal(saved.score.display, "46");
  assert.equal(saved.warning.level, "slow-down");
  assert.deepEqual(saved.problems, []);

  // The invalid edit sees the last successful state (the save that just completed).
  assert.deepEqual(invalid.settings, saved.settings);
  assert.equal(invalid.score.display, "46");
  assert.equal(invalid.warning.level, "slow-down");
  assert.ok(invalid.problems.length > 0);
  assert.match(invalid.problems[0], /lower than slow down limit/i);
  assert.equal(file.writes.length, 1);

  // Reopen the fixture store and verify multiplier, thresholds, and level agree.
  const reopened = await makeFlow(file).open();
  assert.deepEqual(reopened.settings, saved.settings);
  assert.equal(reopened.score.display, "46");
  assert.equal(reopened.warning.level, "slow-down");
  assert.deepEqual(reopened.problems, []);
});

test("captures submitted values when received even if caller mutates input while pending", async () => {
  const file = controlledFile(undefined);
  const flow = makeFlow(file);
  await flow.open();

  const saveGate = deferred();
  const saveStarted = deferred();
  file.queueReplace(async () => {
    saveStarted.resolve();
    await saveGate.promise;
  });

  const firstPromise = flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["5"],
  });
  await saveStarted.promise;

  const secondValues = {
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["10"],
  };
  const secondPromise = flow.handle(secondValues);

  // Mutate the caller-owned object and arrays immediately after submission.
  secondValues.action[0] = "reset-levels";
  secondValues.warning[0] = "1";
  secondValues.multiplier[0] = "1";

  saveGate.resolve();
  const [, second] = await Promise.all([firstPromise, secondPromise]);

  assert.deepEqual(second.settings, {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 10,
  });
  // (20 + 10 * 9) / 2 = 55 -> >= 50 -> slow-down
  assert.equal(second.score.display, "55");
  assert.equal(second.warning.level, "slow-down");

  const reopened = await makeFlow(file).open();
  assert.deepEqual(reopened.settings, second.settings);
  assert.equal(reopened.score.display, "55");
  assert.equal(reopened.warning.level, "slow-down");
});
