import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

function memoryFile(initial) {
  let content = initial;
  return {
    get content() {
      return content;
    },
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

const residentInput = {
  items: [{ kind: "tool", tokens: 1_000, loaded: false, resident: true }],
  totalContext: 100_000,
};

const largeSkillInput = {
  items: [
    { kind: "tool", tokens: 1_000, loaded: false, resident: true },
    { kind: "skill", tokens: 10_000, loaded: true },
  ],
  totalContext: 100_000,
};

const customSettings = {
  warning: 10,
  slowDown: 20,
  strongWarning: 25,
  multiplier: 5,
};

function createFlow(file, loadInput) {
  return createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: true,
  });
}

test("retained candidate previews keep their original score settings after edits and reset", async () => {
  const file = memoryFile(undefined);
  const residentFlow = createFlow(file, residentInput);
  const largeSkillFlow = createFlow(file, largeSkillInput);

  const residentPreview = await residentFlow.open();
  const saved = await residentFlow.handle({
    action: ["save-levels"],
    warning: [String(customSettings.warning)],
    slowDown: [String(customSettings.slowDown)],
    strongWarning: [String(customSettings.strongWarning)],
    multiplier: [String(customSettings.multiplier)],
  });
  assert.deepEqual(saved.settings, customSettings);
  assert.equal(saved.score.display, "3");
  assert.equal(saved.score.level, "good");

  const largeSkillPreview = await largeSkillFlow.open();
  assert.deepEqual(largeSkillPreview.settings, customSettings);
  assert.equal(largeSkillPreview.score.level, "strong-warning");

  for (const [input, preview] of [
    [residentInput, saved],
    [largeSkillInput, largeSkillPreview],
  ]) {
    assert.deepEqual(preview.score, scoreWithSettings(input, preview.settings));
    assert.equal(preview.warning.level, preview.score.level);
  }

  const retainedResident = structuredClone(saved);
  const retainedLargeSkill = structuredClone(largeSkillPreview);
  const contentBeforeFailedEdit = file.content;
  const failedEdit = await largeSkillFlow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["20"],
    strongWarning: ["25"],
    multiplier: ["5"],
  });
  assert.ok(failedEdit.problems.length > 0);
  assert.deepEqual(failedEdit.settings, customSettings);
  assert.equal(file.content, contentBeforeFailedEdit);

  const restored = await largeSkillFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

  const reopenedResident = await createFlow(file, residentInput).open();
  const reopenedLargeSkill = await createFlow(file, largeSkillInput).open();
  for (const [input, preview] of [
    [residentInput, reopenedResident],
    [largeSkillInput, reopenedLargeSkill],
  ]) {
    assert.deepEqual(preview.settings, DEFAULT_SCORE_SETTINGS);
    assert.deepEqual(
      preview.score,
      scoreWithSettings(input, DEFAULT_SCORE_SETTINGS),
    );
    assert.equal(preview.warning.level, preview.score.level);
  }
  assert.equal(reopenedResident.score.level, "good");
  assert.notEqual(reopenedLargeSkill.score.level, "strong-warning");

  assert.deepEqual(saved, retainedResident);
  assert.deepEqual(largeSkillPreview, retainedLargeSkill);
  assert.deepEqual(saved.settings, customSettings);
  assert.equal(saved.score.level, "good");
  assert.equal(largeSkillPreview.score.level, "strong-warning");
});
