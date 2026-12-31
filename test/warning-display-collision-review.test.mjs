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
    Object.hasOwn(node.attrs, "inert") ||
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
  function textOf(node, outsideOnly = false) {
    if (typeof node === "string") return node;
    const tag = node.tag.toLowerCase();
    if (isHidden(node) || tag === "input") return "";
    if (outsideOnly && (tag === "p" || node.tag === "button")) return " ";
    const text = node.children
      .map((child) => textOf(child, outsideOnly))
      .join("");
    return INLINE_TAGS.has(tag) ? text : ` ${text} `;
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
    definitions: definitionPairs(elements, textOf),
    actions: actionsInView(body, elements, textOf),
    paragraphs: elements
      .filter(({ node }) => node.tag.toLowerCase() === "p")
      .map(({ node }) => textOf(node).replace(/\s+/g, " ").trim()),
    otherText: body.map((node) => textOf(node, true)).join(""),
  };
}

function definitionPairs(elements, textOf) {
  const pairs = new Map();
  const entries = elements.filter(({ node }) =>
    ["dt", "dd"].includes(node.tag.toLowerCase()),
  );
  for (let i = 0; i < entries.length; i += 2) {
    const term = entries[i];
    const value = entries[i + 1];
    assert.equal(term.node.tag.toLowerCase(), "dt");
    assert.equal(value?.node.tag.toLowerCase(), "dd");
    const list = term.ancestors.at(-1);
    assert.equal(list?.tag.toLowerCase(), "dl");
    assert.equal(value.ancestors.at(-1), list);
    const name = textOf(term.node).trim();
    assert.ok(!pairs.has(name), `Duplicate visible ${name}`);
    pairs.set(name, textOf(value.node).trim());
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

function hasLabelFor(nodes, id) {
  return nodes.some(
    (node) =>
      typeof node !== "string" &&
      ((node.tag.toLowerCase() === "label" && node.attrs.for === id) ||
        hasLabelFor(node.children, id)),
  );
}

function actionsInView(body, elements, textOf) {
  const unpairedForms = new Set();
  const actions = [];
  for (const { node, ancestors } of elements) {
    if (node.tag === "form") unpairedForms.add(node);
    const type = String(node.attrs.type ?? "").toLowerCase();
    if (node.tag === "input" && (type === "submit" || type === "image")) {
      assert.fail("Review actions must use labelled submit buttons");
    }
    // These text-only buttons derive their accessible names from their content.
    if (
      node.tag === "button" ||
      ancestors.some((parent) => parent.tag === "button")
    ) {
      for (const attribute of ["aria-label", "aria-labelledby"]) {
        assert.ok(
          !Object.hasOwn(node.attrs, attribute),
          `Review button text must not be overridden by ${attribute}`,
        );
      }
    }
    if (node.tag !== "button") continue;
    assert.ok(
      !ancestors.some((parent) => parent.tag.toLowerCase() === "label") &&
        !(node.attrs.id && hasLabelFor(body, node.attrs.id)),
      "Review button text must not be overridden by a native label",
    );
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

function visibleStatus({ actions, paragraphs, otherText }) {
  const status =
    actions.length === 0 ? "waiting" : actions.length === 1 ? "none" : "click";
  const { actions: expectedActions, prompt } = REVIEW_STATES[status];
  assert.deepEqual(actions, expectedActions);
  assert.deepEqual(
    paragraphs,
    prompt ? [SLOW_DOWN_MESSAGE, prompt] : [SLOW_DOWN_MESSAGE],
  );

  // Instructions outside the checked paragraphs and buttons must not contradict them.
  assert.doesNotMatch(otherText, /\b(?:confirm\w*|wait\w*)\b/i);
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
  const reading = readReview(view.body, isHidden);
  const { definitions } = reading;
  assert.equal(definitions.get("Score"), expected.display);
  assert.equal(
    definitions.get("Level"),
    `${expected.symbol} ${expected.label}`,
  );

  const status = visibleStatus(reading);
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

  // The picker uses the title as its main heading on initial render and updates.
  assert.equal(view.title, "Load score review");

  // Inert and aria-hidden text still appears on screen. Check both readings.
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

function strongWarningReview(personPresent) {
  const score = scoreWithSettings(
    makeLoadInput(COLLISION_LOADS[0].tokens),
    DEFAULT_SCORE_SETTINGS,
  );
  const snapshot = createWarningConfirmationReview({
    proposal: makeProposal("strong-score-review"),
    score,
    options: { estimate: false, personPresent },
  });
  const expected = {
    score,
    personPresent,
    display: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    confirm: personPresent ? "click" : "waiting",
  };
  return { snapshot: structuredClone(snapshot), expected };
}

for (const [term, wrongValue] of [
  ["Level", "> Slow down"],
  ["Score", "74.9"],
]) {
  test(`a conflicting ${term} before the announced value cannot be overwritten`, () => {
    const { snapshot, expected } = strongWarningReview(false);
    const list = snapshot.view.body.find((node) => node.tag === "dl");
    const attrs = { hidden: true };
    list.children.unshift(el("dt", attrs, term), el("dd", attrs, wrongValue));
    assertViewMatchesWarning(snapshot, expected);

    delete attrs.hidden;
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      message: `Duplicate visible ${term}`,
    });
  });
}

for (const personPresent of [false, true]) {
  const status = personPresent ? "click" : "waiting";
  test(`the complete ${status} prompt must agree with the announcement`, () => {
    const { snapshot, expected } = strongWarningReview(personPresent);
    const prompt = REVIEW_STATES[status].prompt;
    const paragraph = snapshot.view.body.findLast((node) => node.tag === "p");
    const [first, ...rest] = prompt.split(" ");
    paragraph.children = [el("strong", {}, first), "  ", rest.join(" ")];
    assertViewMatchesWarning(snapshot, expected);

    paragraph.children.unshift(
      personPresent ? el("span", { "aria-hidden": "true" }, "Not ") : "Not ",
    );
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      actual: [SLOW_DOWN_MESSAGE, `Not ${prompt}`],
      expected: [SLOW_DOWN_MESSAGE, prompt],
    });
  });
}

test("the main heading cannot require confirmation on a return-only review", () => {
  const { snapshot, expected } = raisedThresholdReview();
  snapshot.view.title = "Confirmation required.";
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: "Confirmation required.",
    expected: "Load score review",
  });
});

test("the slowdown paragraph cannot negate the announced wording", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const paragraph = snapshot.view.body.find((node) => node.tag === "p");
  paragraph.children.unshift("Not ");
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: [`Not ${SLOW_DOWN_MESSAGE}`],
    expected: [SLOW_DOWN_MESSAGE],
  });
});

function scoreValue(snapshot) {
  const list = snapshot.view.body.find((node) => node.tag === "dl");
  return list.children.find((node) => node.tag === "dd");
}

for (const [attribute, value] of [
  ["aria-hidden", "true"],
  ["inert", true],
]) {
  test(`the visible score includes ${attribute} digits and excludes HTML-hidden text`, () => {
    const { snapshot, expected } = raisedThresholdReview();
    const score = scoreValue(snapshot);
    score.children = [
      "7",
      el("strong", {}, "5"),
      el("span", { hidden: true }, ".0"),
    ];
    assertViewMatchesWarning(snapshot, expected);

    score.children.push(el("span", { [attribute]: value }, ".0"));
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      actual: "75.0",
      expected: "75",
    });
  });

  test(`${attribute} cannot hide a score digit from assistive technology`, () => {
    const { snapshot, expected } = raisedThresholdReview();
    const score = scoreValue(snapshot);
    score.children = ["7", el("span", { [attribute]: value }, "5")];
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      actual: "7",
      expected: "75",
    });
  });
}

for (const attribute of ["aria-label", "aria-labelledby"]) {
  test(`${attribute} cannot give the confirm button the return button's name`, () => {
    const { snapshot, expected } = strongWarningReview(true);
    const [confirm, back] = snapshot.view.body
      .filter((node) => node.tag === "form")
      .map((form) => form.children.find((child) => child.tag === "button"));
    back.attrs.id = "return-action";
    confirm.attrs[attribute] =
      attribute === "aria-label" ? BACK[1] : back.attrs.id;
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      message: `Review button text must not be overridden by ${attribute}`,
    });
  });
}

test("a label linked by ID cannot give Confirm the return button's name", () => {
  const { snapshot, expected } = strongWarningReview(true);
  const form = snapshot.view.body.find((node) => node.tag === "form");
  const confirm = form.children.find((child) => child.tag === "button");
  confirm.attrs.id = "confirm-choice";
  assertViewMatchesWarning(snapshot, expected);

  // A label can target a button from outside its form, even after the button.
  snapshot.view.body.push(el("label", { for: confirm.attrs.id }, BACK[1]));
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    message: "Review button text must not be overridden by a native label",
  });
});

test("a wrapping label cannot rename the return button", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const form = snapshot.view.body.find((node) => node.tag === "form");
  const index = form.children.findIndex((child) => child.tag === "button");
  form.children[index] = el(
    "label",
    {},
    "Continue",
    el("span", {}, form.children[index]),
  );
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    message: "Review button text must not be overridden by a native label",
  });
});

test("an inline label cannot change the return button's accessible name", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const form = snapshot.view.body.find((node) => node.tag === "form");
  const back = form.children.find((child) => child.tag === "button");
  back.children = [
    el("span", { role: "img", "aria-label": CONFIRM[1] }, BACK[1]),
  ];
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    message: "Review button text must not be overridden by aria-label",
  });
});

for (const tag of ["p", "div"]) {
  test(`a nested ${tag} after a heading cannot contradict a return-only review`, () => {
    const { snapshot, expected } = raisedThresholdReview();
    snapshot.view.body.push(
      el(
        "section",
        {},
        el("h3", {}, "Next step"),
        el(tag, {}, "Con", el("em", {}, "firmation"), " required."),
      ),
    );
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      operator: tag === "p" ? "deepStrictEqual" : "doesNotMatch",
    });
  });
}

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
