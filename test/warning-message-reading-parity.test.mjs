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

function tokensForRawScore(rawScore) {
  // With 1 loaded item, totalContext = 1,000,000, multiplier = 5:
  // rawScore = (1 + 5 * tokens / 1_000_000 * 100) / 2 = (1 + tokens / 2000) / 2
  const tokens = Math.round((2 * rawScore - 1) * 2000);
  assert.equal((1 + tokens / 2000) / 2, rawScore);
  return tokens;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join(" ");
}

function assertAllThreeAgree({
  score,
  options,
  settings,
  expectedDisplay,
  expectedLevel,
  expectedLabel,
  expectedSymbol,
  expectedMessage,
  expectedNote,
  expectedConfirm,
  expectedDistance,
}) {
  const settingsSnapshot = structuredClone(settings);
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

  // 1. Loaded items view warning section
  const view = loadedItemsView({
    loaded: [{ id: "tool-a", kind: "tool", name: "Tool A", tokens: 100 }],
    staying: [],
    warning,
  });
  const loadedWarningText = textOf(view.body[0]);

  // 2. Plain warning text
  const plainText = scoreWarningText(warning);

  // 3. Distance explanation (section and spokenText)
  const distance = describeWarningLevelDistance(score, options, settings);
  const distanceSectionText = textOf(distance.section);
  const distanceSpokenText = distance.spokenText;

  // Settings must not be mutated
  assert.deepEqual(settings, settingsSnapshot);
  assert.deepEqual(distance.warning, warning);

  const representations = [
    ["loaded items", loadedWarningText],
    ["plain warning text", plainText],
    ["distance section", distanceSectionText],
    ["distance spoken text", distanceSpokenText],
  ];

  for (const [name, text] of representations) {
    assert.ok(
      text.includes(expectedDisplay),
      `${name} missing numeric display "${expectedDisplay}": ${text}`,
    );
    assert.ok(
      text.includes(expectedLabel),
      `${name} missing level label "${expectedLabel}": ${text}`,
    );
    if (expectedMessage !== null) {
      assert.ok(
        text.includes(expectedMessage),
        `${name} missing message "${expectedMessage}": ${text}`,
      );
    } else {
      assert.ok(
        !text.includes(SLOW_DOWN_SENTENCE),
        `${name} unexpectedly included slow-down sentence: ${text}`,
      );
      assert.ok(
        !text.includes(WARNING_SENTENCE),
        `${name} unexpectedly included warning sentence: ${text}`,
      );
    }
    if (expectedNote !== null) {
      assert.ok(
        text.includes(expectedNote),
        `${name} missing note "${expectedNote}": ${text}`,
      );
    } else {
      assert.ok(
        !text.includes("Estimate:"),
        `${name} unexpectedly included estimate note: ${text}`,
      );
    }
  }

  // Distance explanation checks
  if (expectedDistance === null) {
    assert.doesNotMatch(
      distanceSectionText,
      /limit just reached|fall by|stays at/,
    );
    assert.doesNotMatch(
      distanceSpokenText,
      /limit just reached|fall by|stays at/,
    );
  } else {
    const { threshold, drop, target, lowerLabel } = expectedDistance;
    const reachedLine = `${expectedLabel} limit just reached: ${threshold}.`;
    const dropLine = `The score must fall by ${drop} to ${target} to enter ${lowerLabel}.`;
    const boundaryLine = `At exactly ${threshold}, the score stays at ${expectedLabel}.`;
    for (const [name, text] of [
      ["distance section", distanceSectionText],
      ["distance spoken text", distanceSpokenText],
    ]) {
      assert.ok(
        text.includes(reachedLine),
        `${name} missing "${reachedLine}": ${text}`,
      );
      assert.ok(
        text.includes(dropLine),
        `${name} missing "${dropLine}": ${text}`,
      );
      assert.ok(
        text.includes(boundaryLine),
        `${name} missing "${boundaryLine}": ${text}`,
      );
      // Never suggest landing exactly on the threshold enters the lower level
      assert.ok(
        !text.includes(`to ${threshold} to enter ${lowerLabel}`),
        `${name} wrongly suggests landing on ${threshold} enters ${lowerLabel}: ${text}`,
      );
    }
  }

  // Confirmation text and mayLoad behavior remain unchanged
  if (expectedConfirm === "click") {
    assert.equal(mayLoad(warning, false), false);
    assert.equal(mayLoad(warning, true), true);
    assert.ok(
      distanceSectionText.includes("A confirmation click is required."),
    );
    assert.ok(distanceSpokenText.includes("A confirmation click is required."));
  } else if (expectedConfirm === "waiting") {
    assert.equal(mayLoad(warning, false), false);
    assert.equal(mayLoad(warning, true), false);
    assert.ok(distanceSectionText.includes("Waiting for a person to confirm."));
    assert.ok(distanceSpokenText.includes("Waiting for a person to confirm."));
  } else {
    assert.equal(mayLoad(warning, false), true);
    assert.equal(mayLoad(warning, true), true);
    assert.doesNotMatch(
      distanceSectionText,
      /confirmation click is required|Waiting for a person to confirm/,
    );
    assert.doesNotMatch(
      distanceSpokenText,
      /confirmation click is required|Waiting for a person to confirm/,
    );
  }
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
    const score = scoreWithSettings(
      {
        items: [
          {
            kind: "tool",
            tokens: tokensForRawScore(c.rawScore),
            loaded: true,
          },
        ],
        totalContext: TOTAL_CONTEXT,
      },
      FRACTIONAL_SETTINGS,
    );
    assertAllThreeAgree({
      score,
      options: { estimate: c.estimate, personPresent: c.personPresent },
      settings: FRACTIONAL_SETTINGS,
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
    const score = scoreWithSettings(
      {
        items: [
          {
            kind: "tool",
            tokens: tokensForRawScore(c.rawScore),
            loaded: true,
          },
        ],
        totalContext: TOTAL_CONTEXT,
      },
      FRACTIONAL_SETTINGS,
    );
    assertAllThreeAgree({
      score,
      options: { estimate: true, personPresent: true },
      settings: FRACTIONAL_SETTINGS,
      expectedNote: ESTIMATE_NOTE,
      ...c,
    });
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
    const score = scoreWithSettings(
      {
        items: [
          {
            kind: "tool",
            tokens: tokensForRawScore(c.rawScore),
            loaded: true,
          },
        ],
        totalContext: TOTAL_CONTEXT,
      },
      FRACTIONAL_SETTINGS,
    );
    assert.ok(
      !score.display.includes("."),
      `expected whole display: ${score.display}`,
    );
    assertAllThreeAgree({
      score,
      options: { estimate: false, personPresent: true },
      settings: FRACTIONAL_SETTINGS,
      expectedNote: null,
      ...c,
    });
  }
});

test("strong warning with nobody present stays in waiting confirmation across all representations", () => {
  const score = scoreWithSettings(
    {
      items: [
        {
          kind: "tool",
          tokens: tokensForRawScore(75.75),
          loaded: true,
        },
      ],
      totalContext: TOTAL_CONTEXT,
    },
    FRACTIONAL_SETTINGS,
  );
  assertAllThreeAgree({
    score,
    options: { estimate: true, personPresent: false },
    settings: FRACTIONAL_SETTINGS,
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
  const warningScore = scoreWithSettings(
    {
      items: [
        {
          kind: "tool",
          tokens: tokensForRawScore(77.1),
          loaded: true,
        },
      ],
      totalContext: TOTAL_CONTEXT,
    },
    FRACTIONAL_SETTINGS,
  );
  assertAllThreeAgree({
    score: warningScore,
    options: { estimate: false, personPresent: false },
    settings: FRACTIONAL_SETTINGS,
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

  const unknownScore = scoreWithSettings(
    {
      items: [
        {
          kind: "tool",
          tokens: tokensForRawScore(77.1),
          loaded: true,
        },
      ],
    },
    FRACTIONAL_SETTINGS,
  );
  assertAllThreeAgree({
    score: unknownScore,
    options: { estimate: true, personPresent: false },
    settings: FRACTIONAL_SETTINGS,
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
