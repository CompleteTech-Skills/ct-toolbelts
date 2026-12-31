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
import { el } from "../packages/picker/src/picker-view.ts";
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

function isHtmlHidden(node) {
  return Object.hasOwn(node.attrs, "hidden");
}

function isHiddenFromAssistiveTechnology(node) {
  return (
    isHtmlHidden(node) ||
    String(node.attrs["aria-hidden"]).trim().toLowerCase() === "true"
  );
}

// Keep inline fragments together, but separate blocks and line breaks at any depth.
const INLINE_TAGS = new Set([
  "a",
  "b",
  "code",
  "em",
  "i",
  "label",
  "small",
  "span",
  "strong",
]);

function readReview(body, isHidden) {
  function textOf(node) {
    if (typeof node === "string") return node;
    if (isHidden(node) || node.tag.toLowerCase() === "input") return "";
    const text = node.children.map(textOf).join("");
    return INLINE_TAGS.has(node.tag.toLowerCase()) ? text : ` ${text} `;
  }

  function* visibleElements(nodes, ancestors = []) {
    for (const node of nodes) {
      if (typeof node === "string" || isHidden(node)) continue;
      yield { node, ancestors };
      yield* visibleElements(node.children, [...ancestors, node]);
    }
  }

  const elements = [...visibleElements(body)];
  return {
    definitions: definitionPairs(elements, textOf, isHidden),
    actions: actionsInView(elements, textOf),
    text: body.map(textOf).join("").replace(/\s+/g, " ").trim(),
  };
}

function definitionPairs(elements, textOf, isHidden) {
  const pairs = new Map();
  for (const { node } of elements) {
    if (node.tag !== "dl") continue;
    const entries = node.children.filter((child) => typeof child !== "string");
    for (let i = 0; i + 1 < entries.length; i += 2) {
      const term = entries[i];
      const value = entries[i + 1];
      if (
        term.tag === "dt" &&
        value.tag === "dd" &&
        !isHidden(term) &&
        !isHidden(value)
      ) {
        pairs.set(textOf(term).trim(), textOf(value).trim());
      }
    }
  }
  return pairs;
}

function isDisabled({ attrs }) {
  return (
    Object.hasOwn(attrs, "disabled") ||
    Object.hasOwn(attrs, "inert") ||
    String(attrs["aria-disabled"]).trim().toLowerCase() === "true"
  );
}

function actionsInView(elements, textOf) {
  const unpairedForms = new Set();
  const actions = [];
  for (const { node, ancestors } of elements) {
    if (node.tag === "form") unpairedForms.add(node);
    const type = String(node.attrs.type ?? "").toLowerCase();
    if (node.tag === "input" && (type === "submit" || type === "image")) {
      assert.fail("Review actions must use labelled submit buttons");
    }
    if (node.tag !== "button") continue;
    assert.equal(type, "submit");
    const form = ancestors.findLast((parent) => parent.tag === "form");
    assert.ok(
      unpairedForms.delete(form),
      "Each review button needs its own action form",
    );
    const fields = form.children.filter(
      (child) =>
        child.tag === "input" &&
        child.attrs.type === "hidden" &&
        child.attrs.name === "action",
    );
    assert.equal(fields.length, 1, "Expected one action in the button's form");
    const action = fields[0].attrs.value;
    assert.ok(
      ![...ancestors, node, fields[0]].some(isDisabled),
      `${action} must be enabled`,
    );
    for (const control of [node, fields[0]]) {
      if (Object.hasOwn(control.attrs, "form")) {
        assert.equal(
          control.attrs.form,
          form.attrs.id,
          "Mismatched form owner",
        );
      }
    }
    actions.push([action, textOf(node).trim()]);
  }
  assert.equal(
    unpairedForms.size,
    0,
    "Every action form needs a visible submit button",
  );
  return actions;
}

const CONFIRM = [CONFIRM_LOAD_WARNING_ACTION, "Confirm proposed load"];
const BACK = [RETURN_TO_SELECTION_ACTION, "Return to item selection"];
const REVIEW_STATES = {
  click: {
    actions: [CONFIRM, BACK],
    prompt:
      "Choose whether to confirm this proposed load or return to item selection.",
    announcement: "Confirmation required.",
  },
  waiting: {
    actions: [],
    prompt:
      "Waiting for a person to be present. No confirmation is available while nobody is present.",
    announcement: "Waiting for a person to be present.",
  },
  none: {
    actions: [BACK],
    prompt: "",
    announcement: "No confirmation required.",
  },
};

function visibleStatus(actions, visibleText) {
  const status =
    actions.length === 0 ? "waiting" : actions.length === 1 ? "none" : "click";
  const { actions: expectedActions, prompt } = REVIEW_STATES[status];
  assert.deepEqual(actions, expectedActions);
  if (prompt)
    assert.ok(
      visibleText.includes(prompt),
      `Expected visible prompt: ${prompt}`,
    );

  // Only the expected prompt and button labels may instruct the person to confirm or wait.
  let remaining = visibleText.replace(prompt, " ");
  for (const [, label] of actions) remaining = remaining.replace(label, " ");
  assert.doesNotMatch(remaining, /\b(?:confirm\w*|wait\w*)\b/i);
  return status;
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

function assertReviewContent(view, expected, isHidden) {
  const { definitions, actions, text } = readReview(view.body, isHidden);
  assert.equal(definitions.get("Score"), expected.display);
  assert.equal(
    definitions.get("Level"),
    `${expected.symbol} ${expected.label}`,
  );

  assert.ok(
    text.includes(SLOW_DOWN_MESSAGE),
    `expected slowdown wording in visible text: ${text}`,
  );

  const status = visibleStatus(actions, text);
  assert.equal(status, expected.confirm);
  assert.equal(
    view.announcement,
    `Score ${definitions.get("Score")}, ${definitions.get("Level")}. ${SLOW_DOWN_MESSAGE} ${REVIEW_STATES[status].announcement}`,
  );
}

function assertViewMatchesWarning(snapshot, expected) {
  const { warning, view } = snapshot;

  assert.equal(warning.score, expected.display);
  assert.equal(warning.level, expected.level);
  assert.equal(warning.label, expected.label);
  assert.equal(warning.symbol, expected.symbol);
  assert.equal(warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(warning.confirm, expected.confirm);

  // aria-hidden text still appears on screen. Check both readings against the announcement.
  assertReviewContent(view, expected, isHtmlHidden);
  assertReviewContent(view, expected, isHiddenFromAssistiveTechnology);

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

function raisedThresholdReview() {
  const score = scoreWithSettings(
    makeLoadInput(29_780),
    THRESHOLD_RAISED_SETTINGS,
  );
  const snapshot = createWarningConfirmationReview({
    proposal: makeProposal("raised-score-review"),
    score,
    options: { estimate: false, personPresent: true },
  });
  const expected = {
    score,
    personPresent: true,
    display: "75",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    confirm: "none",
  };
  return { snapshot: structuredClone(snapshot), expected };
}

function scoreValue(snapshot) {
  const list = snapshot.view.body.find((node) => node.tag === "dl");
  return list.children.find((node) => node.tag === "dd");
}

test("the visible score includes aria-hidden digits and excludes HTML-hidden text", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const score = scoreValue(snapshot);
  score.children = [
    "7",
    el("strong", {}, "5"),
    el("span", { hidden: true }, ".0"),
  ];
  assertViewMatchesWarning(snapshot, expected);

  score.children.push(el("span", { "aria-hidden": "true" }, ".0"));
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: "75.0",
    expected: "75",
  });
});

test("a visually correct score must also expose every digit to assistive technology", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const score = scoreValue(snapshot);
  score.children = ["7", el("span", { "aria-hidden": "true" }, "5")];
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: "7",
    expected: "75",
  });
});

test("a nested instruction after a heading cannot contradict a return-only review", () => {
  const { snapshot, expected } = raisedThresholdReview();
  snapshot.view.body.push(
    el(
      "section",
      {},
      el("h3", {}, "Next step"),
      el("p", {}, "Con", el("em", {}, "firmation"), " required."),
    ),
  );
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    operator: "doesNotMatch",
  });
});

test("collision sequence around 75 presents identical strong warnings under defaults and control stays 74.9", async (t) => {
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
      const isStrong = step.expectedLevel === "strong-warning";
      const confirm = isStrong ? (personPresent ? "click" : "waiting") : "none";
      const presence = personPresent ? "present" : "absent";
      await t.test(
        `${step.name}, person ${presence}, confirmation ${confirm}`,
        () => {
          const snapshot = createWarningConfirmationReview({
            proposal: makeProposal(`default-${step.tokens}-${personPresent}`),
            score: settingsScoreResult,
            options: { estimate: false, personPresent },
          });

          assertViewMatchesWarning(snapshot, {
            score: settingsScoreResult,
            personPresent,
            display: step.expectedDefaultDisplay,
            level: step.expectedLevel,
            label: step.expectedLabel,
            symbol: step.expectedSymbol,
            confirm,
          });
        },
      );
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
      });
    }
  }
});
