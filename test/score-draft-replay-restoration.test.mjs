import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { previewScoreSettingsSequence } from "../packages/picker/src/score-settings-sequence-preview.ts";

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

const tools = (count, tokens = 900) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

test("restored defaults replay every sequence step after an invalid threshold edit", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput: { items: [], totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  });

  await flow.open();
  const custom = await flow.handle({
    action: ["save-levels"],
    warning: ["12"],
    slowDown: ["30"],
    strongWarning: ["60"],
    multiplier: ["11"],
  });
  assert.deepEqual(custom.settings, {
    warning: 12,
    slowDown: 30,
    strongWarning: 60,
    multiplier: 11,
  });
  const writesBeforeInvalidEdit = file.writes.length;
  const savedContent = file.content;

  const invalid = await flow.handle({
    action: ["save-levels"],
    warning: ["30"],
    slowDown: ["30"],
    strongWarning: ["60"],
    multiplier: ["11"],
  });
  assert.deepEqual(invalid.settings, custom.settings);
  assert.deepEqual(invalid.score, custom.score);
  assert.deepEqual(invalid.warning, custom.warning);
  assert.match(invalid.problems.join(" "), /lower than slow down limit/i);
  assert.equal(file.writes.length, writesBeforeInvalidEdit);
  assert.equal(file.content, savedContent);

  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);

  const reopenedFlow = createScorePreferencesFlow({
    file,
    loadInput: { items: [], totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  });
  const reopened = await reopenedFlow.open();
  assert.deepEqual(reopened.settings, DEFAULT_SCORE_SETTINGS);

  const sequences = [
    {
      name: "crosses all thresholds in one group",
      sequence: {
        initial: { items: [], totalContext: 200_000 },
        groups: [tools(60)],
      },
      firstReached: { warning: 1, slowDown: 1, strongWarning: 1 },
    },
    {
      name: "starts above warning and later crosses the next levels",
      sequence: {
        initial: {
          items: tools(20),
          totalContext: 200_000,
        },
        groups: [tools(15), tools(25)],
      },
      firstReached: { warning: 0, slowDown: 1, strongWarning: 2 },
    },
    {
      name: "unknown context window",
      sequence: {
        initial: { items: [] },
        groups: [tools(4), tools(40)],
      },
      firstReached: { warning: null, slowDown: null, strongWarning: null },
    },
  ];

  for (const { name, sequence, firstReached } of sequences) {
    const preview = previewScoreSettingsSequence(
      reopened.settings,
      reopened.settings,
      sequence,
    );
    assert.equal(preview.valid, true, name);
    assert.deepEqual(preview.saved.firstReached, firstReached, name);
    assert.deepEqual(preview.draft.firstReached, firstReached, name);
    assert.deepEqual(
      preview.saved.initial,
      scoreWithSettings(sequence.initial, reopened.settings),
      name,
    );
    assert.deepEqual(
      preview.draft.initial,
      scoreWithSettings(sequence.initial, reopened.settings),
      name,
    );

    let items = [...sequence.initial.items];
    for (const [index, group] of sequence.groups.entries()) {
      items.push(...group);
      const expected = scoreWithSettings(
        { ...sequence.initial, items },
        reopened.settings,
      );
      assert.deepEqual(
        preview.saved.steps[index].score,
        expected,
        `${name}, saved step ${index + 1}`,
      );
      assert.deepEqual(
        preview.draft.steps[index].score,
        expected,
        `${name}, draft step ${index + 1}`,
      );
      assert.equal(
        preview.saved.steps[index].score.level,
        expected.level,
        `${name}, effective level ${index + 1}`,
      );
    }
  }
});
