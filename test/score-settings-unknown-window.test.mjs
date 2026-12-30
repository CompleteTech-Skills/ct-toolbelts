import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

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

function assertUnknownState(state, expectedSettings) {
  assert.deepEqual(state.settings, expectedSettings);
  assert.equal(state.score.contextCapacity, null);
  assert.equal(state.score.percentUsed, null);
  assert.equal(state.score.rawScore, null);
  assert.equal(state.score.display, "unknown");
  assert.equal(state.score.level, null);
  assert.equal(state.warning.score, "unknown");
  assert.equal(state.warning.level, null);
  assert.equal(state.warning.label, "Unknown");
  assert.equal(state.warning.confirm, "none");
  assert.equal(state.warning.message, null);
  assert.match(
    state.warning.note ?? "",
    /The context size is not known, so there is no score\./,
  );
  assert.deepEqual(state.problems, []);
}

const mixedItems = [
  { kind: "skill", tokens: 1_500, loaded: true },
  { kind: "skill", tokens: 1_500, loaded: true },
  { kind: "skill", tokens: 2_000, loaded: true, resident: true },
  { kind: "skill", tokens: 1_000, loaded: false, resident: true },
  { kind: "tool", tokens: 1_000, loaded: true },
  { kind: "tool", tokens: 1_000, loaded: true },
  { kind: "tool", tokens: 1_000, loaded: true },
  { kind: "tool", tokens: 1_000, loaded: true },
  {
    kind: "tool",
    tokens: 5_000,
    loaded: true,
    definitionInContext: false,
  },
  { kind: "tool", tokens: 4_000, loaded: false },
];

// Counted items: 8 (4 skills, 4 tools), 10,000 tokens total, 3,000 resident tokens.
// The code-mode tool without definitionInContext and the unloaded non-resident tool are excluded.

test("saves custom limits while capacity is unknown, applies them on reopen, and repeats after restoring defaults", async () => {
  const file = memoryFile(undefined);

  // Step 1: Open with a mixed load and unknown capacity.
  const unknownFlow = createScorePreferencesFlow({
    file,
    loadInput: { items: mixedItems },
    estimate: true,
    personPresent: false,
  });

  const initial = await unknownFlow.open();
  assert.equal(initial.score.itemCount, 8);
  assert.equal(initial.score.tokensUsed, 10_000);
  assertUnknownState(initial, DEFAULT_SCORE_SETTINGS);
  assert.match(
    initial.warning.note ?? "",
    /Estimate: the agent did not report its context size\./,
  );

  // Step 2: Save ascending custom limits and a multiplier while capacity is still unknown.
  const customSettings = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 8,
  };
  const saved = await unknownFlow.handle({
    action: ["save-levels"],
    warning: ["15"],
    slowDown: ["30"],
    strongWarning: ["45"],
    multiplier: ["8"],
  });
  assertUnknownState(saved, customSettings);
  assert.equal(saved.score.itemCount, 8);
  assert.equal(saved.score.tokensUsed, 10_000);
  assert.deepEqual(JSON.parse(file.content), customSettings);
  assert.equal(file.writes.length, 1);

  // Step 3: Reopen the same store with a known total window (no second edit).
  // Expected score: (8 + 8 * (10,000 / 100,000 * 100)) / 2 = (8 + 80) / 2 = 44 -> slow-down (30 <= 44 < 45).
  const totalWindowFlow = createScorePreferencesFlow({
    file,
    loadInput: { items: mixedItems, totalContext: 100_000 },
    estimate: true,
    personPresent: false,
  });
  const withTotal = await totalWindowFlow.open();
  assert.deepEqual(withTotal.settings, customSettings);
  assert.equal(withTotal.score.itemCount, 8);
  assert.equal(withTotal.score.tokensUsed, 10_000);
  assert.equal(withTotal.score.contextCapacity, 100_000);
  assert.equal(withTotal.score.percentUsed, 10);
  assert.equal(withTotal.score.display, "44");
  assert.equal(withTotal.score.level, "slow-down");
  assert.equal(withTotal.warning.score, "44");
  assert.equal(withTotal.warning.level, "slow-down");
  assert.equal(withTotal.warning.label, "Slow down");
  assert.equal(withTotal.warning.confirm, "none");
  assert.equal(
    withTotal.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.deepEqual(withTotal.problems, []);
  assert.equal(file.writes.length, 1);

  // Step 4: Reopen the same store with a later free-space measurement (47,000 free + 3,000 resident = 50,000).
  // Expected score: (8 + 8 * (10,000 / 50,000 * 100)) / 2 = (8 + 160) / 2 = 84 -> strong-warning (84 >= 45).
  const freeSpaceFlow = createScorePreferencesFlow({
    file,
    loadInput: { items: mixedItems, freeContext: 47_000 },
    estimate: false,
    personPresent: true,
  });
  const withFree = await freeSpaceFlow.open();
  assert.deepEqual(withFree.settings, customSettings);
  assert.equal(withFree.score.itemCount, 8);
  assert.equal(withFree.score.tokensUsed, 10_000);
  assert.equal(withFree.score.contextCapacity, 50_000);
  assert.equal(withFree.score.percentUsed, 20);
  assert.equal(withFree.score.display, "84");
  assert.equal(withFree.score.level, "strong-warning");
  assert.equal(withFree.warning.score, "84");
  assert.equal(withFree.warning.level, "strong-warning");
  assert.equal(withFree.warning.label, "Strong warning");
  assert.equal(withFree.warning.confirm, "click");
  assert.equal(withFree.warning.note, null);
  assert.deepEqual(withFree.problems, []);
  assert.equal(file.writes.length, 1);

  // Step 5: Restore defaults while capacity is unknown.
  const restored = await unknownFlow.handle({ action: ["reset-levels"] });
  assertUnknownState(restored, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.itemCount, 8);
  assert.equal(restored.score.tokensUsed, 10_000);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  assert.equal(file.writes.length, 2);

  // Step 6: Reopen with the known total window after restoring defaults.
  // Expected score: (8 + 5 * 10) / 2 = 29 -> warning (25 <= 29 < 50).
  const reopenedTotal = await createScorePreferencesFlow({
    file,
    loadInput: { items: mixedItems, totalContext: 100_000 },
    estimate: false,
    personPresent: true,
  }).open();
  assert.deepEqual(reopenedTotal.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(reopenedTotal.score.display, "29");
  assert.equal(reopenedTotal.score.level, "warning");
  assert.equal(reopenedTotal.warning.score, "29");
  assert.equal(reopenedTotal.warning.level, "warning");
  assert.equal(reopenedTotal.warning.label, "Warning");
  assert.equal(reopenedTotal.warning.confirm, "none");
  assert.deepEqual(reopenedTotal.problems, []);

  // Step 7: Reopen with the later free-space measurement after restoring defaults.
  // Expected score: (8 + 5 * 20) / 2 = 54 -> slow-down (50 <= 54 < 75).
  const reopenedFree = await createScorePreferencesFlow({
    file,
    loadInput: { items: mixedItems, freeContext: 47_000 },
    estimate: false,
    personPresent: true,
  }).open();
  assert.deepEqual(reopenedFree.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(reopenedFree.score.display, "54");
  assert.equal(reopenedFree.score.level, "slow-down");
  assert.equal(reopenedFree.warning.score, "54");
  assert.equal(reopenedFree.warning.level, "slow-down");
  assert.equal(reopenedFree.warning.label, "Slow down");
  assert.equal(reopenedFree.warning.confirm, "none");
  assert.deepEqual(reopenedFree.problems, []);
  assert.equal(file.writes.length, 2);
});

test("first computable warning follows the displayed rounded score after unknown-window edits", async () => {
  // Counted items: 2 (1 resident skill, 1 loaded tool), 9,584 tokens total, 1,584 resident tokens.
  const boundaryItems = [
    { kind: "skill", tokens: 1_584, loaded: true, resident: true },
    { kind: "tool", tokens: 8_000, loaded: true },
    {
      kind: "tool",
      tokens: 5_000,
      loaded: true,
      definitionInContext: false,
    },
  ];
  const file = memoryFile(undefined);

  const unknownFlow = createScorePreferencesFlow({
    file,
    loadInput: { items: boundaryItems },
    estimate: true,
    personPresent: false,
  });

  const initial = await unknownFlow.open();
  assertUnknownState(initial, DEFAULT_SCORE_SETTINGS);

  const customSettings = {
    warning: 10,
    slowDown: 25,
    strongWarning: 40,
    multiplier: 5,
  };
  const saved = await unknownFlow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["25"],
    strongWarning: ["40"],
    multiplier: ["5"],
  });
  assertUnknownState(saved, customSettings);

  // Total window 100,000: rawScore = (2 + 5 * 9.584) / 2 = 24.96 (< 25), display = "25".
  // Warning level must follow displayed "25" -> slow-down, not rawScore 24.96 -> warning.
  const withTotal = await createScorePreferencesFlow({
    file,
    loadInput: { items: boundaryItems, totalContext: 100_000 },
    estimate: false,
    personPresent: false,
  }).open();
  assert.ok(withTotal.score.rawScore < 25);
  assert.equal(withTotal.score.display, "25");
  assert.equal(withTotal.score.level, "slow-down");
  assert.equal(withTotal.warning.score, "25");
  assert.equal(withTotal.warning.level, "slow-down");
  assert.equal(withTotal.warning.confirm, "none");

  // Free space 48,416 + 1,584 resident = 50,000: rawScore = (2 + 5 * 19.168) / 2 = 48.92, display = "48.9".
  const withFree = await createScorePreferencesFlow({
    file,
    loadInput: { items: boundaryItems, freeContext: 48_416 },
    estimate: false,
    personPresent: false,
  }).open();
  assert.equal(withFree.score.contextCapacity, 50_000);
  assert.equal(withFree.score.display, "48.9");
  assert.equal(withFree.score.level, "strong-warning");
  assert.equal(withFree.warning.score, "48.9");
  assert.equal(withFree.warning.level, "strong-warning");
  assert.equal(withFree.warning.confirm, "waiting");

  // Restore defaults while capacity is unknown and reopen on the same rounding boundary.
  const restored = await unknownFlow.handle({ action: ["reset-levels"] });
  assertUnknownState(restored, DEFAULT_SCORE_SETTINGS);

  const reopenedTotal = await createScorePreferencesFlow({
    file,
    loadInput: { items: boundaryItems, totalContext: 100_000 },
    estimate: false,
    personPresent: true,
  }).open();
  assert.ok(reopenedTotal.score.rawScore < 25);
  assert.equal(reopenedTotal.score.display, "25");
  assert.equal(reopenedTotal.score.level, "warning");
  assert.equal(reopenedTotal.warning.score, "25");
  assert.equal(reopenedTotal.warning.level, "warning");

  const reopenedFree = await createScorePreferencesFlow({
    file,
    loadInput: { items: boundaryItems, freeContext: 48_416 },
    estimate: false,
    personPresent: true,
  }).open();
  assert.equal(reopenedFree.score.display, "48.9");
  assert.equal(reopenedFree.score.level, "warning");
  assert.equal(reopenedFree.warning.score, "48.9");
  assert.equal(reopenedFree.warning.level, "warning");
});

test("refuses non-ascending limits while capacity is unknown without changing stored settings", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput: { items: mixedItems },
    estimate: true,
    personPresent: false,
  });

  await flow.open();
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["15"],
    slowDown: ["30"],
    strongWarning: ["45"],
    multiplier: ["8"],
  });
  const writesBefore = file.writes.length;
  const contentBefore = file.content;

  const refused = await flow.handle({
    action: ["save-levels"],
    warning: ["30"],
    slowDown: ["30"],
    strongWarning: ["45"],
    multiplier: ["4"],
  });
  assert.deepEqual(refused.settings, saved.settings);
  assert.equal(refused.score.display, "unknown");
  assert.equal(refused.score.level, null);
  assert.equal(refused.warning.score, "unknown");
  assert.ok(refused.problems.length > 0);
  assert.match(refused.problems[0], /lower than slow down limit/i);
  assert.equal(file.writes.length, writesBefore);
  assert.equal(file.content, contentBefore);
});
