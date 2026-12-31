import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { mayLoad } from "../packages/picker/src/score-warning.ts";

const PREFERENCE_KEYS = ["multiplier", "slowDown", "strongWarning", "warning"];

const FORBIDDEN_SAVED_TERMS = [
  "freeContext",
  "totalContext",
  "residentTokens",
  "residentCount",
  "tokensUsed",
  "contextCapacity",
  "itemCount",
  "percentUsed",
  "rawScore",
  "display",
  "estimate",
  "personPresent",
  "confirm",
  "strong-warning",
  "slow-down",
  "items",
  "session",
  "model",
  "usage",
  "score",
];

const ESTIMATE_NOTE = "Estimate: the agent did not report its context size.";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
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

function assertOnlyPreferenceData(text) {
  assert.equal(typeof text, "string");
  const parsed = JSON.parse(text);
  assert.equal(typeof parsed, "object");
  assert.notEqual(parsed, null);
  assert.equal(Array.isArray(parsed), false);
  assert.deepEqual(Object.keys(parsed).sort(), PREFERENCE_KEYS);
  for (const key of PREFERENCE_KEYS) {
    assert.equal(typeof parsed[key], "number");
    assert.ok(Number.isFinite(parsed[key]) && parsed[key] > 0);
  }
  assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`);
  for (const term of FORBIDDEN_SAVED_TERMS) {
    assert.equal(
      text.includes(term),
      false,
      `Saved settings must not contain ${term}`,
    );
  }
}

test("shares only score preferences across two sequential model contexts with retained resident tokens", async () => {
  const file = memoryFile(undefined);

  // Model A: freeContext 180_000 + listed resident 10_000 + unlisted resident 10_000 = 200_000.
  // Loaded skill 6_000 + retained resident tool 10_000 + unlisted resident 10_000 = 26_000 (13%), 3 items.
  const modelAInput = {
    freeContext: 180_000,
    residentTokens: 10_000,
    residentCount: 1,
    items: [
      { kind: "skill", tokens: 6_000, loaded: true },
      {
        kind: "tool",
        tokens: 10_000,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 10_000,
      },
    ],
  };

  // Model B: freeContext 90_000 + listed resident 6_000 + unlisted resident 4_000 = 100_000.
  // Two loaded tools (4_000 each) + retained resident skill 6_000 + unlisted resident 4_000 = 18_000 (18%), 4 items.
  const modelBInput = {
    freeContext: 90_000,
    residentTokens: 4_000,
    residentCount: 1,
    items: [
      { kind: "tool", tokens: 4_000, loaded: true },
      { kind: "tool", tokens: 4_000, loaded: true },
      {
        kind: "skill",
        tokens: 6_000,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 6_000,
      },
    ],
  };

  const flowA = createScorePreferencesFlow({
    file,
    loadInput: modelAInput,
    estimate: true,
    personPresent: false,
  });

  // Defaults on Model A: (3 + 5 * 13) / 2 = 34 -> warning.
  const initialA = await flowA.open();
  assert.deepEqual(initialA.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(initialA.score.contextCapacity, 200_000);
  assert.equal(initialA.score.tokensUsed, 26_000);
  assert.equal(initialA.score.itemCount, 3);
  assert.equal(initialA.score.display, "34");
  assert.equal(initialA.warning.level, "warning");
  assert.equal(initialA.warning.confirm, "none");
  assert.equal(initialA.warning.note, ESTIMATE_NOTE);
  assert.equal(mayLoad(initialA.warning, false), true);
  assert.equal(file.writes.length, 0);

  // Save custom multiplier and thresholds in Model A: (3 + 8 * 13) / 2 = 53.5 -> slow-down.
  const customSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 8,
  };
  const savedA = await flowA.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["8"],
  });
  assert.deepEqual(savedA.settings, customSettings);
  assert.equal(savedA.score.display, "53.5");
  assert.equal(savedA.warning.level, "slow-down");
  assert.equal(savedA.warning.confirm, "none");
  assert.equal(savedA.warning.note, ESTIMATE_NOTE);
  assert.deepEqual(savedA.problems, []);
  assert.equal(file.writes.length, 1);
  assertOnlyPreferenceData(file.content);

  // Invalid intermediate edit in Model A must fail with no write and preserve prior settings.
  const contentAfterSaveA = file.content;
  const invalidA = await flowA.handle({
    action: ["save-levels"],
    warning: ["60"],
    slowDown: ["40"],
    strongWarning: ["60"],
    multiplier: ["10"],
  });
  assert.ok(invalidA.problems.length > 0);
  assert.equal(invalidA.view.announcement, invalidA.problems.join(" "));
  assert.deepEqual(invalidA.settings, customSettings);
  assert.deepEqual(invalidA.score, savedA.score);
  assert.deepEqual(invalidA.warning, savedA.warning);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterSaveA);

  // Open Model B over the same file with different capacity, estimate: false, personPresent: true.
  // Recomputed score: (4 + 8 * 18) / 2 = 74 -> strong-warning with confirm: "click".
  const flowB = createScorePreferencesFlow({
    file,
    loadInput: modelBInput,
    estimate: false,
    personPresent: true,
  });
  const openedB = await flowB.open();
  assert.deepEqual(openedB.settings, customSettings);
  assert.equal(openedB.score.contextCapacity, 100_000);
  assert.equal(openedB.score.tokensUsed, 18_000);
  assert.equal(openedB.score.itemCount, 4);
  assert.equal(openedB.score.display, "74");
  assert.equal(openedB.warning.score, "74");
  assert.equal(openedB.warning.level, "strong-warning");
  assert.equal(openedB.warning.confirm, "click");
  assert.equal(openedB.warning.note, null);
  assert.equal(mayLoad(openedB.warning, false), false);
  assert.equal(mayLoad(openedB.warning, true), true);
  assert.deepEqual(openedB.problems, []);
  assert.equal(file.writes.length, 1);

  // Invalid intermediate edit in Model B also leaves stored preferences and computed state intact.
  const invalidB = await flowB.handle({
    action: ["save-levels"],
    warning: ["50"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["0"],
  });
  assert.ok(invalidB.problems.length > 0);
  assert.deepEqual(invalidB.settings, customSettings);
  assert.deepEqual(invalidB.score, openedB.score);
  assert.deepEqual(invalidB.warning, openedB.warning);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterSaveA);

  // Reset from Model B: (4 + 5 * 18) / 2 = 47 -> warning, confirm: "none".
  const resetB = await flowB.handle({ action: ["reset-levels"] });
  assert.deepEqual(resetB.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(resetB.score.display, "47");
  assert.equal(resetB.warning.level, "warning");
  assert.equal(resetB.warning.confirm, "none");
  assert.equal(resetB.warning.note, null);
  assert.equal(mayLoad(resetB.warning, false), true);
  assert.deepEqual(resetB.problems, []);
  assert.equal(file.writes.length, 2);
  assertOnlyPreferenceData(file.content);

  // Reopen Model A in a fresh flow over the same file: defaults apply, Model A inputs recomputed.
  const reopenedFlowA = createScorePreferencesFlow({
    file,
    loadInput: modelAInput,
    estimate: true,
    personPresent: false,
  });
  const reopenedA = await reopenedFlowA.open();
  assert.deepEqual(reopenedA.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(reopenedA.score.contextCapacity, 200_000);
  assert.equal(reopenedA.score.tokensUsed, 26_000);
  assert.equal(reopenedA.score.itemCount, 3);
  assert.equal(reopenedA.score.display, "34");
  assert.equal(reopenedA.warning.level, "warning");
  assert.equal(reopenedA.warning.confirm, "none");
  assert.equal(reopenedA.warning.note, ESTIMATE_NOTE);
  assert.deepEqual(reopenedA.problems, []);
  assert.equal(file.writes.length, 2);

  // Every saved payload contains only the four preference keys.
  for (const written of file.writes) {
    assertOnlyPreferenceData(written);
  }
});

test("recomputes confirmation wait state and estimate note independently when transferring preferences", async () => {
  const file = memoryFile(undefined);

  // First model: personPresent: true, estimate: false, smaller load.
  // Score with multiplier 6: (1 + 6 * 10) / 2 = 30.5 -> warning with 25/50/75, no confirmation needed.
  const first = createScorePreferencesFlow({
    file,
    loadInput: {
      totalContext: 100_000,
      items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    },
    estimate: false,
    personPresent: true,
  });

  await first.open();
  const saved = await first.handle({
    action: ["save-levels"],
    warning: ["15"],
    slowDown: ["30"],
    strongWarning: ["45"],
    multiplier: ["6"],
  });
  assert.equal(saved.score.display, "30.5");
  assert.equal(saved.warning.level, "slow-down");
  assert.equal(saved.warning.confirm, "none");
  assert.equal(saved.warning.note, null);
  assertOnlyPreferenceData(file.content);

  // Second model: personPresent: false, estimate: true, higher retained resident share.
  // freeContext 80_000 + resident 20_000 = 100_000; 2 items, 20_000 tokens (20%).
  // Score with transferred multiplier 6: (2 + 6 * 20) / 2 = 61 -> strong-warning + waiting.
  const second = createScorePreferencesFlow({
    file,
    loadInput: {
      freeContext: 80_000,
      residentTokens: 20_000,
      residentCount: 1,
      items: [{ kind: "skill", tokens: 0, loaded: true }],
    },
    estimate: true,
    personPresent: false,
  });

  const openedSecond = await second.open();
  assert.deepEqual(openedSecond.settings, saved.settings);
  assert.equal(openedSecond.score.contextCapacity, 100_000);
  assert.equal(openedSecond.score.tokensUsed, 20_000);
  assert.equal(openedSecond.score.itemCount, 2);
  assert.equal(openedSecond.score.display, "61");
  assert.equal(openedSecond.warning.level, "strong-warning");
  assert.equal(openedSecond.warning.confirm, "waiting");
  assert.equal(openedSecond.warning.note, ESTIMATE_NOTE);
  assert.equal(mayLoad(openedSecond.warning, false), false);
  assert.equal(mayLoad(openedSecond.warning, true), false);
  assertOnlyPreferenceData(file.content);
});
