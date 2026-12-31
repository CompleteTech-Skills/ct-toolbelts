import test from "node:test";
import assert from "node:assert/strict";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { describeWarningLevelDistance } from "../packages/picker/src/warning-level-distance.ts";

const TOTAL_CONTEXT = 1_000_000;
const SLOW_DOWN_SENTENCE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_SENTENCE = "Results may suffer with this much loaded.";
const ESTIMATE_NOTE = "Estimate: the agent did not report its context size.";
const UNKNOWN_CONTEXT_NOTE =
  "The context size is not known, so there is no score.";

const FRACTIONAL_SETTINGS = {
  warning: 25.4,
  slowDown: 50.6,
  strongWarning: 75.8,
  multiplier: 5,
};

function toolForRawScore(rawScore) {
  // With 1 loaded item, totalContext = 1,000,000, multiplier = 5:
  // rawScore = (1 + 5 * tokens / 1_000_000 * 100) / 2 = (1 + tokens / 2000) / 2
  const tokens = Math.round((2 * rawScore - 1) * 2000);
  assert.equal((1 + tokens / 2000) / 2, rawScore);
  return { kind: "tool", tokens, loaded: true };
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function paragraphs(section) {
  return section.children.map((paragraph) =>
    textOf(paragraph).replace(/\s+/g, " ").trim(),
  );
}

function assertAllThreeAgree({
  input,
  options,
  expectedDisplay,
  expectedLevel,
  expectedLabel,
  expectedSymbol,
  expectedMessage,
  expectedNote,
  expectedConfirm,
  expectedDistance,
}) {
  const settings = { ...FRACTIONAL_SETTINGS };
  const score = scoreWithSettings(input, settings);
  const warning = describeScore(score, options);

  assert.equal(score.display, expectedDisplay);
  assert.equal(score.level, expectedLevel);
  assert.equal(warning.score, expectedDisplay);
  assert.equal(warning.level, expectedLevel);
  assert.equal(warning.label, expectedLabel);
  assert.equal(warning.symbol, expectedSymbol);
  assert.equal(warning.message, expectedMessage);
  assert.equal(warning.note, expectedNote);
  assert.equal(warning.confirm, expectedConfirm);

  const view = loadedItemsView({
    loaded: input.items.map(({ kind, tokens }, index) => ({
      id: `item-${index}`,
      name: `Item ${index}`,
      kind,
      tokens,
    })),
    staying: [],
    warning,
  });
  const plainText = scoreWarningText(warning);
  const distance = describeWarningLevelDistance(score, options, settings);
  assert.deepEqual(settings, FRACTIONAL_SETTINGS);
  assert.deepEqual(distance.warning, warning);

  // Keep each heading separate from the boundary lines, which can repeat
  // both the current level and the displayed score.
  const details = [expectedMessage, expectedNote].filter(
    (line) => line !== null,
  );
  const expectedPlain = [expectedDisplay, expectedLabel, ...details].join(" ");
  assert.deepEqual(
    paragraphs(view.body[0]),
    [`${expectedSymbol} ${expectedLabel} ${expectedDisplay}`, ...details],
    "loaded warning",
  );
  assert.equal(plainText, expectedPlain, "plain warning");

  const distanceParagraphs = paragraphs(distance.section);
  const explanation = [];
  if (expectedDistance !== null) {
    const { threshold, drop, target, lowerLabel } = expectedDistance;
    // Some versions say "just reached" for the entire level. Only a
    // displayed score above the limit can say "exceeded", and speech
    // must use the same sentence as the visual explanation.
    const limitLine = distanceParagraphs[1 + details.length];
    const allowed = [`${expectedLabel} limit just reached: ${threshold}.`];
    if (Number(expectedDisplay) > Number(threshold)) {
      allowed.push(`${expectedLabel} limit exceeded: ${threshold}.`);
    }
    assert.ok(
      allowed.includes(limitLine),
      `Unexpected limit line: ${limitLine}`,
    );
    explanation.push(
      limitLine,
      `The score must fall by ${drop} to ${target} to enter ${lowerLabel}.`,
      `At exactly ${threshold}, the score stays at ${expectedLabel}.`,
    );
  }
  if (expectedConfirm === "click") {
    explanation.push("A confirmation click is required.");
  } else if (expectedConfirm === "waiting") {
    explanation.push("Waiting for a person to confirm.");
  }

  assert.deepEqual(
    distanceParagraphs,
    [
      `${expectedSymbol} ${expectedLabel}: ${expectedDisplay}`,
      ...details,
      ...explanation,
    ],
    "distance section",
  );
  assert.equal(
    distance.spokenText,
    [expectedPlain, ...explanation].join(" "),
    "spoken distance",
  );
  assert.equal(mayLoad(warning, false), expectedConfirm === "none");
  assert.equal(mayLoad(warning, true), expectedConfirm !== "waiting");
  return score;
}

test("fractional-tenth scores and fractional thresholds agree across all three representations", () => {
  const cases = [
    {
      rawScore: 26.7,
      estimate: true,
      personPresent: true,
      expectedDisplay: "26.7",
      expectedLevel: "warning",
      expectedLabel: "Warning",
      expectedSymbol: "!",
      expectedMessage: WARNING_SENTENCE,
      expectedNote: ESTIMATE_NOTE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "25.4",
        drop: "1.4",
        target: "25.3",
        lowerLabel: "Good",
      },
    },
    {
      rawScore: 52.3,
      estimate: true,
      personPresent: true,
      expectedDisplay: "52.3",
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedSymbol: ">",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedNote: ESTIMATE_NOTE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "50.6",
        drop: "1.8",
        target: "50.5",
        lowerLabel: "Warning",
      },
    },
    {
      rawScore: 77.1,
      estimate: false,
      personPresent: true,
      expectedDisplay: "77.1",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedSymbol: "!!",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedNote: null,
      expectedConfirm: "click",
      expectedDistance: {
        threshold: "75.8",
        drop: "1.4",
        target: "75.7",
        lowerLabel: "Slow down",
      },
    },
  ];

  for (const c of cases) {
    assertAllThreeAgree({
      input: {
        items: [toolForRawScore(c.rawScore)],
        totalContext: TOTAL_CONTEXT,
      },
      options: { estimate: c.estimate, personPresent: c.personPresent },
      ...c,
    });
  }
});

test("half-up crossings around fractional thresholds agree across all three representations", () => {
  const cases = [
    // Warning boundary 25.4: 25.34 -> 25.3 (Good), 25.35 -> 25.4 (Warning)
    {
      rawScore: 25.34,
      expectedDisplay: "25.3",
      expectedLevel: "good",
      expectedLabel: "Good",
      expectedSymbol: "+",
      expectedMessage: null,
      expectedConfirm: "none",
      expectedDistance: null,
    },
    {
      rawScore: 25.35,
      expectedDisplay: "25.4",
      expectedLevel: "warning",
      expectedLabel: "Warning",
      expectedSymbol: "!",
      expectedMessage: WARNING_SENTENCE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "25.4",
        drop: "0.1",
        target: "25.3",
        lowerLabel: "Good",
      },
    },
    // Slow down boundary 50.6: 50.54 -> 50.5 (Warning), 50.55 -> 50.6 (Slow down)
    {
      rawScore: 50.54,
      expectedDisplay: "50.5",
      expectedLevel: "warning",
      expectedLabel: "Warning",
      expectedSymbol: "!",
      expectedMessage: WARNING_SENTENCE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "25.4",
        drop: "25.2",
        target: "25.3",
        lowerLabel: "Good",
      },
    },
    {
      rawScore: 50.55,
      expectedDisplay: "50.6",
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedSymbol: ">",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "50.6",
        drop: "0.1",
        target: "50.5",
        lowerLabel: "Warning",
      },
    },
    // Strong warning boundary 75.8: 75.74 -> 75.7 (Slow down), 75.75 -> 75.8 (Strong warning)
    {
      rawScore: 75.74,
      expectedDisplay: "75.7",
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedSymbol: ">",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "50.6",
        drop: "25.2",
        target: "50.5",
        lowerLabel: "Warning",
      },
    },
    {
      rawScore: 75.75,
      expectedDisplay: "75.8",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedSymbol: "!!",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedConfirm: "click",
      expectedDistance: {
        threshold: "75.8",
        drop: "0.1",
        target: "75.7",
        lowerLabel: "Slow down",
      },
    },
  ];

  for (const c of cases) {
    assertAllThreeAgree({
      input: {
        items: [toolForRawScore(c.rawScore)],
        totalContext: TOTAL_CONTEXT,
      },
      options: { estimate: true, personPresent: true },
      expectedNote: ESTIMATE_NOTE,
      ...c,
    });
  }
});

test("only a displayed score above the limit can say it was exceeded", () => {
  for (const [rawScore, expectedDisplay, drop] of [
    [25.44, "25.4", "0.1"],
    [25.45, "25.5", "0.2"],
  ]) {
    const tool = toolForRawScore(rawScore);
    const score = assertAllThreeAgree({
      input: { items: [tool], totalContext: TOTAL_CONTEXT },
      options: { estimate: false, personPresent: true },
      expectedDisplay,
      expectedLevel: "warning",
      expectedLabel: "Warning",
      expectedSymbol: "!",
      expectedMessage: WARNING_SENTENCE,
      expectedNote: null,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "25.4",
        drop,
        target: "25.3",
        lowerLabel: "Good",
      },
    });
    assert.equal(score.itemCount, 1);
    assert.equal(score.tokensUsed, tool.tokens);
  }
});

test("whole-number displays without trailing zeros agree with fractional thresholds", () => {
  const cases = [
    // Half-up rounding to whole number 26
    {
      rawScore: 25.95,
      expectedDisplay: "26",
      expectedLevel: "warning",
      expectedLabel: "Warning",
      expectedSymbol: "!",
      expectedMessage: WARNING_SENTENCE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "25.4",
        drop: "0.7",
        target: "25.3",
        lowerLabel: "Good",
      },
    },
    // Half-up rounding to whole number 51
    {
      rawScore: 50.95,
      expectedDisplay: "51",
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedSymbol: ">",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedConfirm: "none",
      expectedDistance: {
        threshold: "50.6",
        drop: "0.5",
        target: "50.5",
        lowerLabel: "Warning",
      },
    },
    // Exact whole number 76
    {
      rawScore: 76,
      expectedDisplay: "76",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedSymbol: "!!",
      expectedMessage: SLOW_DOWN_SENTENCE,
      expectedConfirm: "click",
      expectedDistance: {
        threshold: "75.8",
        drop: "0.3",
        target: "75.7",
        lowerLabel: "Slow down",
      },
    },
  ];

  for (const c of cases) {
    assertAllThreeAgree({
      input: {
        items: [toolForRawScore(c.rawScore)],
        totalContext: TOTAL_CONTEXT,
      },
      options: { estimate: false, personPresent: true },
      expectedNote: null,
      ...c,
    });
  }
});

test("resident and new items each count once at a fractional warning boundary", () => {
  // With two items and 97,400 tokens the raw score is 25.35.
  const score = assertAllThreeAgree({
    input: {
      items: [
        { kind: "skill", tokens: 40_000, loaded: true, resident: true },
        { kind: "tool", tokens: 57_400, loaded: true },
      ],
      freeContext: 960_000,
    },
    options: { estimate: false, personPresent: true },
    expectedDisplay: "25.4",
    expectedLevel: "warning",
    expectedLabel: "Warning",
    expectedSymbol: "!",
    expectedMessage: WARNING_SENTENCE,
    expectedNote: null,
    expectedConfirm: "none",
    expectedDistance: {
      threshold: "25.4",
      drop: "0.1",
      target: "25.3",
      lowerLabel: "Good",
    },
  });
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 97_400);
  assert.equal(score.contextCapacity, TOTAL_CONTEXT);
});

test("strong warning with nobody present stays in waiting confirmation across all representations", () => {
  assertAllThreeAgree({
    input: { items: [toolForRawScore(75.75)], totalContext: TOTAL_CONTEXT },
    options: { estimate: true, personPresent: false },
    expectedDisplay: "75.8",
    expectedLevel: "strong-warning",
    expectedLabel: "Strong warning",
    expectedSymbol: "!!",
    expectedMessage: SLOW_DOWN_SENTENCE,
    expectedNote: ESTIMATE_NOTE,
    expectedConfirm: "waiting",
    expectedDistance: {
      threshold: "75.8",
      drop: "0.1",
      target: "75.7",
      lowerLabel: "Slow down",
    },
  });
});

test("returning to unknown context clears slow-down text and boundary claims across all representations", () => {
  assertAllThreeAgree({
    input: { items: [toolForRawScore(77.1)], totalContext: TOTAL_CONTEXT },
    options: { estimate: false, personPresent: false },
    expectedDisplay: "77.1",
    expectedLevel: "strong-warning",
    expectedLabel: "Strong warning",
    expectedSymbol: "!!",
    expectedMessage: SLOW_DOWN_SENTENCE,
    expectedNote: null,
    expectedConfirm: "waiting",
    expectedDistance: {
      threshold: "75.8",
      drop: "1.4",
      target: "75.7",
      lowerLabel: "Slow down",
    },
  });

  assertAllThreeAgree({
    input: { items: [toolForRawScore(77.1)] },
    options: { estimate: true, personPresent: false },
    expectedDisplay: "unknown",
    expectedLevel: null,
    expectedLabel: "Unknown",
    expectedSymbol: "?",
    expectedMessage: null,
    expectedNote: `${UNKNOWN_CONTEXT_NOTE} ${ESTIMATE_NOTE}`,
    expectedConfirm: "none",
    expectedDistance: null,
  });
});
