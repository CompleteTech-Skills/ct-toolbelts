import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

const CONTEXT_SIZE = 100_000;
const BELT_TEXT = "b".repeat(16_000);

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

function sessionWith(events = []) {
  let state = startUsageContext({
    report: { totalWindow: CONTEXT_SIZE, freeSpace: null },
    userSetting: null,
  });
  if (events.length > 0) {
    state = applyUsageContext(state, { events });
  }
  return state;
}

function scoreInput(state) {
  const { multiplier: _multiplier, ...input } = getScoreInput(state).input;
  return input;
}

test("saved score preferences follow a belt through unload retention and a fresh session", async () => {
  const loadedSession = sessionWith([
    {
      kind: "skill",
      name: "belt-guide",
      event: "loaded",
      text: BELT_TEXT,
    },
  ]);
  const retainedSession = sessionWith([
    {
      kind: "skill",
      name: "belt-guide",
      event: "loaded",
      text: BELT_TEXT,
    },
    { kind: "skill", name: "belt-guide", event: "unloaded" },
  ]);
  const file = memoryFile(undefined);
  const loadedFlow = createScorePreferencesFlow({
    file,
    loadInput: scoreInput(loadedSession),
    estimate: false,
    personPresent: true,
  });
  const initial = await loadedFlow.open();
  assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(initial.score.display, "10.5");
  assert.equal(initial.warning.level, "good");

  const saved = await loadedFlow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["30"],
    strongWarning: ["40"],
    multiplier: ["10"],
  });
  assert.deepEqual(saved.problems, []);
  assert.equal(saved.score.display, "20.5");
  assert.equal(saved.warning.level, "warning");
  assert.deepEqual(saved.settings, {
    warning: 20,
    slowDown: 30,
    strongWarning: 40,
    multiplier: 10,
  });

  const retainedFlow = createScorePreferencesFlow({
    file,
    loadInput: scoreInput(retainedSession),
    estimate: false,
    personPresent: true,
  });
  const retained = await retainedFlow.open();
  assert.deepEqual(retained.settings, saved.settings);
  assert.equal(retained.score.itemCount, 1);
  assert.equal(retained.score.tokensUsed, 4_000);
  assert.equal(retained.score.display, "20.5");
  assert.equal(retained.warning.level, "warning");

  const equalLimits = await retainedFlow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["20"],
    strongWarning: ["40"],
    multiplier: ["10"],
  });
  assert.ok(equalLimits.problems.length > 0);
  assert.deepEqual(equalLimits.settings, saved.settings);
  assert.equal(equalLimits.warning.level, "warning");
  assert.equal(file.writes.length, 1);

  const freshFlow = createScorePreferencesFlow({
    file,
    loadInput: scoreInput(sessionWith()),
    estimate: false,
    personPresent: true,
  });
  const fresh = await freshFlow.open();
  assert.deepEqual(fresh.settings, saved.settings);
  assert.equal(fresh.score.itemCount, 0);
  assert.equal(fresh.score.tokensUsed, 0);
  assert.equal(fresh.score.display, "0");
  assert.equal(fresh.warning.level, "good");

  const restored = await freshFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.display, "0");

  const originalSnapshotFlow = createScorePreferencesFlow({
    file,
    loadInput: scoreInput(retainedSession),
    estimate: false,
    personPresent: true,
  });
  const originalSnapshot = await originalSnapshotFlow.open();
  assert.deepEqual(originalSnapshot.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(originalSnapshot.score.itemCount, 1);
  assert.equal(originalSnapshot.score.tokensUsed, 4_000);
  assert.equal(originalSnapshot.score.display, "10.5");
  assert.equal(originalSnapshot.warning.level, "good");
});
