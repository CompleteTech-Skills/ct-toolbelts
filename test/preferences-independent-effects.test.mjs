import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

function temporarySettingsStore() {
  let content;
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
    async replace(next) {
      writes.push(next);
      content = next;
    },
  };
}

function inventory(itemCount, tokensEach, totalContext) {
  return {
    items: Array.from({ length: itemCount }, () => ({
      kind: "tool",
      tokens: tokensEach,
      loaded: true,
    })),
    totalContext,
  };
}

function independentDisplay(itemCount, tokensUsed, capacity, multiplier) {
  const score = (itemCount + multiplier * (tokensUsed / capacity) * 100) / 2;
  return (Math.floor(score * 10 + 0.5) / 10).toString();
}

const inventories = [
  {
    name: "item dominated",
    input: inventory(20, 100, 100_000),
    tokensUsed: 2_000,
    capacity: 100_000,
  },
  {
    name: "token dominated",
    input: inventory(2, 4_000, 10_000),
    tokensUsed: 8_000,
    capacity: 10_000,
  },
];

function flowFor(file, input) {
  return createScorePreferencesFlow({
    file,
    loadInput: input,
    estimate: false,
    personPresent: true,
  });
}

function saveValues(settings) {
  return {
    action: ["save-levels"],
    warning: [String(settings.warning)],
    slowDown: [String(settings.slowDown)],
    strongWarning: [String(settings.strongWarning)],
    multiplier: [String(settings.multiplier)],
  };
}

test("limits and multiplier affect labels and scores independently across picker reopen", async () => {
  const file = temporarySettingsStore();
  const initial = [];

  for (const { input } of inventories) {
    const state = await flowFor(file, input).open();
    initial.push(state);
    assert.deepEqual(state.settings, DEFAULT_SCORE_SETTINGS);
    assert.equal(
      state.score.display,
      independentDisplay(
        state.score.itemCount,
        state.score.tokensUsed,
        state.score.contextCapacity,
        DEFAULT_SCORE_SETTINGS.multiplier,
      ),
    );
  }

  // The first inventory's item count dominates its multiplier weighted usage;
  // the second inventory's token usage dominates its item count.
  assert.equal(initial[0].score.display, "15");
  assert.equal(initial[1].score.display, "201");

  const changedLimits = {
    warning: 12,
    slowDown: 30,
    strongWarning: 300,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  };
  const firstLimitSave = await flowFor(file, inventories[0].input).handle(
    saveValues(changedLimits),
  );
  assert.deepEqual(firstLimitSave.settings, changedLimits);
  assert.deepEqual(firstLimitSave.problems, []);

  const afterLimits = [];
  for (const { input } of inventories) {
    const reopened = await flowFor(file, input).open();
    afterLimits.push(reopened);
  }
  assert.deepEqual(
    afterLimits.map((state) => state.score.display),
    ["15", "201"],
  );
  assert.deepEqual(
    afterLimits.map((state) => state.warning.level),
    ["warning", "slow-down"],
  );
  assert.deepEqual(
    afterLimits.map((state) => state.warning.label),
    ["Warning", "Slow down"],
  );

  const beforeInvalid = file.content;
  const invalid = await flowFor(file, inventories[0].input).handle({
    ...saveValues({
      warning: 40,
      slowDown: 30,
      strongWarning: 300,
      multiplier: 5,
    }),
  });
  assert.ok(invalid.problems.length > 0);
  assert.deepEqual(invalid.settings, changedLimits);
  assert.equal(invalid.score.display, afterLimits[0].score.display);
  assert.equal(invalid.warning.label, afterLimits[0].warning.label);
  assert.equal(file.content, beforeInvalid);

  const changedMultiplier = { ...changedLimits, multiplier: 7 };
  const savedMultiplier = await flowFor(file, inventories[0].input).handle(
    saveValues(changedMultiplier),
  );
  assert.deepEqual(savedMultiplier.settings, changedMultiplier);

  const afterMultiplier = [];
  for (let index = 0; index < inventories.length; index++) {
    const { input, tokensUsed, capacity } = inventories[index];
    const reopened = await flowFor(file, input).open();
    afterMultiplier.push(reopened);
    assert.equal(
      reopened.score.display,
      independentDisplay(
        reopened.score.itemCount,
        tokensUsed,
        capacity,
        changedMultiplier.multiplier,
      ),
    );
    assert.equal(reopened.warning.level, index === 0 ? "warning" : "slow-down");
  }
  assert.deepEqual(
    afterMultiplier.map((state) => state.score.display),
    ["17", "281"],
  );
  assert.equal(afterMultiplier[0].settings.warning, changedLimits.warning);
  assert.equal(afterMultiplier[0].settings.slowDown, changedLimits.slowDown);
  assert.equal(
    afterMultiplier[0].settings.strongWarning,
    changedLimits.strongWarning,
  );

  const restored = await flowFor(file, inventories[0].input).handle({
    action: ["reset-levels"],
  });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(restored.problems, []);

  for (let index = 0; index < inventories.length; index++) {
    const resetView = await flowFor(file, inventories[index].input).open();
    assert.deepEqual(resetView.settings, DEFAULT_SCORE_SETTINGS);
    assert.equal(resetView.score.display, initial[index].score.display);
    assert.equal(resetView.warning.level, initial[index].warning.level);
    assert.equal(resetView.warning.label, initial[index].warning.label);
    assert.deepEqual(resetView.score, initial[index].score);
  }
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
});
