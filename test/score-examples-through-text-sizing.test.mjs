import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const UNICODE_UNIT = ["a", "\u{10437}", "e", "\u0301", "\u{1F9F0}", "z"];

/**
 * Build a deterministic mixed-Unicode string with an exact code point count.
 * Includes ASCII, astral-plane characters (2 UTF-16 code units, 1 code point),
 * and a combining mark sequence (2 code points).
 */
function makeUnicodeText(targetCodePoints) {
  let text = "";
  for (let i = 0; i < targetCodePoints; i += 1) {
    text += UNICODE_UNIT[i % UNICODE_UNIT.length];
  }
  const actualCodePoints = Array.from(text).length;
  assert.equal(actualCodePoints, targetCodePoints);
  if (targetCodePoints >= 2) {
    assert.ok(
      text.length > actualCodePoints,
      "mixed Unicode text must contain surrogate pairs so UTF-16 length differs from code points",
    );
  }
  return text;
}

/**
 * Build distinct context items sized at either the low end (4n - 3) or high end (4n)
 * of the four-character rounding bucket for targetTokens.
 */
function buildSizedContextItems(prefix, count, targetTokens, bucketEnd) {
  const codePoints =
    bucketEnd === "low" ? targetTokens * 4 - 3 : targetTokens * 4;
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${bucketEnd}-tool-${String(index + 1).padStart(2, "0")}`,
    context: makeUnicodeText(codePoints),
  }));
}

function toLoadItems(contextItems) {
  return contextItems.map((item) => ({
    kind: "tool",
    tokens: estimateItemsSize([item]),
    loaded: true,
  }));
}

const DOCUMENTED_EXAMPLES = [
  {
    name: "20 tools x 900 tokens, 1M total context",
    count: 20,
    tokensEach: 900,
    context: { totalContext: 1_000_000 },
    expectedCapacity: 1_000_000,
    expectedRaw: 14.5,
    expectedDisplay: "14.5",
    expectedLevel: "good",
    expectedLabel: "Good",
    expectedSymbol: "+",
    expectedMessage: null,
    contextBasis: "total-window",
  },
  {
    name: "20 tools x 300 tokens, 200K total context",
    count: 20,
    tokensEach: 300,
    context: { totalContext: 200_000 },
    expectedCapacity: 200_000,
    expectedRaw: 17.5,
    expectedDisplay: "17.5",
    expectedLevel: "good",
    expectedLabel: "Good",
    expectedSymbol: "+",
    expectedMessage: null,
    contextBasis: "total-window",
  },
  {
    name: "20 tools x 900 tokens, 200K total context",
    count: 20,
    tokensEach: 900,
    context: { totalContext: 200_000 },
    expectedCapacity: 200_000,
    expectedRaw: 32.5,
    expectedDisplay: "32.5",
    expectedLevel: "warning",
    expectedLabel: "Warning",
    expectedSymbol: "!",
    expectedMessage: "Results may suffer with this much loaded.",
    contextBasis: "total-window",
  },
  {
    name: "20 tools x 300 tokens, 32K free context",
    count: 20,
    tokensEach: 300,
    context: { freeContext: 32_000 },
    expectedCapacity: 32_000,
    expectedRaw: 56.875,
    expectedDisplay: "56.9",
    expectedLevel: "slow-down",
    expectedLabel: "Slow down",
    expectedSymbol: ">",
    expectedMessage:
      "Hey bro, slow down. This may not perform as well as you think.",
    contextBasis: "free-space",
  },
  {
    name: "20 tools x 900 tokens, 60K free context later in session",
    count: 20,
    tokensEach: 900,
    context: { totalContext: 200_000, freeContext: 60_000 },
    expectedCapacity: 60_000,
    expectedRaw: 85,
    expectedDisplay: "85",
    expectedLevel: "strong-warning",
    expectedLabel: "Strong warning",
    expectedSymbol: "!!",
    expectedMessage:
      "Hey bro, slow down. This may not perform as well as you think.",
    contextBasis: "free-space",
  },
];

test("all five documented scores match from mixed-Unicode text at both ends of each 4-char bucket", () => {
  for (const example of DOCUMENTED_EXAMPLES) {
    for (const bucketEnd of ["low", "high"]) {
      const contextItems = buildSizedContextItems(
        example.name,
        example.count,
        example.tokensEach,
        bucketEnd,
      );
      const estimatedTotal = estimateItemsSize(contextItems);
      assert.equal(
        estimatedTotal,
        example.count * example.tokensEach,
        `${example.name} (${bucketEnd} end) estimated token total`,
      );

      const loadItems = toLoadItems(contextItems);
      const sumOfItems = loadItems.reduce((sum, item) => sum + item.tokens, 0);
      assert.equal(sumOfItems, estimatedTotal);

      const score = calculateLoadScore({
        items: loadItems,
        ...example.context,
      });
      assert.equal(score.itemCount, example.count);
      assert.equal(score.tokensUsed, estimatedTotal);
      assert.equal(score.contextCapacity, example.expectedCapacity);
      assert.equal(score.rawScore, example.expectedRaw);
      assert.equal(score.display, example.expectedDisplay);
      assert.equal(score.level, example.expectedLevel);

      const warning = describeScore(score, {
        estimate: true,
        personPresent: true,
        usageBasis: "estimated",
        contextBasis: example.contextBasis,
      });
      assert.equal(warning.score, example.expectedDisplay);
      assert.equal(warning.level, example.expectedLevel);
      assert.equal(warning.label, example.expectedLabel);
      assert.equal(warning.symbol, example.expectedSymbol);
      assert.equal(warning.message, example.expectedMessage);
      assert.equal(
        warning.confirm,
        example.expectedLevel === "strong-warning" ? "click" : "none",
      );
      assert.match(warning.note ?? "", /item sizes are estimated/);

      if (example.expectedLevel === "strong-warning") {
        const waiting = describeScore(score, {
          estimate: true,
          personPresent: false,
          usageBasis: "estimated",
          contextBasis: example.contextBasis,
        });
        assert.equal(waiting.confirm, "waiting");
      }
    }
  }
});

test("redistributing the same total code point count across items changes the score via per-item rounding", () => {
  // Baseline: 20 items x 1200 code points = 24,000 total code points -> 6,000 tokens -> 56.875 ("56.9")
  const baselineContext = Array.from({ length: 20 }, (_, index) => ({
    id: `redistribute-tool-${String(index + 1).padStart(2, "0")}`,
    context: makeUnicodeText(1200),
  }));
  const baselineCodePoints = baselineContext.reduce(
    (sum, item) => sum + Array.from(item.context).length,
    0,
  );
  assert.equal(baselineCodePoints, 24_000);
  const baselineTokens = estimateItemsSize(baselineContext);
  assert.equal(baselineTokens, 6_000);
  const baselineScore = calculateLoadScore({
    items: toLoadItems(baselineContext),
    freeContext: 32_000,
  });
  assert.equal(baselineScore.rawScore, 56.875);
  assert.equal(baselineScore.display, "56.9");
  assert.equal(baselineScore.level, "slow-down");

  // Redistributed: 10 items x 1201 + 10 items x 1199 = 24,000 total code points.
  // Rounding each separately yields 10 x 301 + 10 x 300 = 6,010 tokens (+10 tokens).
  const redistributedContext = Array.from({ length: 20 }, (_, index) => ({
    id: `redistribute-tool-${String(index + 1).padStart(2, "0")}`,
    context: makeUnicodeText(index < 10 ? 1201 : 1199),
  }));
  const redistributedCodePoints = redistributedContext.reduce(
    (sum, item) => sum + Array.from(item.context).length,
    0,
  );
  assert.equal(redistributedCodePoints, baselineCodePoints);

  const redistributedTokens = estimateItemsSize(redistributedContext);
  assert.equal(redistributedTokens, 6_010);
  assert.ok(redistributedTokens > baselineTokens);

  const redistributedScore = calculateLoadScore({
    items: toLoadItems(redistributedContext),
    freeContext: 32_000,
  });
  // (20 + 5 * (6010 / 32000) * 100) / 2 = (20 + 93.90625) / 2 = 56.953125 -> "57"
  assert.equal(redistributedScore.tokensUsed, 6_010);
  assert.equal(redistributedScore.rawScore, 56.953125);
  assert.equal(redistributedScore.display, "57");
  assert.equal(redistributedScore.level, "slow-down");

  const redistributedWarning = describeScore(redistributedScore, {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
  });
  assert.equal(redistributedWarning.score, "57");
  assert.equal(redistributedWarning.level, "slow-down");
  assert.equal(redistributedWarning.label, "Slow down");
  assert.notEqual(redistributedWarning.score, baselineScore.display);
});

test("replacement observation for an existing ID replaces its size instead of double counting", () => {
  const baseContext = buildSizedContextItems("replace", 20, 300, "high");
  const expandedText = makeUnicodeText(600 * 4);
  const replacedId = baseContext[0].id;
  const withReplacement = [
    ...baseContext,
    { id: replacedId, context: expandedText },
  ];

  // 19 items x 300 + 1 replaced item x 600 = 6,300 (not 6,600)
  const totalTokens = estimateItemsSize(withReplacement);
  assert.equal(totalTokens, 6_300);
  assert.equal(estimateItemSize(expandedText), 600);

  const latestById = new Map();
  for (const item of withReplacement) {
    latestById.set(item.id, item.context);
  }
  assert.equal(latestById.size, 20);

  const loadItems = Array.from(latestById.values()).map((context) => ({
    kind: "tool",
    tokens: estimateItemSize(context),
    loaded: true,
  }));
  const score = calculateLoadScore({ items: loadItems, freeContext: 32_000 });
  // (20 + 5 * (6300 / 32000) * 100) / 2 = (20 + 98.4375) / 2 = 59.21875 -> "59.2"
  assert.equal(score.itemCount, 20);
  assert.equal(score.tokensUsed, 6_300);
  assert.equal(score.rawScore, 59.21875);
  assert.equal(score.display, "59.2");
  assert.equal(score.level, "slow-down");

  const warning = describeScore(score, {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
  });
  assert.equal(warning.score, "59.2");
  assert.equal(warning.level, "slow-down");
  assert.equal(warning.label, "Slow down");
});

test("control tool with unseen definition does not affect item count, tokens, or score", () => {
  const baseContext = buildSizedContextItems("control", 20, 300, "low");
  const unseenText = makeUnicodeText(900 * 4);
  const unseenTokens = estimateItemSize(unseenText);
  assert.equal(unseenTokens, 900);

  const loadItems = [
    ...toLoadItems(baseContext),
    {
      kind: "tool",
      tokens: unseenTokens,
      loaded: true,
      definitionInContext: false,
    },
  ];

  const score = calculateLoadScore({ items: loadItems, freeContext: 32_000 });
  assert.equal(score.itemCount, 20);
  assert.equal(score.tokensUsed, 6_000);
  assert.equal(score.rawScore, 56.875);
  assert.equal(score.display, "56.9");
  assert.equal(score.level, "slow-down");

  const warning = describeScore(score, {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
  });
  assert.equal(warning.score, "56.9");
  assert.equal(warning.level, "slow-down");
  assert.equal(warning.label, "Slow down");
});

test("custom multiplier through scoreWithSettings updates the score without changing defaults", () => {
  const defaultsSnapshot = { ...DEFAULT_SCORE_SETTINGS };
  assert.equal(Object.isFrozen(DEFAULT_SCORE_SETTINGS), true);

  const contextItems = buildSizedContextItems("custom-mult", 20, 900, "high");
  const loadItems = toLoadItems(contextItems);
  const input = { items: loadItems, totalContext: 200_000 };

  const customSettings = {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: 2,
  };
  const customScore = scoreWithSettings(input, customSettings);
  // (20 + 2 * (18000 / 200000) * 100) / 2 = (20 + 18) / 2 = 19 -> "good"
  assert.equal(customScore.itemCount, 20);
  assert.equal(customScore.tokensUsed, 18_000);
  assert.equal(customScore.rawScore, 19);
  assert.equal(customScore.display, "19");
  assert.equal(customScore.level, "good");

  const customWarning = describeScore(customScore, {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "total-window",
  });
  assert.equal(customWarning.score, "19");
  assert.equal(customWarning.level, "good");
  assert.equal(customWarning.label, "Good");
  assert.equal(customWarning.symbol, "+");
  assert.equal(customWarning.message, null);
  assert.equal(customWarning.confirm, "none");

  assert.deepEqual(DEFAULT_SCORE_SETTINGS, defaultsSnapshot);

  // Default calculateLoadScore still uses multiplier 5 -> 32.5 ("warning")
  const defaultScore = calculateLoadScore(input);
  assert.equal(defaultScore.rawScore, 32.5);
  assert.equal(defaultScore.display, "32.5");
  assert.equal(defaultScore.level, "warning");
});
