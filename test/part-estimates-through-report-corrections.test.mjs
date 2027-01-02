import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { summarizeUsageErrorRecoverySpans } from "../packages/core/src/usage-error-recovery-spans.ts";

// Synthetic texts and reports exercise estimate and recovery mechanics only.
const codePointCount = (text) => Array.from(text).length;
const reportSkill = (name, tokens) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  resident: false,
});

test("tracks skill replacement estimates alongside report disagreement recovery", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "😀abcde",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "é中",
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "xyz",
      textMode: "additional",
      part: "old.md",
    },
    {
      kind: "skill",
      name: "independent",
      event: "loaded",
      text: "🙂xy",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "短😀",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "🌙",
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "independent",
      event: "instructions-read",
      text: "é",
      textMode: "additional",
      part: "notes.md",
    },
  ];

  const textsByEvent = [
    ["😀abcde"],
    ["😀abcde", "é中"],
    ["😀abcde", "é中", "xyz"],
    ["🙂xy"],
    ["短😀"],
    ["短😀", "🌙"],
    ["🙂xy", "é"],
  ];
  const expectedTotals = [2, 2, 3, 1, 1, 1, 1];
  for (let index = 0; index < textsByEvent.length; index += 1) {
    const totalCodePoints = textsByEvent[index].reduce(
      (sum, text) => sum + codePointCount(text),
      0,
    );
    assert.equal(
      estimateItemSize(textsByEvent[index].join("")),
      expectedTotals[index],
    );
    assert.equal(Math.ceil(totalCodePoints / 4), expectedTotals[index]);
  }
  assert.deepEqual(
    ["😀abcde", "é中", "xyz", "🙂xy", "短😀", "🌙"].map(codePointCount),
    [6, 2, 3, 3, 2, 1],
  );

  const boundaries = usagePartResetBoundaries(events);
  const guide = boundaries.find(({ name }) => name === "guide");
  const independent = boundaries.find(({ name }) => name === "independent");
  assert.ok(guide);
  assert.ok(independent);
  assert.deepEqual(guide.steps, [
    { eventIndex: 0, deltaTokens: 2, totalTokens: 2 },
    { eventIndex: 1, deltaTokens: 0, totalTokens: 2 },
    { eventIndex: 2, deltaTokens: 1, totalTokens: 3 },
    { eventIndex: 4, deltaTokens: -2, totalTokens: 1 },
    { eventIndex: 5, deltaTokens: 0, totalTokens: 1 },
  ]);
  assert.equal(guide.beforeReplacementTokens, 3);
  assert.deepEqual(guide.lastReset, {
    eventIndex: 4,
    empty: false,
    deltaTokens: -2,
    totalTokens: 1,
  });
  assert.deepEqual(guide.subsequentParts, { "shared.md": 0 });
  assert.equal(guide.totalTokens, 1);
  assert.deepEqual(independent.steps, [
    { eventIndex: 3, deltaTokens: 1, totalTokens: 1 },
    { eventIndex: 6, deltaTokens: 0, totalTokens: 1 },
  ]);
  assert.equal(independent.totalTokens, 1);

  const measurements = [
    { afterEvent: 3, reported: [reportSkill("guide", 4)] },
    { afterEvent: 5, reported: null }, // Reset has no reading.
    {
      afterEvent: 6,
      reported: [reportSkill("guide", 2), reportSkill("independent", 1)],
    },
    {
      afterEvent: 7,
      reported: [reportSkill("guide", 1), reportSkill("independent", 1)],
    },
  ];
  const recovery = summarizeUsageErrorRecoverySpans({ events, measurements });
  assert.deepEqual(recovery.spans, [
    {
      identity: { kind: "skill", name: "guide" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 3,
        kind: "token-mismatch",
        estimatedTokens: 3,
        reportedTokens: 4,
      },
      lastDisagreement: {
        afterEvent: 6,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 2,
      },
      nextConfirmedMatch: 7,
    },
  ]);
});
