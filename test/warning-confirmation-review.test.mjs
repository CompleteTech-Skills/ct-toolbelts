import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const scoreAt = (score) =>
  calculateLoadScore({
    items: loadedTools(1, 12_400),
    totalContext: 100_000,
    multiplier: (score * 2 - 1) / 12.4,
  });

function proposal(proposalId, items) {
  return { proposalId, items };
}

function defaultItems() {
  return [
    { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
    { id: "skill-b", kind: "skill", name: "Beta", version: "2.1.0" },
  ];
}

function formsOf(node, found = []) {
  if (typeof node === "string") return found;
  if (node.tag === "form") found.push(node);
  for (const child of node.children) formsOf(child, found);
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
    .flatMap((node) => formsOf(node))
    .map((form) => hiddenValues(form).action?.[0]);
}

function formValuesForAction(view, action) {
  const form = view.body
    .flatMap((node) => formsOf(node))
    .find((entry) => hiddenValues(entry).action?.[0] === action);
  assert.ok(form, `Expected form for action ${action}`);
  return hiddenValues(form);
}

test("renders rounded crossings at all three thresholds with non-colour levels and exact copy", () => {
  const cases = [
    [24.94, "24.9", "good", "Good", "+", null, false],
    [
      24.96,
      "25",
      "warning",
      "Warning",
      "!",
      "Results may suffer with this much loaded.",
      false,
    ],
    [
      49.94,
      "49.9",
      "warning",
      "Warning",
      "!",
      "Results may suffer with this much loaded.",
      false,
    ],
    [
      49.96,
      "50",
      "slow-down",
      "Slow down",
      ">",
      "Hey bro, slow down. This may not perform as well as you think.",
      false,
    ],
    [
      74.94,
      "74.9",
      "slow-down",
      "Slow down",
      ">",
      "Hey bro, slow down. This may not perform as well as you think.",
      false,
    ],
    [
      74.96,
      "75",
      "strong-warning",
      "Strong warning",
      "!!",
      "Hey bro, slow down. This may not perform as well as you think.",
      true,
    ],
  ];

  const symbolsSeen = new Set();
  for (const [
    raw,
    expectedScore,
    expectedLevel,
    expectedLabel,
    expectedSymbol,
    expectedMessage,
    expectsConfirm,
  ] of cases) {
    const input = {
      proposal: proposal("prop-1", defaultItems()),
      score: scoreAt(raw),
      options: { estimate: false, personPresent: true },
    };
    const review = createWarningConfirmationReview(input);
    const rendered = renderUpdate(review.view);

    assert.equal(review.warning.score, expectedScore);
    assert.equal(review.warning.level, expectedLevel);
    assert.equal(review.warning.label, expectedLabel);
    assert.equal(review.warning.symbol, expectedSymbol);
    assert.equal(review.warning.message, expectedMessage);
    symbolsSeen.add(expectedSymbol);

    assert.match(rendered.main, new RegExp(`<dd>${expectedScore}</dd>`));
    const htmlSymbol = expectedSymbol.replaceAll(">", "&gt;");
    assert.ok(rendered.main.includes(`${htmlSymbol} ${expectedLabel}`));
    if (expectedMessage !== null) {
      assert.ok(rendered.main.includes(expectedMessage));
    }

    const actions = actionsInView(review.view);
    assert.deepEqual(
      actions,
      expectsConfirm
        ? [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION]
        : [RETURN_TO_SELECTION_ACTION],
    );
    assert.deepEqual(accessibilityProblems(review.view), []);
  }
  assert.equal(symbolsSeen.size, 4);
});

test("strong warning with a person present offers explicit confirm or return to selection with presentation-only results", () => {
  const input = {
    proposal: proposal("prop-strong", defaultItems()),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const review = createWarningConfirmationReview(input);
  assert.equal(review.warning.confirm, "click");
  assert.deepEqual(actionsInView(review.view), [
    CONFIRM_LOAD_WARNING_ACTION,
    RETURN_TO_SELECTION_ACTION,
  ]);

  const confirmValues = formValuesForAction(
    review.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const confirmed = readWarningConfirmationResponse(confirmValues, input);
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.proposalId, "prop-strong");
  assert.equal(confirmed.proposalToken, review.proposalToken);
  assert.equal("mayLoad" in confirmed, false);
  assert.equal("allowed" in confirmed, false);
  assert.equal("loaded" in confirmed, false);
  assert.deepEqual(accessibilityProblems(confirmed.view), []);

  const returnValues = formValuesForAction(
    review.view,
    RETURN_TO_SELECTION_ACTION,
  );
  const returned = readWarningConfirmationResponse(returnValues, input);
  assert.equal(returned.status, "return-to-selection");
  assert.equal(returned.proposalId, "prop-strong");
  assert.equal(returned.proposalToken, review.proposalToken);
  assert.deepEqual(accessibilityProblems(returned.view), []);
});

test("strong warning when nobody is present shows waiting and emits no confirmation", () => {
  const input = {
    proposal: proposal("prop-away", defaultItems()),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: false },
  };
  const review = createWarningConfirmationReview(input);
  const rendered = renderUpdate(review.view);

  assert.equal(review.warning.confirm, "waiting");
  assert.deepEqual(actionsInView(review.view), []);
  assert.match(rendered.main, /Waiting for a person to be present/i);
  assert.doesNotMatch(rendered.main, /confirm-load-warning/);
  assert.deepEqual(accessibilityProblems(review.view), []);

  const forgedConfirm = {
    action: [CONFIRM_LOAD_WARNING_ACTION],
    proposalId: [review.proposalId],
    proposalToken: [review.proposalToken],
  };
  const response = readWarningConfirmationResponse(forgedConfirm, input);
  assert.equal(response.status, "waiting");
  assert.equal(response.reason, "person-absent");
  assert.deepEqual(actionsInView(response.view), []);
});

test("ties responses to the displayed proposal and redisplays when items change even at the same score", () => {
  const sharedScore = scoreAt(74.96);
  const options = { estimate: false, personPresent: true };

  const firstInput = {
    proposal: proposal("prop-same", [
      { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
      { id: "skill-b", kind: "skill", name: "Beta", version: "2.0.0" },
    ]),
    score: sharedScore,
    options,
  };
  const firstReview = createWarningConfirmationReview(firstInput);
  const firstConfirm = formValuesForAction(
    firstReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );

  // Different item id at the exact same score and proposalId
  const changedItemInput = {
    proposal: proposal("prop-same", [
      { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
      { id: "skill-c", kind: "skill", name: "Gamma", version: "2.0.0" },
    ]),
    score: sharedScore,
    options,
  };
  const changedItemResult = readWarningConfirmationResponse(
    firstConfirm,
    changedItemInput,
  );
  assert.equal(changedItemResult.status, "redisplay");
  assert.equal(changedItemResult.reason, "stale-proposal");
  assert.ok(renderUpdate(changedItemResult.view).main.includes("Gamma"));
  assert.ok(!renderUpdate(changedItemResult.view).main.includes("Beta"));

  // Different item version at the exact same score and proposalId
  const changedVersionInput = {
    proposal: proposal("prop-same", [
      { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
      { id: "skill-b", kind: "skill", name: "Beta", version: "2.1.0" },
    ]),
    score: sharedScore,
    options,
  };
  const changedVersionResult = readWarningConfirmationResponse(
    firstConfirm,
    changedVersionInput,
  );
  assert.equal(changedVersionResult.status, "redisplay");
  assert.equal(changedVersionResult.reason, "stale-proposal");
  assert.ok(renderUpdate(changedVersionResult.view).main.includes("2.1.0"));

  // Different proposalId with identical items and score
  const changedIdInput = {
    proposal: proposal("prop-other", firstInput.proposal.items),
    score: sharedScore,
    options,
  };
  const changedIdResult = readWarningConfirmationResponse(
    firstConfirm,
    changedIdInput,
  );
  assert.equal(changedIdResult.status, "redisplay");
  assert.equal(changedIdResult.reason, "stale-proposal");

  // Reordered identical items keep the same proposal token
  const reorderedInput = {
    proposal: proposal("prop-same", [
      { id: "skill-b", kind: "skill", name: "Beta", version: "2.0.0" },
      { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
    ]),
    score: sharedScore,
    options,
  };
  const reorderedResult = readWarningConfirmationResponse(
    firstConfirm,
    reorderedInput,
  );
  assert.equal(reorderedResult.status, "confirmed");
});

test("renders unknown capacity and estimate explanations verbatim", () => {
  const unknownInput = {
    proposal: proposal("prop-unknown", defaultItems()),
    score: calculateLoadScore({ items: loadedTools(1, 100) }),
    options: { estimate: true, personPresent: true },
  };
  const unknownReview = createWarningConfirmationReview(unknownInput);
  const unknownHtml = renderUpdate(unknownReview.view).main;

  assert.equal(unknownReview.warning.score, "unknown");
  assert.equal(unknownReview.warning.level, null);
  assert.equal(unknownReview.warning.label, "Unknown");
  assert.equal(unknownReview.warning.confirm, "none");
  assert.ok(unknownHtml.includes("unknown"));
  assert.ok(unknownHtml.includes("? Unknown"));
  assert.ok(
    unknownHtml.includes(
      "The context size is not known, so there is no score.",
    ),
  );
  assert.ok(
    unknownHtml.includes(
      "Estimate: the agent did not report its context size.",
    ),
  );
  assert.deepEqual(actionsInView(unknownReview.view), [
    RETURN_TO_SELECTION_ACTION,
  ]);
  assert.deepEqual(accessibilityProblems(unknownReview.view), []);

  const forgedConfirm = {
    action: [CONFIRM_LOAD_WARNING_ACTION],
    proposalId: [unknownReview.proposalId],
    proposalToken: [unknownReview.proposalToken],
  };
  const forgedResult = readWarningConfirmationResponse(
    forgedConfirm,
    unknownInput,
  );
  assert.equal(forgedResult.status, "redisplay");
  assert.equal(forgedResult.reason, "confirmation-not-required");

  // Breakdown estimate explanation
  const estimatedInput = {
    proposal: proposal("prop-est", defaultItems()),
    score: scoreAt(24.96),
    options: {
      estimate: true,
      personPresent: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
    },
  };
  const estimatedReview = createWarningConfirmationReview(estimatedInput);
  assert.ok(
    renderUpdate(estimatedReview.view).main.includes(
      "Estimate: item sizes are estimated and context size uses your setting.",
    ),
  );
  assert.notEqual(
    estimatedReview.proposalToken,
    createWarningConfirmationReview({
      ...estimatedInput,
      options: { estimate: false, personPresent: true },
    }).proposalToken,
  );
});

test("handles unanswered, malformed, and out-of-level submissions by redisplaying", () => {
  const strongInput = {
    proposal: proposal("prop-form", defaultItems()),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const review = createWarningConfirmationReview(strongInput);

  for (const [values, expectedReason] of [
    [{}, "unanswered"],
    [
      {
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
      "unanswered",
    ],
    [
      {
        action: [CONFIRM_LOAD_WARNING_ACTION],
        proposalId: [review.proposalId],
      },
      "unanswered",
    ],
    [
      {
        action: [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION],
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
      "unanswered",
    ],
    [
      {
        action: ["   "],
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
      "unanswered",
    ],
    [
      {
        action: ["other-action"],
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
      "invalid-submission",
    ],
    [null, "invalid-submission"],
    [[], "invalid-submission"],
  ]) {
    const result = readWarningConfirmationResponse(values, strongInput);
    assert.equal(result.status, "redisplay");
    assert.equal(result.reason, expectedReason);
    assert.deepEqual(accessibilityProblems(result.view), []);
  }

  for (const raw of [24.94, 24.96, 49.96]) {
    const lowerInput = {
      proposal: proposal("prop-low", defaultItems()),
      score: scoreAt(raw),
      options: { estimate: false, personPresent: true },
    };
    const lowerReview = createWarningConfirmationReview(lowerInput);
    const result = readWarningConfirmationResponse(
      {
        action: [CONFIRM_LOAD_WARNING_ACTION],
        proposalId: [lowerReview.proposalId],
        proposalToken: [lowerReview.proposalToken],
      },
      lowerInput,
    );
    assert.equal(result.status, "redisplay");
    assert.equal(result.reason, "confirmation-not-required");
  }
});

test("escapes rendered markup, strips unsafe control characters, and leaves inputs untouched", () => {
  const items = [
    {
      id: "tool\u202e-x",
      kind: "tool",
      name: "<script>alert(1)</script>",
      version: "1.0\u0007",
    },
  ];
  const input = {
    proposal: proposal("prop-safe", items),
    score: scoreAt(49.96),
    options: { estimate: false, personPresent: true },
  };
  const snapshot = structuredClone(input);
  const review = createWarningConfirmationReview(input);
  const page = renderPage(review.view);

  assert.deepEqual(input, snapshot);
  assert.ok(!page.includes("<script>alert(1)</script>"));
  assert.ok(page.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!page.includes("\u202e"));
  assert.ok(!page.includes("\u0007"));
  assert.ok(Object.isFrozen(review));
  assert.ok(Object.isFrozen(review.items));
  assert.ok(Object.isFrozen(review.warning));
});
