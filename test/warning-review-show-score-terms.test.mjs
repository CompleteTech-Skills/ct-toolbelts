import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

function tools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));
}

function proposalItems(count, prefix = "tool") {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index + 1}`,
    kind: "tool",
    name: `Tool ${index + 1}`,
    version: "1.0.0",
  }));
}

function findNodes(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) {
    findNodes(child, predicate, found);
  }
  return found;
}

function hiddenValues(form) {
  const out = {};
  for (const child of form.children) {
    if (
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden"
    ) {
      out[child.attrs.name] = [child.attrs.value];
    }
  }
  return out;
}

function actionsInView(view) {
  return view.body
    .flatMap((node) => findNodes(node, (entry) => entry.tag === "form"))
    .map((form) => hiddenValues(form).action?.[0]);
}

function formValuesForAction(view, action) {
  const form = view.body
    .flatMap((node) => findNodes(node, (entry) => entry.tag === "form"))
    .find((entry) => hiddenValues(entry).action?.[0] === action);
  assert.ok(form, `Expected form for action ${action}`);
  return hiddenValues(form);
}

function explanationSection(view) {
  const sections = view.body.flatMap((node) =>
    findNodes(
      node,
      (entry) =>
        entry.tag === "section" &&
        entry.attrs["aria-label"] === "Score contribution explanation",
    ),
  );
  return sections[0] ?? null;
}

test("shows count and space contributions for all five documented examples", () => {
  const cases = [
    {
      name: "20 tools of 900 tokens in 1M at start",
      input: { items: tools(20, 900), totalContext: 1_000_000 },
      display: "14.5",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      itemContribution: 10,
      spaceContribution: 4.5,
      leader: "item count",
      actions: [RETURN_TO_SELECTION_ACTION],
    },
    {
      name: "20 tools of 300 tokens in 200K at start",
      input: { items: tools(20, 300), totalContext: 200_000 },
      display: "17.5",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      itemContribution: 10,
      spaceContribution: 7.5,
      leader: "item count",
      actions: [RETURN_TO_SELECTION_ACTION],
    },
    {
      name: "20 tools of 900 tokens in 200K at start",
      input: { items: tools(20, 900), totalContext: 200_000 },
      display: "32.5",
      level: "warning",
      label: "Warning",
      symbol: "!",
      message: "Results may suffer with this much loaded.",
      itemContribution: 10,
      spaceContribution: 22.5,
      leader: "occupied space",
      actions: [RETURN_TO_SELECTION_ACTION],
    },
    {
      name: "20 tools of 300 tokens in 32K at start",
      input: { items: tools(20, 300), totalContext: 32_000 },
      display: "56.9",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
      message: SLOW_DOWN_MESSAGE,
      itemContribution: 10,
      spaceContribution: 46.875,
      leader: "occupied space",
      actions: [RETURN_TO_SELECTION_ACTION],
    },
    {
      name: "20 tools of 900 tokens with 60K free later in session",
      input: { items: tools(20, 900), freeContext: 60_000 },
      display: "85",
      level: "strong-warning",
      label: "Strong warning",
      symbol: "!!",
      message: SLOW_DOWN_MESSAGE,
      itemContribution: 10,
      spaceContribution: 75,
      leader: "occupied space",
      actions: [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION],
    },
  ];

  for (const example of cases) {
    const score = calculateLoadScore(example.input);
    const review = createWarningConfirmationReview({
      proposal: {
        proposalId: `example-${example.display}`,
        items: proposalItems(20),
      },
      score,
      options: { estimate: false, personPresent: true },
      scoreExplanation: { input: example.input },
    });

    assert.equal(review.warning.score, example.display, example.name);
    assert.equal(review.warning.level, example.level, example.name);
    assert.equal(review.warning.label, example.label, example.name);
    assert.equal(review.warning.symbol, example.symbol, example.name);
    assert.equal(review.warning.message, example.message, example.name);
    assert.ok(review.scoreExplanation, example.name);
    assert.equal(
      review.scoreExplanation.itemCountContribution,
      example.itemContribution,
      example.name,
    );
    assert.equal(
      review.scoreExplanation.spaceContribution,
      example.spaceContribution,
      example.name,
    );

    const section = explanationSection(review.view);
    assert.ok(section, `Expected explanation section for ${example.name}`);
    const rendered = renderUpdate(review.view).main;
    const escapedSymbol = example.symbol.replaceAll(">", "&gt;");
    assert.ok(
      rendered.includes(`${escapedSymbol} ${example.label}`),
      example.name,
    );
    assert.ok(
      rendered.includes(
        `Item count: 20 (contribution: ${example.itemContribution}).`,
      ),
      example.name,
    );
    assert.ok(
      rendered.includes(`More of the score comes from ${example.leader}.`),
      example.name,
    );
    if (example.message !== null) {
      assert.ok(rendered.includes(example.message), example.name);
    }
    assert.deepEqual(actionsInView(review.view), example.actions, example.name);
    assert.deepEqual(accessibilityProblems(review.view), [], example.name);
  }
});

test("shows unavailable space contribution for an unknown window", () => {
  const input = { items: tools(4, 500) };
  const score = calculateLoadScore(input);
  assert.equal(score.contextCapacity, null);
  assert.equal(score.level, null);

  const review = createWarningConfirmationReview({
    proposal: { proposalId: "unknown-window", items: proposalItems(4) },
    score,
    options: { estimate: true, personPresent: true },
    scoreExplanation: { input },
  });

  assert.equal(review.warning.score, "unknown");
  assert.equal(review.warning.label, "Unknown");
  assert.equal(review.warning.symbol, "?");
  assert.equal(review.warning.confirm, "none");
  assert.ok(review.scoreExplanation);
  assert.equal(review.scoreExplanation.itemCountContribution, 2);
  assert.equal(review.scoreExplanation.spaceContribution, null);

  const rendered = renderUpdate(review.view).main;
  assert.ok(
    rendered.includes("The context size is not known, so there is no score."),
  );
  assert.ok(rendered.includes("Item count: 4 (contribution: 2)."));
  assert.ok(rendered.includes("Available capacity: unknown."));
  assert.ok(
    rendered.includes(
      "Space contribution: unavailable because capacity is unknown.",
    ),
  );
  assert.deepEqual(actionsInView(review.view), [RETURN_TO_SELECTION_ACTION]);
  assert.deepEqual(accessibilityProblems(review.view), []);
});

test("uses a custom multiplier and omits explanation if multiplier disagrees with input", () => {
  const input = {
    items: tools(10, 1_000),
    totalContext: 100_000,
    multiplier: 2,
  };
  const score = calculateLoadScore(input);
  assert.equal(score.display, "15");

  const matching = createWarningConfirmationReview({
    proposal: { proposalId: "custom-mult", items: proposalItems(10) },
    score,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input, multiplier: 2 },
  });

  assert.ok(matching.scoreExplanation);
  assert.equal(matching.scoreExplanation.multiplier, 2);
  assert.equal(matching.scoreExplanation.itemCountContribution, 5);
  assert.equal(matching.scoreExplanation.spaceContribution, 10);
  const rendered = renderUpdate(matching.view).main;
  assert.ok(rendered.includes("with multiplier 2 (contribution: 10)."));
  assert.ok(rendered.includes("Item count: 10 (contribution: 5)."));

  const conflicting = createWarningConfirmationReview({
    proposal: { proposalId: "custom-mult", items: proposalItems(10) },
    score,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input, multiplier: 5 },
  });

  assert.equal(conflicting.scoreExplanation, undefined);
  assert.equal(explanationSection(conflicting.view), null);
  assert.equal(conflicting.warning.score, "15");
  assert.equal(conflicting.warning.label, "Good");
  assert.ok(!renderUpdate(conflicting.view).main.includes("with multiplier 5"));
});

test("includes retained text after unload in count, tokens, capacity, and explanation label", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 1_200,
        loaded: false,
        inContext: true,
        resident: true,
      },
      {
        kind: "tool",
        tokens: 800,
        loaded: true,
      },
    ],
    freeContext: 8_800,
    multiplier: 5,
  };
  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 2_000);
  assert.equal(score.contextCapacity, 10_000);
  assert.equal(score.display, "51");

  const label = "Includes text retained in context after an unload.";
  const review = createWarningConfirmationReview({
    proposal: {
      proposalId: "retained-text",
      items: [
        { id: "skill-retained", kind: "skill", name: "Retained skill" },
        { id: "tool-new", kind: "tool", name: "New tool" },
      ],
    },
    score,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input, estimateLabel: label },
  });

  assert.ok(review.scoreExplanation);
  assert.equal(review.scoreExplanation.itemCountContribution, 1);
  assert.equal(review.scoreExplanation.spaceContribution, 50);

  const rendered = renderUpdate(review.view).main;
  assert.ok(rendered.includes("Item count: 2 (contribution: 1)."));
  assert.ok(rendered.includes("Occupied tokens: 2,000."));
  assert.ok(rendered.includes("Available capacity: 10,000 tokens."));
  assert.ok(
    rendered.includes(
      "Occupied space: 20% of capacity with multiplier 5 (contribution: 50).",
    ),
  );
  assert.ok(rendered.includes(label));
  assert.ok(rendered.includes(SLOW_DOWN_MESSAGE));
  assert.deepEqual(accessibilityProblems(review.view), []);
});

test("keeps half-up crossing into strong warning authoritative alongside score terms", () => {
  const belowInput = {
    items: tools(1, 12_400),
    totalContext: 100_000,
    multiplier: (74.94 * 2 - 1) / 12.4,
  };
  const aboveInput = {
    items: tools(1, 12_400),
    totalContext: 100_000,
    multiplier: (74.96 * 2 - 1) / 12.4,
  };

  const belowScore = calculateLoadScore(belowInput);
  const aboveScore = calculateLoadScore(aboveInput);

  const below = createWarningConfirmationReview({
    proposal: { proposalId: "boundary-below", items: proposalItems(1) },
    score: belowScore,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input: belowInput },
  });
  assert.equal(below.warning.score, "74.9");
  assert.equal(below.warning.level, "slow-down");
  assert.equal(below.warning.confirm, "none");
  assert.ok(below.scoreExplanation);
  assert.deepEqual(actionsInView(below.view), [RETURN_TO_SELECTION_ACTION]);

  const above = createWarningConfirmationReview({
    proposal: { proposalId: "boundary-above", items: proposalItems(1) },
    score: aboveScore,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input: aboveInput },
  });
  assert.equal(above.warning.score, "75");
  assert.equal(above.warning.level, "strong-warning");
  assert.equal(above.warning.confirm, "click");
  assert.ok(above.scoreExplanation);
  assert.deepEqual(actionsInView(above.view), [
    CONFIRM_LOAD_WARNING_ACTION,
    RETURN_TO_SELECTION_ACTION,
  ]);

  const aboveRendered = renderUpdate(above.view).main;
  assert.ok(aboveRendered.includes("!! Strong warning"));
  assert.ok(aboveRendered.includes("Item count: 1 (contribution: 0.5)."));
  assert.ok(aboveRendered.includes(SLOW_DOWN_MESSAGE));
});

test("omits explanation when inputs no longer describe the displayed proposal", () => {
  const oldInput = { items: tools(20, 900), totalContext: 200_000 };
  const newInput = { items: tools(20, 900), freeContext: 60_000 };
  const newScore = calculateLoadScore(newInput);

  const review = createWarningConfirmationReview({
    proposal: { proposalId: "updated-proposal", items: proposalItems(20) },
    score: newScore,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input: oldInput },
  });

  assert.equal(review.scoreExplanation, undefined);
  assert.equal(explanationSection(review.view), null);
  assert.equal(review.warning.score, "85");
  assert.equal(review.warning.level, "strong-warning");
  assert.equal(review.warning.confirm, "click");
  assert.deepEqual(actionsInView(review.view), [
    CONFIRM_LOAD_WARNING_ACTION,
    RETURN_TO_SELECTION_ACTION,
  ]);
  const rendered = renderUpdate(review.view).main;
  assert.ok(!rendered.includes("22.5"));
  assert.ok(!rendered.includes("Score breakdown"));
});

test("respects includeExplanation: false and validates scoreExplanation object type", () => {
  const input = { items: tools(20, 900), freeContext: 60_000 };
  const score = calculateLoadScore(input);
  const review = createWarningConfirmationReview({
    proposal: { proposalId: "hidden-explanation", items: proposalItems(20) },
    score,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input, includeExplanation: false },
  });

  assert.ok(review.scoreExplanation);
  assert.equal(review.scoreExplanation.includeExplanation, false);
  assert.equal(explanationSection(review.view), null);
  assert.deepEqual(actionsInView(review.view), [
    CONFIRM_LOAD_WARNING_ACTION,
    RETURN_TO_SELECTION_ACTION,
  ]);

  assert.throws(
    () =>
      createWarningConfirmationReview({
        proposal: { proposalId: "bad-explanation", items: proposalItems(20) },
        score,
        options: { estimate: false, personPresent: true },
        scoreExplanation: null,
      }),
    TypeError,
  );
});

test("rendering the explanation cannot submit a response and leaves absent person waiting", () => {
  const scoreInput = { items: tools(20, 900), freeContext: 60_000 };
  const score = calculateLoadScore(scoreInput);

  const presentInput = {
    proposal: { proposalId: "strong-present", items: proposalItems(20) },
    score,
    options: { estimate: false, personPresent: true },
    scoreExplanation: { input: scoreInput },
  };
  const presentWithoutExplanation = createWarningConfirmationReview({
    proposal: presentInput.proposal,
    score: presentInput.score,
    options: presentInput.options,
  });
  const presentWithExplanation = createWarningConfirmationReview(presentInput);

  const section = explanationSection(presentWithExplanation.view);
  assert.ok(section);
  assert.deepEqual(
    findNodes(section, (node) =>
      ["form", "button", "input", "a", "select"].includes(node.tag),
    ),
    [],
  );
  assert.deepEqual(
    actionsInView(presentWithExplanation.view),
    actionsInView(presentWithoutExplanation.view),
  );
  assert.equal(
    presentWithExplanation.proposalToken,
    presentWithoutExplanation.proposalToken,
  );

  const emptyResult = readWarningConfirmationResponse({}, presentInput);
  assert.equal(emptyResult.status, "redisplay");
  assert.equal(emptyResult.reason, "unanswered");

  const confirmValues = formValuesForAction(
    presentWithExplanation.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const confirmed = readWarningConfirmationResponse(
    confirmValues,
    presentInput,
  );
  assert.equal(confirmed.status, "confirmed");

  const absentInput = {
    proposal: { proposalId: "strong-absent", items: proposalItems(20) },
    score,
    options: { estimate: false, personPresent: false },
    scoreExplanation: { input: scoreInput },
  };
  const absentReview = createWarningConfirmationReview(absentInput);
  assert.equal(absentReview.warning.confirm, "waiting");
  assert.deepEqual(actionsInView(absentReview.view), []);
  assert.ok(explanationSection(absentReview.view));
  assert.ok(
    renderUpdate(absentReview.view).main.includes(
      "Waiting for a person to be present.",
    ),
  );

  const waitingResult = readWarningConfirmationResponse(
    {
      proposalId: [absentReview.proposalId],
      proposalToken: [absentReview.proposalToken],
      action: [CONFIRM_LOAD_WARNING_ACTION],
    },
    absentInput,
  );
  assert.equal(waitingResult.status, "waiting");
  assert.equal(waitingResult.reason, "person-absent");
});
