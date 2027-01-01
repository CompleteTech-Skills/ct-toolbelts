import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { previewScoreSettingsSequence } from "../packages/picker/src/score-settings-sequence-preview.ts";

const item = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function referenceScores(sequence, settings) {
  const items = sequence.initial.items.map((entry) => ({ ...entry }));
  const scores = [scoreWithSettings(sequence.initial, settings)];
  for (const group of sequence.groups) {
    items.push(...group.map((entry) => ({ ...entry, resident: false })));
    scores.push(scoreWithSettings({ ...sequence.initial, items }, settings));
  }
  return scores;
}

function referenceRanges(savedScores, draftScores) {
  const ranges = [];
  for (let index = 1; index < savedScores.length; index += 1) {
    const saved = savedScores[index].level;
    const draft = draftScores[index].level;
    const status = (level) =>
      level === null
        ? "unavailable"
        : level === "strong-warning"
          ? "required"
          : "not-required";
    const savedStatus = status(saved);
    const draftStatus = status(draft);
    const comparison =
      savedStatus === "unavailable" || draftStatus === "unavailable"
        ? "unavailable"
        : savedStatus === "required" && draftStatus === "required"
          ? "both"
          : savedStatus === "required"
            ? "saved-only"
            : draftStatus === "required"
              ? "draft-only"
              : "neither";
    const previous = ranges.at(-1);
    if (
      previous &&
      previous.saved === savedStatus &&
      previous.draft === draftStatus &&
      previous.lastStep + 1 === index
    ) {
      previous.lastStep = index;
    } else {
      ranges.push({
        firstStep: index,
        lastStep: index,
        saved: savedStatus,
        draft: draftStatus,
        comparison,
      });
    }
  }
  return ranges;
}

function assertMatchesDirectScoring(saved, draft, sequence) {
  const preview = previewScoreSettingsSequence(saved, draft, sequence);
  assert.equal(preview.valid, true);
  const savedScores = referenceScores(sequence, saved);
  const draftScores = referenceScores(sequence, draft);
  assert.deepEqual(
    [preview.saved.initial, ...preview.saved.steps.map(({ score }) => score)],
    savedScores,
  );
  assert.deepEqual(
    [preview.draft.initial, ...preview.draft.steps.map(({ score }) => score)],
    draftScores,
  );
  assert.deepEqual(
    preview.confirmationRanges,
    referenceRanges(savedScores, draftScores),
  );
  return preview;
}

test("reused sequence scores match direct scoring for custom limits and half-up ties", () => {
  const saved = { ...DEFAULT_SCORE_SETTINGS };
  const draft = {
    warning: 25.4,
    slowDown: 25.5,
    strongWarning: 25.6,
    multiplier: 5,
  };
  const sequence = {
    initial: { items: [item(9_780)], totalContext: 100_000 },
    groups: [[item(16)], [item(9_760)], [item(4_000)]],
  };

  const preview = assertMatchesDirectScoring(saved, draft, sequence);
  assert.equal(preview.draft.steps[0].score.display, "25.5");
  assert.equal(preview.draft.steps[0].score.level, "slow-down");
});

test("restored defaults preserve settings and score with the default multiplier", () => {
  const saved = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 10,
  };
  const before = structuredClone(saved);
  const sequence = {
    initial: { items: [], totalContext: 200_000 },
    groups: [[item(6_300)], [item(6_300)], [item(6_300)]],
  };

  const preview = assertMatchesDirectScoring(
    saved,
    DEFAULT_SCORE_SETTINGS,
    sequence,
  );
  assert.deepEqual(saved, before);
  assert.deepEqual(preview.draft.settings, DEFAULT_SCORE_SETTINGS);
});

test("zero free space and measured residents remain fixed across additions", () => {
  const resident = item(900, {
    resident: true,
    loaded: false,
    inContext: true,
  });
  const sequence = {
    initial: {
      items: [resident],
      freeContext: 0,
      residentTokens: 300,
      residentCount: 1,
    },
    groups: [[item(0)], [item(1)], [item(2)]],
  };
  const draft = { ...DEFAULT_SCORE_SETTINGS, multiplier: 8 };
  const before = structuredClone(sequence);

  const preview = assertMatchesDirectScoring(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );
  assert.equal(preview.saved.initial.contextCapacity, 1_200);
  assert.deepEqual(sequence, before);
});

test("missing capacity stays unknown at every step", () => {
  const sequence = {
    initial: { items: [item(10)] },
    groups: [[item(20)], [item(30)]],
  };
  const preview = assertMatchesDirectScoring(
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 9 },
    sequence,
  );

  assert.equal(preview.saved.initial.level, null);
  assert.ok(preview.saved.steps.every(({ score }) => score.level === null));
  assert.ok(preview.draft.steps.every(({ score }) => score.level === null));
});

test("long whole-token sequences retain direct score and crossing parity", () => {
  const groups = Array.from({ length: 320 }, (_, index) => [
    item(1_000 + (index % 7)),
  ]);
  const sequence = {
    initial: { items: [item(2_000)], totalContext: 1_000_000 },
    groups,
  };
  const preview = assertMatchesDirectScoring(
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 4.5 },
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 7 },
    sequence,
  );

  assert.equal(preview.saved.steps.length, 320);
  assert.equal(preview.draft.steps.length, 320);
});
