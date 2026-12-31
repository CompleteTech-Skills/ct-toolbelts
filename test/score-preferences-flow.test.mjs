import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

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

test("changes thresholds across the displayed score, changes multiplier, reopens the file, and restores defaults", async () => {
  const file = memoryFile(undefined);
  const loadInput = { items: loadedTools(20, 900), totalContext: 200_000 };

  const flow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: true,
    personPresent: false,
  });

  // Defaults: score is (20 + 5 * 9) / 2 = 32.5 -> warning.
  const initial = await flow.open();
  assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(initial.score.display, "32.5");
  assert.equal(initial.warning.level, "warning");
  assert.equal(initial.warning.confirm, "none");
  assert.equal(
    initial.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.deepEqual(initial.problems, []);
  assert.equal(initial.view.announcement, null);

  // Move warning above displayed score 32.5 -> good.
  const loweredToGood = await flow.handle({
    action: ["save-levels"],
    warning: ["35"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(loweredToGood.score.display, "32.5");
  assert.equal(loweredToGood.warning.level, "good");
  assert.equal(loweredToGood.warning.confirm, "none");
  assert.equal(
    loweredToGood.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.deepEqual(loweredToGood.problems, []);

  // Move slowDown to 32.5 -> slow-down.
  const raisedToSlow = await flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["32.5"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(raisedToSlow.score.display, "32.5");
  assert.equal(raisedToSlow.warning.level, "slow-down");
  assert.equal(raisedToSlow.warning.confirm, "none");

  // Move strongWarning to 32.5 with personPresent: false -> waiting.
  const raisedToStrong = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["32.5"],
    multiplier: ["5"],
  });
  assert.equal(raisedToStrong.score.display, "32.5");
  assert.equal(raisedToStrong.warning.level, "strong-warning");
  assert.equal(raisedToStrong.warning.confirm, "waiting");
  assert.equal(
    raisedToStrong.warning.note,
    "Estimate: the agent did not report its context size.",
  );

  // Change multiplier to 10 -> (20 + 10 * 9) / 2 = 55.
  const changedMultiplier = await flow.handle({
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["10"],
  });
  assert.equal(changedMultiplier.score.display, "55");
  assert.equal(changedMultiplier.warning.level, "slow-down");
  assert.equal(changedMultiplier.warning.confirm, "none");
  assert.equal(changedMultiplier.settings.multiplier, 10);

  // Reopen the in-memory file with a new flow instance and personPresent: true.
  const reopenedFlow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: true,
  });
  const reopened = await reopenedFlow.open();
  assert.deepEqual(reopened.settings, {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 10,
  });
  assert.equal(reopened.score.display, "55");
  assert.equal(reopened.warning.level, "slow-down");
  assert.equal(reopened.warning.note, null);

  // Lower strongWarning to 55 with personPresent: true -> click.
  const strongWithPerson = await reopenedFlow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["55"],
    multiplier: ["10"],
  });
  assert.equal(strongWithPerson.warning.level, "strong-warning");
  assert.equal(strongWithPerson.warning.confirm, "click");
  assert.equal(strongWithPerson.warning.note, null);

  // Restore defaults.
  const restored = await reopenedFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.display, "32.5");
  assert.equal(restored.warning.level, "warning");
  assert.equal(restored.warning.confirm, "none");
  assert.equal(restored.warning.note, null);
  assert.deepEqual(restored.problems, []);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
});

test("refuses equal limits and malformed input without writing and keeps last effective values", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: true,
    personPresent: true,
  });

  await flow.open();
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["5"],
  });
  const writesBefore = file.writes.length;
  const contentBefore = file.content;

  const equalWarningAndSlow = await flow.handle({
    action: ["save-levels"],
    warning: ["40"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["5"],
  });
  assert.deepEqual(equalWarningAndSlow.settings, saved.settings);
  assert.deepEqual(equalWarningAndSlow.score, saved.score);
  assert.deepEqual(equalWarningAndSlow.warning, saved.warning);
  assert.ok(equalWarningAndSlow.problems.length > 0);
  assert.match(equalWarningAndSlow.problems[0], /lower than slow down limit/i);
  assert.equal(
    equalWarningAndSlow.view.announcement,
    equalWarningAndSlow.problems.join(" "),
  );
  assert.equal(file.writes.length, writesBefore);
  assert.equal(file.content, contentBefore);
  const equalWarningMarkup = renderPage(equalWarningAndSlow.view);
  assert.match(
    equalWarningMarkup,
    /<input id="score-setting-warning" aria-invalid="true" aria-describedby="score-setting-warning-error" name="warning" type="text" inputmode="decimal" value="40">/,
  );
  assert.match(equalWarningMarkup, /id="score-setting-warning-error"/);

  const equalSlowAndStrong = await flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["60"],
    strongWarning: ["60"],
    multiplier: ["5"],
  });
  assert.deepEqual(equalSlowAndStrong.settings, saved.settings);
  assert.ok(equalSlowAndStrong.problems.length > 0);
  assert.match(
    equalSlowAndStrong.problems[0],
    /lower than strong warning limit/i,
  );
  assert.equal(file.writes.length, writesBefore);

  const badText = await flow.handle({
    action: ["save-levels"],
    warning: ["1e1"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["5"],
  });
  assert.deepEqual(badText.settings, saved.settings);
  assert.ok(badText.problems.length > 0);
  assert.equal(file.writes.length, writesBefore);

  const unknownAction = await flow.handle({ action: ["something-else"] });
  assert.deepEqual(unknownAction.settings, saved.settings);
  assert.ok(unknownAction.problems.length > 0);
  assert.equal(file.writes.length, writesBefore);
});

test("keeps last effective values and reports a useful error when replace fails", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: true,
    personPresent: false,
  });

  await flow.open();
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["15"],
    slowDown: ["30"],
    strongWarning: ["50"],
    multiplier: ["5"],
  });
  assert.equal(saved.warning.level, "slow-down");
  const contentBefore = file.content;

  file.failReplace = true;

  const failedSave = await flow.handle({
    action: ["save-levels"],
    warning: ["40"],
    slowDown: ["60"],
    strongWarning: ["80"],
    multiplier: ["2"],
  });
  assert.deepEqual(failedSave.settings, saved.settings);
  assert.deepEqual(failedSave.score, saved.score);
  assert.deepEqual(failedSave.warning, saved.warning);
  assert.equal(file.content, contentBefore);
  assert.equal(failedSave.problems.length, 1);
  assert.match(failedSave.problems[0], /could not save/i);
  assert.equal(failedSave.view.announcement, failedSave.problems[0]);

  const failedReset = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(failedReset.settings, saved.settings);
  assert.deepEqual(failedReset.score, saved.score);
  assert.deepEqual(failedReset.warning, saved.warning);
  assert.equal(file.content, contentBefore);
  assert.equal(failedReset.problems.length, 1);
  assert.match(failedReset.problems[0], /could not restore/i);
  assert.equal(failedReset.view.announcement, failedReset.problems[0]);
});

test("uses the displayed score at a rounding boundary", async () => {
  // rawScore is ~24.96 (< 25), displayed score is "25".
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput: { items: loadedTools(1, 9_784), totalContext: 100_000 },
    estimate: false,
    personPresent: true,
  });

  const initial = await flow.open();
  assert.ok(initial.score.rawScore < 25);
  assert.equal(initial.score.display, "25");
  assert.equal(initial.warning.level, "warning");

  const justAbove = await flow.handle({
    action: ["save-levels"],
    warning: ["25.1"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(justAbove.score.display, "25");
  assert.equal(justAbove.warning.level, "good");

  const atSlowDown = await flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["25"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(atSlowDown.score.display, "25");
  assert.equal(atSlowDown.warning.level, "slow-down");
});
