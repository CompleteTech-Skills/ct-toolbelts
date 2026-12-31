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
  // The picker has not opened any popovers on initial render.
  return (
    Object.hasOwn(node.attrs, "hidden") || Object.hasOwn(node.attrs, "popover")
  );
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

function tagOf(node) {
  return node?.tag?.toLowerCase();
}

const ITEM_LABEL = "Tool: Sample Tool 1.0.0 (tool-1)";
const REVIEW_HEADINGS = [
  ["h2", "Load score review"],
  ["h3", "Proposed items (1)"],
];

function isHeading(node) {
  return (
    /^h[1-6]$/.test(tagOf(node)) ||
    String(node.attrs.role).toLowerCase().split(/\s+/).includes("heading")
  );
}

function isCheckedText(node) {
  return isHeading(node) || ["p", "button", "dt", "dd"].includes(tagOf(node));
}

function* reviewElements(nodes, ancestors = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    yield { node, ancestors };
    yield* reviewElements(node.children, [...ancestors, node]);
  }
}

function readReview(snapshot, isHidden) {
  const { body } = snapshot.view;

  function textOf(node, outsideOnly = false) {
    if (typeof node === "string") return node;
    const tag = tagOf(node);
    if (isHidden(node) || tag === "input") return "";
    if (outsideOnly && isCheckedText(node)) return " ";
    const text = node.children
      .map((child) => textOf(child, outsideOnly))
      .join("");
    return INLINE_TAGS.has(tag) ? text : ` ${text} `;
  }

  const all = [...reviewElements(body)];
  const elements = all.filter(
    ({ node, ancestors }) => !isHidden(node) && !ancestors.some(isHidden),
  );
  if (isHidden === isHiddenFromAssistiveTechnology) {
    assertTextNames(elements);
  }
  function normalizeWhitespace(text) {
    return text.replace(/\s+/g, " ").trim();
  }

  return {
    definitions: definitionPairs(elements, textOf),
    actions: actionsInView(snapshot, all, elements, textOf),
    headings: elements
      .filter(({ node }) => isHeading(node))
      .map(({ node }) => [tagOf(node), normalizeWhitespace(textOf(node))]),
    paragraphs: elements
      .filter(({ node }) => tagOf(node) === "p")
      .map(({ node }) => normalizeWhitespace(textOf(node))),
    otherText: normalizeWhitespace(
      body.map((node) => textOf(node, true)).join(""),
    ),
  };
}

function definitionPairs(elements, textOf) {
  const pairs = new Map();
  const entries = elements.filter(({ node }) =>
    ["dt", "dd"].includes(tagOf(node)),
  );
  for (let i = 0; i < entries.length; i += 2) {
    const term = entries[i];
    const value = entries[i + 1];
    assert.equal(tagOf(term.node), "dt");
    assert.equal(tagOf(value?.node), "dd");
    const list = term.ancestors.at(-1);
    assert.equal(tagOf(list), "dl");
    assert.equal(value.ancestors.at(-1), list);
    const name = textOf(term.node).trim();
    assert.ok(!pairs.has(name), `Duplicate visible ${name}`);
    pairs.set(name, textOf(value.node).trim());
  }
  return pairs;
}

function disabledControl(node, ancestors) {
  if (Object.hasOwn(node.attrs, "disabled")) return true;
  return ancestors.some((parent, index) => {
    if (
      tagOf(parent) !== "fieldset" ||
      !Object.hasOwn(parent.attrs, "disabled")
    )
      return false;
    const firstLegend = parent.children.find(
      (child) => tagOf(child) === "legend",
    );
    return !firstLegend || firstLegend !== ancestors[index + 1];
  });
}

function isInertOrAriaDisabled({ attrs }) {
  return (
    Object.hasOwn(attrs, "inert") ||
    String(attrs["aria-disabled"]).trim().toLowerCase() === "true"
  );
}

// This fixture uses text content for all accessible names.
function assertTextNames(elements) {
  for (const { node, ancestors } of elements) {
    const path = [...ancestors, node];
    const image = String(node.attrs.role)
      .toLowerCase()
      .split(/\s+/)
      .includes("img");
    const button = path.some((element) => tagOf(element) === "button");
    for (const attribute of ["aria-label", "aria-labelledby"]) {
      assert.ok(
        !Object.hasOwn(node.attrs, attribute),
        `Review ${button ? "button " : ""}text must not be overridden by ${attribute}`,
      );
    }
    assert.ok(!image, "Review text must not be replaced by an image");
  }
}

// FormData includes the clicked button and associated fields, even under
// hidden ancestors or outside the form with an explicit form attribute.
function reviewAction(snapshot, all, form, button) {
  const fields = { action: [], proposalId: [], proposalToken: [] };
  for (const { node, ancestors } of all) {
    const tag = tagOf(node);
    if (!["input", "select", "button"].includes(tag)) continue;
    const associated = Object.hasOwn(node.attrs, "form")
      ? form.attrs.id && node.attrs.form === form.attrs.id
      : ancestors.findLast((parent) => tagOf(parent) === "form") === form;
    if (!associated || disabledControl(node, ancestors)) continue;

    // Even an unnamed, visually hidden control can block native validation.
    if (node !== button) {
      assert.ok(
        tag === "input" && String(node.attrs.type).toLowerCase() === "hidden",
        "Review fields must be hidden inputs",
      );
    }
    const { name, value } = node.attrs;
    if (Object.hasOwn(fields, name)) fields[name].push(value);
  }
  for (const [name, values] of Object.entries(fields)) {
    assert.equal(
      values.length,
      1,
      `Expected one ${name} for the review button`,
    );
  }
  assert.equal(fields.proposalId[0], snapshot.proposalId);
  assert.equal(fields.proposalToken[0], snapshot.proposalToken);
  return fields.action[0];
}

function actionsInView(snapshot, all, elements, textOf) {
  const unpairedForms = new Set();
  const actions = [];
  for (const { node, ancestors } of elements) {
    const tag = tagOf(node);
    if (tag === "form") unpairedForms.add(node);
    const type = String(node.attrs.type ?? "").toLowerCase();
    if (
      (tag === "input" && type !== "hidden") ||
      tag === "select" ||
      (tag === "a" && Object.hasOwn(node.attrs, "href"))
    ) {
      assert.fail("Review actions must use labelled submit buttons");
    }
    if (tag !== "button") continue;
    assert.ok(
      !ancestors.some((parent) => tagOf(parent) === "label") &&
        !(
          node.attrs.id &&
          all.some(
            ({ node: label }) =>
              tagOf(label) === "label" && label.attrs.for === node.attrs.id,
          )
        ),
      "Review button text must not be overridden by a native label",
    );
    assert.equal(type, "submit");
    const form = ancestors.findLast((parent) => tagOf(parent) === "form");
    assert.ok(
      unpairedForms.delete(form),
      "Each review button needs its own action form",
    );
    if (Object.hasOwn(node.attrs, "form")) {
      assert.ok(
        form.attrs.id && node.attrs.form === form.attrs.id,
        "Mismatched form owner",
      );
    }
    assert.ok(
      !disabledControl(node, ancestors) &&
        ![...ancestors, node].some(isInertOrAriaDisabled),
      "Review button must be enabled",
    );
    const action = reviewAction(snapshot, all, form, node);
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

  // Only the proposed item remains after checking the rest of the review.
  assert.equal(otherText, ITEM_LABEL);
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

function assertReviewContent(snapshot, expected, isHidden) {
  const { view } = snapshot;
  const reading = readReview(snapshot, isHidden);
  assert.deepEqual(reading.headings, REVIEW_HEADINGS);
  const { definitions } = reading;
  assert.equal(definitions.get("Score"), expected.display);
  assert.equal(
    definitions.get("Level"),
    `${expected.symbol} ${expected.label}`,
  );
  assert.equal(definitions.size, 2);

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
  assertReviewContent(snapshot, expected, isHtmlHidden);
  assertReviewContent(snapshot, expected, isHiddenFromAssistiveTechnology);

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
    const list = snapshot.view.body.find((node) => tagOf(node) === "dl");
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
    const paragraph = snapshot.view.body.findLast(
      (node) => tagOf(node) === "p",
    );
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

test("the body heading cannot contradict the announced score and level", () => {
  const { snapshot, expected } = strongWarningReview(false);
  const heading = snapshot.view.body.find((node) => tagOf(node) === "h2");
  const wrongHeading = "Load score review: Score 74.9, > Slow down.";
  heading.children = [wrongHeading];
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: [["h2", wrongHeading], REVIEW_HEADINGS[1]],
    expected: REVIEW_HEADINGS,
  });
});

test("the complete body heading must be available to assistive technology", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const heading = snapshot.view.body.find((node) => tagOf(node) === "h2");
  heading.children = [
    "Load score",
    el("span", { "aria-hidden": "true" }, " review"),
  ];
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: [["h2", "Load score"], REVIEW_HEADINGS[1]],
    expected: REVIEW_HEADINGS,
  });
});

for (const [tag, attrs] of [
  ["h3", {}],
  ["div", { role: "heading", "aria-level": "3" }],
]) {
  test(`an extra ${tag} heading cannot contradict the announced score and level`, () => {
    const { snapshot, expected } = strongWarningReview(true);
    const { body } = snapshot.view;
    const index = body.findIndex((node) => tagOf(node) === "h3");
    const conflict = el(
      tag,
      { ...attrs, hidden: true },
      "Score 74.9, > Slow down.",
    );
    body.splice(index, 0, conflict);
    assertViewMatchesWarning(snapshot, expected);

    delete conflict.attrs.hidden;
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      actual: [
        REVIEW_HEADINGS[0],
        [tag, "Score 74.9, > Slow down."],
        REVIEW_HEADINGS[1],
      ],
      expected: REVIEW_HEADINGS,
    });
  });
}

test("the proposed items heading must be complete in the assistive reading", () => {
  const { snapshot, expected } = strongWarningReview(false);
  const heading = snapshot.view.body.find((node) => tagOf(node) === "h3");
  heading.children = ["Proposed items", el("span", { inert: true }, " (1)")];
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: [REVIEW_HEADINGS[0], ["h3", "Proposed items"]],
    expected: REVIEW_HEADINGS,
  });
});

test("the proposed items heading cannot announce a different warning", () => {
  const { snapshot, expected } = strongWarningReview(false);
  const heading = snapshot.view.body.find((node) => tagOf(node) === "h3");
  heading.attrs["aria-label"] = "Score 74.9, > Slow down.";
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    message: "Review text must not be overridden by aria-label",
  });
});

for (const [personPresent, message] of [
  [false, "Score 74.9, > Slow down."],
  [false, "25, ! Warning. Results may suffer with this much loaded."],
  [true, "No click required. Proceed automatically."],
]) {
  test(`a separate block cannot contradict the review with “${message}”`, () => {
    const { snapshot, expected } = strongWarningReview(personPresent);
    const block = el("div", { popover: "manual" }, message);
    snapshot.view.body.push(block);
    assertViewMatchesWarning(snapshot, expected);

    delete block.attrs.popover;
    for (const isHidden of [isHtmlHidden, isHiddenFromAssistiveTechnology]) {
      assert.throws(() => assertReviewContent(snapshot, expected, isHidden), {
        actual: `${ITEM_LABEL} ${message}`,
        expected: ITEM_LABEL,
      });
    }
  });
}

test("the complete item label must be available to assistive technology", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const list = snapshot.view.body.find((node) => tagOf(node) === "ul");
  const name = el("strong", {}, "Sample  Tool");
  list.children[0].children = ["Tool: ", name, "  1.0.0 (tool-1)"];
  assertViewMatchesWarning(snapshot, expected);

  name.attrs["aria-hidden"] = "true";
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: "Tool: 1.0.0 (tool-1)",
    expected: ITEM_LABEL,
  });
});

test("a separate block cannot give assistive technology a conflicting instruction", () => {
  const { snapshot, expected } = strongWarningReview(true);
  snapshot.view.body.push(
    el("div", { role: "group", "aria-label": "No click required." }),
  );
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    message: "Review text must not be overridden by aria-label",
  });
});

test("an extra definition cannot give a second warning", () => {
  const { snapshot, expected } = strongWarningReview(true);
  const list = snapshot.view.body.find((node) => tagOf(node) === "dl");
  list.children.push(
    el("dt", {}, "Warning"),
    el("dd", {}, "74.9, > Slow down."),
  );
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: 3,
    expected: 2,
  });
});

test("the slowdown paragraph cannot negate the announced wording", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const paragraph = snapshot.view.body.find((node) => tagOf(node) === "p");
  paragraph.children.unshift("Not ");
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: [`Not ${SLOW_DOWN_MESSAGE}`],
    expected: [SLOW_DOWN_MESSAGE],
  });
});

test("neither initial reading can use a score list in a closed popover", () => {
  const { snapshot, expected } = strongWarningReview(true);
  const list = snapshot.view.body.find((node) => tagOf(node) === "dl");
  list.attrs.popover = "auto";
  for (const isHidden of [isHtmlHidden, isHiddenFromAssistiveTechnology]) {
    assert.throws(() => assertReviewContent(snapshot, expected, isHidden), {
      actual: undefined,
      expected: "75",
    });
  }
});

function scoreValue(snapshot) {
  const list = snapshot.view.body.find((node) => tagOf(node) === "dl");
  return list.children.find((node) => tagOf(node) === "dd");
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

for (const [term, attribute, name] of [
  ["Score", "aria-label", "74.9"],
  ["Level", "aria-labelledby", "wrong-level"],
]) {
  test(`a named image cannot override the announced ${term}`, () => {
    const { snapshot, expected } = strongWarningReview(false);
    const { body } = snapshot.view;
    const list = body.find((node) => tagOf(node) === "dl");
    const index = list.children.findIndex((node) => node.children[0] === term);
    const value = list.children[index + 1];
    if (attribute === "aria-labelledby") {
      body.push(el("span", { id: name, hidden: true }, "> Slow down"));
    }
    value.children = [
      el("span", { role: "img", [attribute]: name }, ...value.children),
    ];
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      message: `Review text must not be overridden by ${attribute}`,
    });
  });
}

for (const [description, control] of [
  [
    "an input button",
    el("input", {
      type: "button",
      value: CONFIRM[1],
      "aria-label": CONFIRM[1],
    }),
  ],
  [
    "an uppercase submit form",
    el(
      "FORM",
      {},
      el("INPUT", {
        type: "submit",
        value: CONFIRM[1],
        "aria-label": CONFIRM[1],
      }),
    ),
  ],
  ["a selection control", el("select", { "aria-label": CONFIRM[1] })],
  ["a link", el("a", { href: "https://example.org/" }, "Continue")],
]) {
  test(`a waiting review cannot offer ${description}`, () => {
    const { snapshot, expected } = strongWarningReview(false);
    const container = el("div", { hidden: true }, control);
    snapshot.view.body.push(container);
    assertViewMatchesWarning(snapshot, expected);

    delete container.attrs.hidden;
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      message: "Review actions must use labelled submit buttons",
    });
  });
}

for (const [description, control, external] of [
  [
    "an unnamed required field in Confirm",
    el("input", {
      type: "text",
      required: true,
      "aria-label": "Reason",
    }),
    false,
  ],
  [
    "a required selection linked to Return",
    el("select", { name: "reason", required: true, "aria-label": "Reason" }),
    true,
  ],
  [
    "an extra submitter in Confirm",
    el("button", { type: "submit" }, "Continue"),
    false,
  ],
]) {
  test(`review forms reject ${description} even when hidden`, () => {
    const { snapshot, expected } = strongWarningReview(true);
    const { body } = snapshot.view;
    const [confirm, back] = body.filter((node) => tagOf(node) === "form");
    if (external) {
      back.attrs.id = "return-form";
      control.attrs.form = back.attrs.id;
      body.push(el("div", { hidden: true }, control));
    } else {
      control.attrs.hidden = true;
      confirm.children.push(control);
    }
    control.attrs.disabled = true;
    assertViewMatchesWarning(snapshot, expected);

    delete control.attrs.disabled;
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      message: "Review fields must be hidden inputs",
    });
  });
}

function assertDuplicateField(snapshot, expected, name) {
  assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
    actual: 2,
    expected: 1,
    message: new RegExp(`^Expected one ${name} for the review button`),
  });
}

for (const name of ["action", "proposalId", "proposalToken"]) {
  test(`the confirm submitter cannot repeat the hidden ${name}`, () => {
    const { snapshot, expected } = strongWarningReview(true);
    const form = snapshot.view.body.find((node) => tagOf(node) === "form");
    const button = form.children.find((child) => tagOf(child) === "button");
    const field = form.children.find((child) => child.attrs.name === name);
    Object.assign(button.attrs, { name, value: field.attrs.value });
    assertDuplicateField(snapshot, expected, name);
  });
}

test("the submitter can supply the only action even with uppercase tags", () => {
  const { snapshot, expected } = strongWarningReview(true);
  const form = snapshot.view.body.find((node) => tagOf(node) === "form");
  form.tag = "FORM";
  form.children = form.children.filter(
    (child) => child.attrs.name !== "action",
  );
  const button = form.children.find((child) => tagOf(child) === "button");
  button.tag = "BUTTON";
  Object.assign(button.attrs, { name: "action", value: CONFIRM[0] });
  assertViewMatchesWarning(snapshot, expected);
});

test("a disabled fieldset still submits inputs in its first legend", () => {
  const { snapshot, expected } = raisedThresholdReview();
  const form = snapshot.view.body.find((node) => tagOf(node) === "form");
  const field = el("input", { type: "hidden", name: "action", value: BACK[0] });
  const group = el("fieldset", { disabled: true }, field);
  form.children.push(group);
  assertViewMatchesWarning(snapshot, expected);

  group.children = [el("legend", {}, field)];
  assertDuplicateField(snapshot, expected, "action");
});

for (const external of [false, true]) {
  test(`a ${external ? "form-linked" : "nested"} field cannot duplicate the return action`, () => {
    const { snapshot, expected } = raisedThresholdReview();
    const { body } = snapshot.view;
    const form = body.find((node) => tagOf(node) === "form");
    form.attrs.id = "return-form";
    const field = el("INPUT", {
      type: "HIDDEN",
      name: "action",
      value: BACK[0],
    });
    if (external) field.attrs.form = form.attrs.id;
    const parent = external ? body : form.children;
    parent.push(el("div", { hidden: true }, field));
    assertDuplicateField(snapshot, expected, "action");
  });
}

for (const attribute of ["aria-label", "aria-labelledby"]) {
  test(`${attribute} cannot give the confirm button the return button's name`, () => {
    const { snapshot, expected } = strongWarningReview(true);
    const [confirm, back] = snapshot.view.body
      .filter((node) => tagOf(node) === "form")
      .map((form) => form.children.find((child) => tagOf(child) === "button"));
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
  const form = snapshot.view.body.find((node) => tagOf(node) === "form");
  const confirm = form.children.find((child) => tagOf(child) === "button");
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
  const form = snapshot.view.body.find((node) => tagOf(node) === "form");
  const index = form.children.findIndex((child) => tagOf(child) === "button");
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
  const form = snapshot.view.body.find((node) => tagOf(node) === "form");
  const back = form.children.find((child) => tagOf(child) === "button");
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
    const { body } = snapshot.view;
    const index = body.findIndex((node) => tagOf(node) === "h3");
    body[index] = el(
      "section",
      {},
      body[index],
      el(tag, {}, "Con", el("em", {}, "firmation"), " required."),
    );
    assert.throws(() => assertViewMatchesWarning(snapshot, expected), {
      expected: tag === "p" ? [SLOW_DOWN_MESSAGE] : ITEM_LABEL,
      actual:
        tag === "p"
          ? [SLOW_DOWN_MESSAGE, "Confirmation required."]
          : `Confirmation required. ${ITEM_LABEL}`,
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
