import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
} from "../packages/picker/src/warning-confirmation-review.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const THRESHOLD_RAISED_SETTINGS = Object.freeze({
  warning: 25,
  slowDown: 50,
  strongWarning: 80,
  multiplier: 5,
});

const LOWER_MULTIPLIER_SETTINGS = Object.freeze({
  warning: 25,
  slowDown: 50,
  strongWarning: 75,
  multiplier: 4,
});

const COLLISION_LOADS = [
  {
    name: "below 75 rounding up to 75",
    tokens: 29_780,
    expectedDefaultRaw: 74.95,
    expectedDefaultDisplay: "75",
    expectedDefaultLevel: "strong-warning",
    expectedLoweredRaw: 60.06,
    expectedLoweredDisplay: "60.1",
  },
  {
    name: "just above 75 rounding down to 75",
    tokens: 29_816,
    expectedDefaultRaw: 75.04,
    expectedDefaultDisplay: "75",
    expectedDefaultLevel: "strong-warning",
    expectedLoweredRaw: 60.132,
    expectedLoweredDisplay: "60.1",
  },
];

const CONTROL_LOAD = {
  name: "control showing 74.9",
  tokens: 29_776,
  expectedDefaultRaw: 74.94,
  expectedDefaultDisplay: "74.9",
  expectedDefaultLevel: "slow-down",
  expectedLoweredRaw: 60.052,
  expectedLoweredDisplay: "60.1",
};

function makeLoadInput(tokens) {
  return {
    items: [{ kind: "tool", tokens, loaded: true }],
    totalContext: 100_000,
  };
}

function makeProposal(id) {
  return {
    proposalId: id,
    items: [
      { id: "tool-1", kind: "tool", name: "Sample Tool", version: "1.0.0" },
    ],
  };
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join(" ");
}

function findAll(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) findAll(child, predicate, out);
  return out;
}

function definitionPairs(view) {
  const pairs = new Map();
  for (const node of view.body) {
    for (const dl of findAll(node, (entry) => entry.tag === "dl")) {
      const entries = dl.children.filter((child) => typeof child !== "string");
      for (let i = 0; i + 1 < entries.length; i += 2) {
        if (entries[i].tag === "dt" && entries[i + 1].tag === "dd") {
          pairs.set(textOf(entries[i]).trim(), textOf(entries[i + 1]).trim());
        }
      }
    }
  }
  return pairs;
}

function actionsInView(view) {
  const actions = [];
  for (const node of view.body) {
    for (const form of findAll(node, (entry) => entry.tag === "form")) {
      for (const child of form.children) {
        if (
          typeof child !== "string" &&
          child.tag === "input" &&
          child.attrs.type === "hidden" &&
          child.attrs.name === "action"
        ) {
          actions.push(child.attrs.value);
        }
      }
    }
  }
  return actions;
}

function assertRawClose(actual, expected, label) {
  assert.ok(
    actual !== null && Math.abs(actual - expected) < 1e-9,
    `${label}: expected rawScore near ${expected}, got ${actual}`,
  );
}

function assertExactRawComparison(input, relation) {
  const exact = exactLoadScoreRaw(input);
  assert.ok(exact !== null, "expected exact raw score fraction");
  const diff = exact.numerator - 75n * exact.denominator;
  if (relation === "below") {
    assert.ok(diff < 0n, `expected exact raw score below 75`);
  } else if (relation === "above") {
    assert.ok(diff > 0n, `expected exact raw score above 75`);
  }
}

function assertViewMatchesWarning(snapshot, expected) {
  const { warning, view } = snapshot;

  assert.equal(warning.score, expected.display);
  assert.equal(warning.level, expected.level);
  assert.equal(warning.label, expected.label);
  assert.equal(warning.symbol, expected.symbol);
  assert.equal(warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(warning.confirm, expected.confirm);

  const definitions = definitionPairs(view);
  assert.equal(definitions.get("Score"), expected.display);
  assert.equal(
    definitions.get("Level"),
    `${expected.symbol} ${expected.label}`,
  );

  const visibleText = view.body.map(textOf).join(" ").replace(/\s+/g, " ");
  assert.ok(
    visibleText.includes(SLOW_DOWN_MESSAGE),
    `expected slowdown wording in visible text: ${visibleText}`,
  );

  const actions = actionsInView(view);
  assert.deepEqual(actions, expected.actions);

  const expectedStatusAnnouncement =
    expected.confirm === "click"
      ? "Confirmation required."
      : expected.confirm === "waiting"
        ? "Waiting for a person to be present."
        : "No confirmation required.";

  if (expected.confirm === "waiting") {
    assert.ok(
      visibleText.includes(
        "Waiting for a person to be present. No confirmation is available while nobody is present.",
      ),
      `expected waiting copy in visible text: ${visibleText}`,
    );
  }

  // Cross-check announcement text against the visible score, level, message, and status.
  assert.equal(
    view.announcement,
    `Score ${definitions.get("Score")}, ${definitions.get("Level")}. ${SLOW_DOWN_MESSAGE} ${expectedStatusAnnouncement}`,
  );
  assert.ok(
    view.announcement.includes(expected.display),
    "announcement should include displayed score",
  );
  assert.ok(
    view.announcement.includes(`${expected.symbol} ${expected.label}`),
    "announcement should include non-colour level symbol and label",
  );
  assert.ok(
    view.announcement.includes(SLOW_DOWN_MESSAGE),
    "announcement should include slowdown message",
  );

  // Also cross-check describeScore / scoreWarningText consistency.
  const directWarning = describeScore(expected.score, {
    estimate: false,
    personPresent: expected.personPresent,
  });
  assert.deepEqual(warning, directWarning);
  assert.equal(
    scoreWarningText(directWarning),
    `${expected.display} ${expected.label} ${SLOW_DOWN_MESSAGE}`,
  );

  assert.deepEqual(accessibilityProblems(view), []);
}

test("collision sequence around 75 presents identical strong warnings under defaults and control stays 74.9", () => {
  const below = makeLoadInput(COLLISION_LOADS[0].tokens);
  const above = makeLoadInput(COLLISION_LOADS[1].tokens);
  const control = makeLoadInput(CONTROL_LOAD.tokens);

  assertExactRawComparison(below, "below");
  assertExactRawComparison(above, "above");
  assertExactRawComparison(control, "below");

  const defaultSequence = [
    ...COLLISION_LOADS.map((entry) => ({
      ...entry,
      input: makeLoadInput(entry.tokens),
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedSymbol: "!!",
    })),
    {
      ...CONTROL_LOAD,
      input: control,
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedSymbol: ">",
    },
  ];

  // Confirm raw calculateLoadScore matches scoreWithSettings under default settings.
  for (const step of defaultSequence) {
    const rawScoreResult = calculateLoadScore(step.input);
    const settingsScoreResult = scoreWithSettings(
      step.input,
      DEFAULT_SCORE_SETTINGS,
    );
    assert.deepEqual(settingsScoreResult, rawScoreResult);
    assertRawClose(
      settingsScoreResult.rawScore,
      step.expectedDefaultRaw,
      step.name,
    );

    for (const personPresent of [true, false]) {
      const snapshot = createWarningConfirmationReview({
        proposal: makeProposal(`default-${step.tokens}-${personPresent}`),
        score: settingsScoreResult,
        options: { estimate: false, personPresent },
      });

      const isStrong = step.expectedLevel === "strong-warning";
      const confirm = isStrong ? (personPresent ? "click" : "waiting") : "none";
      const actions =
        confirm === "click"
          ? [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION]
          : confirm === "waiting"
            ? []
            : [RETURN_TO_SELECTION_ACTION];

      assertViewMatchesWarning(snapshot, {
        score: settingsScoreResult,
        personPresent,
        display: step.expectedDefaultDisplay,
        level: step.expectedLevel,
        label: step.expectedLabel,
        symbol: step.expectedSymbol,
        confirm,
        actions,
      });
    }
  }
});

test("raising strongWarning threshold moves colliding 75 views below confirmation for present and absent people", () => {
  for (const entry of [...COLLISION_LOADS, CONTROL_LOAD]) {
    const input = makeLoadInput(entry.tokens);
    const score = scoreWithSettings(input, THRESHOLD_RAISED_SETTINGS);

    assertRawClose(score.rawScore, entry.expectedDefaultRaw, entry.name);
    assert.equal(score.display, entry.expectedDefaultDisplay);
    assert.equal(score.level, "slow-down");

    for (const personPresent of [true, false]) {
      const snapshot = createWarningConfirmationReview({
        proposal: makeProposal(`raised-${entry.tokens}-${personPresent}`),
        score,
        options: { estimate: false, personPresent },
      });

      assertViewMatchesWarning(snapshot, {
        score,
        personPresent,
        display: entry.expectedDefaultDisplay,
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
      });
    }
  }
});

test("lowering multiplier moves displayed scores below 75 confirmation threshold for present and absent people", () => {
  for (const entry of [...COLLISION_LOADS, CONTROL_LOAD]) {
    const input = makeLoadInput(entry.tokens);
    const score = scoreWithSettings(input, LOWER_MULTIPLIER_SETTINGS);

    assertRawClose(score.rawScore, entry.expectedLoweredRaw, entry.name);
    assert.equal(score.display, entry.expectedLoweredDisplay);
    assert.equal(score.level, "slow-down");

    for (const personPresent of [true, false]) {
      const snapshot = createWarningConfirmationReview({
        proposal: makeProposal(`lowered-${entry.tokens}-${personPresent}`),
        score,
        options: { estimate: false, personPresent },
      });

      assertViewMatchesWarning(snapshot, {
        score,
        personPresent,
        display: entry.expectedLoweredDisplay,
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
      });
    }
  }
});
