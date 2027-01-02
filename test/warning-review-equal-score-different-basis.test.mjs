import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const USER_SETTING_NOTE = "Estimate: context size uses your setting.";

const PROPOSAL_ID = "equal-score-basis-review";
const SHARED_TOOL_ITEM = Object.freeze({
  id: "tool-shared",
  kind: "tool",
  name: "Shared Tool",
  version: "1.0.0",
});
const RETAINED_SKILL_ITEM = Object.freeze({
  id: "skill-retained",
  kind: "skill",
  name: "Retained Skill",
  version: "1.0.0",
});
const SWAPPED_TOOL_ITEM = Object.freeze({
  id: "tool-visible",
  kind: "tool",
  name: "Newly Visible Tool",
  version: "1.0.0",
});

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

function assertNoLoadEffect(result) {
  assert.equal("mayLoad" in result, false);
  assert.equal("allowed" in result, false);
  assert.equal("loaded" in result, false);
}

function assertMatchesFreshReview(snapshot, input, expectedActions) {
  const fresh = createWarningConfirmationReview(input);
  assert.deepEqual(snapshot.warning, fresh.warning);
  assert.equal(snapshot.proposalId, fresh.proposalId);
  assert.equal(snapshot.proposalToken, fresh.proposalToken);
  assert.deepEqual(snapshot.items, fresh.items);
  assert.equal(snapshot.personPresent, fresh.personPresent);

  const actions = actionsInView(snapshot.view);
  assert.deepEqual(actions, expectedActions);
  assert.deepEqual(actionsInView(fresh.view), expectedActions);

  if (expectedActions.includes(RETURN_TO_SELECTION_ACTION)) {
    assert.deepEqual(
      formValuesForAction(snapshot.view, RETURN_TO_SELECTION_ACTION),
      formValuesForAction(fresh.view, RETURN_TO_SELECTION_ACTION),
    );
  }
  if (expectedActions.includes(CONFIRM_LOAD_WARNING_ACTION)) {
    assert.deepEqual(
      formValuesForAction(snapshot.view, CONFIRM_LOAD_WARNING_ACTION),
      formValuesForAction(fresh.view, CONFIRM_LOAD_WARNING_ACTION),
    );
  }

  assert.deepEqual(snapshot.warning, describeScore(input.score, input.options));
  assert.deepEqual(accessibilityProblems(snapshot.view), []);
}

function makeSteps() {
  const estimatedScore = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 16_000,
        loaded: true,
        inContext: true,
        resident: true,
      },
      { kind: "tool", tokens: 13_600, loaded: true, inContext: true },
    ],
    totalContext: 100_000,
  });

  const reportedScore = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 16_000,
        loaded: true,
        inContext: true,
        resident: true,
      },
      { kind: "tool", tokens: 13_600, loaded: true, inContext: true },
    ],
    freeContext: 84_000,
  });

  const swappedToolScore = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 16_000,
        loaded: true,
        inContext: true,
        definitionInContext: true,
      },
      { kind: "tool", tokens: 13_600, loaded: true, inContext: true },
    ],
    freeContext: 100_000,
  });

  const lowerSelectionScore = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 16_000,
        loaded: true,
        inContext: true,
        definitionInContext: true,
      },
      { kind: "tool", tokens: 13_576, loaded: true, inContext: true },
    ],
    freeContext: 100_000,
  });

  return {
    estimated: {
      proposal: {
        proposalId: PROPOSAL_ID,
        items: [RETAINED_SKILL_ITEM, SHARED_TOOL_ITEM],
      },
      score: estimatedScore,
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "user-setting",
        usageEstimate: false,
        contextEstimate: true,
      },
    },
    reported: {
      proposal: {
        proposalId: PROPOSAL_ID,
        items: [RETAINED_SKILL_ITEM, SHARED_TOOL_ITEM],
      },
      score: reportedScore,
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
    },
    swappedTool: {
      proposal: {
        proposalId: PROPOSAL_ID,
        items: [SWAPPED_TOOL_ITEM, SHARED_TOOL_ITEM],
      },
      score: swappedToolScore,
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
    },
    lowerSelection: {
      proposal: {
        proposalId: PROPOSAL_ID,
        items: [SWAPPED_TOOL_ITEM, SHARED_TOOL_ITEM],
      },
      score: lowerSelectionScore,
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
    },
  };
}

test("equal score of 75 across estimated context, reported context, and equal-size item swap keeps warning wording but changes proposal identity", () => {
  const { estimated, reported, swappedTool } = makeSteps();
  const originalInputs = structuredClone({ estimated, reported, swappedTool });
  const bothActions = [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION];

  // Step 1: estimated context at score 75
  const estimatedReview = createWarningConfirmationReview(estimated);
  const estimatedHtml = renderUpdate(estimatedReview.view).main;
  assert.equal(estimated.score.rawScore, 75);
  assert.equal(estimated.score.contextCapacity, 100_000);
  assert.equal(estimated.score.tokensUsed, 29_600);
  assert.equal(estimatedReview.warning.score, "75");
  assert.equal(estimatedReview.warning.level, "strong-warning");
  assert.equal(estimatedReview.warning.label, "Strong warning");
  assert.equal(estimatedReview.warning.symbol, "!!");
  assert.equal(estimatedReview.warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(estimatedReview.warning.note, USER_SETTING_NOTE);
  assert.equal(estimatedReview.warning.confirm, "click");
  assert.equal(mayLoad(estimatedReview.warning, false), false);
  assert.ok(estimatedHtml.includes("<dd>75</dd>"));
  assert.ok(estimatedHtml.includes("!! Strong warning"));
  assert.ok(estimatedHtml.includes(SLOW_DOWN_MESSAGE));
  assert.ok(estimatedHtml.includes(USER_SETTING_NOTE));
  assert.ok(estimatedHtml.includes("Retained Skill"));
  assert.ok(estimatedReview.view.announcement.includes(USER_SETTING_NOTE));
  assertMatchesFreshReview(estimatedReview, estimated, bothActions);

  const estimatedConfirm = formValuesForAction(
    estimatedReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const estimatedReturn = formValuesForAction(
    estimatedReview.view,
    RETURN_TO_SELECTION_ACTION,
  );

  // Step 2: reported free-space context at the same displayed score 75
  const reportedReview = createWarningConfirmationReview(reported);
  const reportedHtml = renderUpdate(reportedReview.view).main;
  assert.equal(reported.score.rawScore, 75);
  assert.equal(reported.score.contextCapacity, 100_000);
  assert.equal(reported.score.tokensUsed, 29_600);
  assert.equal(reportedReview.warning.score, "75");
  assert.equal(reportedReview.warning.level, "strong-warning");
  assert.equal(reportedReview.warning.label, "Strong warning");
  assert.equal(reportedReview.warning.symbol, "!!");
  assert.equal(reportedReview.warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(reportedReview.warning.note, null);
  assert.equal(reportedReview.warning.confirm, "click");
  assert.equal(mayLoad(reportedReview.warning, false), false);
  assert.ok(reportedHtml.includes("<dd>75</dd>"));
  assert.ok(reportedHtml.includes("!! Strong warning"));
  assert.ok(reportedHtml.includes(SLOW_DOWN_MESSAGE));
  assert.ok(!reportedHtml.includes("Estimate:"));
  assert.ok(!reportedHtml.includes("context size uses your setting"));
  assert.ok(!reportedReview.view.announcement.includes("Estimate:"));
  assert.notEqual(reportedReview.proposalToken, estimatedReview.proposalToken);
  assertMatchesFreshReview(reportedReview, reported, bothActions);

  // Responses from the estimated review cannot be reused on the reported review.
  for (const stale of [estimatedConfirm, estimatedReturn]) {
    const result = readWarningConfirmationResponse(stale, reported);
    assert.equal(result.status, "redisplay");
    assert.equal(result.reason, "stale-proposal");
    assert.equal(result.proposalId, reportedReview.proposalId);
    assert.equal(result.proposalToken, reportedReview.proposalToken);
    assert.deepEqual(result.warning, reportedReview.warning);
    assert.deepEqual(actionsInView(result.view), bothActions);
    assertNoLoadEffect(result);
  }

  const reportedConfirm = formValuesForAction(
    reportedReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const reportedReturn = formValuesForAction(
    reportedReview.view,
    RETURN_TO_SELECTION_ACTION,
  );

  // Step 3: swap retained skill for newly visible tool of equal size (16,000 tokens)
  const swappedReview = createWarningConfirmationReview(swappedTool);
  const swappedHtml = renderUpdate(swappedReview.view).main;
  assert.equal(swappedTool.score.rawScore, 75);
  assert.equal(swappedTool.score.contextCapacity, 100_000);
  assert.equal(swappedTool.score.tokensUsed, 29_600);
  assert.deepEqual(swappedReview.warning, reportedReview.warning);
  assert.equal(
    scoreWarningText(swappedReview.warning),
    `75 Strong warning ${SLOW_DOWN_MESSAGE}`,
  );
  assert.ok(swappedHtml.includes("<dd>75</dd>"));
  assert.ok(swappedHtml.includes("!! Strong warning"));
  assert.ok(swappedHtml.includes(SLOW_DOWN_MESSAGE));
  assert.ok(!swappedHtml.includes("Estimate:"));
  assert.ok(swappedHtml.includes("Newly Visible Tool"));
  assert.ok(!swappedHtml.includes("Retained Skill"));
  assert.notEqual(swappedReview.proposalToken, estimatedReview.proposalToken);
  assert.notEqual(swappedReview.proposalToken, reportedReview.proposalToken);
  assertMatchesFreshReview(swappedReview, swappedTool, bothActions);

  // Neither earlier response may be inherited by the changed item proposal.
  for (const stale of [
    estimatedConfirm,
    estimatedReturn,
    reportedConfirm,
    reportedReturn,
  ]) {
    const result = readWarningConfirmationResponse(stale, swappedTool);
    assert.equal(result.status, "redisplay");
    assert.equal(result.reason, "stale-proposal");
    assert.equal(result.proposalId, swappedReview.proposalId);
    assert.equal(result.proposalToken, swappedReview.proposalToken);
    assert.deepEqual(result.warning, swappedReview.warning);
    assert.deepEqual(actionsInView(result.view), bothActions);
    assert.ok(renderUpdate(result.view).main.includes("Newly Visible Tool"));
    assert.ok(!renderUpdate(result.view).main.includes("Retained Skill"));
    assertNoLoadEffect(result);
  }

  // Return action on the current review stays presentation-only.
  const currentReturn = formValuesForAction(
    swappedReview.view,
    RETURN_TO_SELECTION_ACTION,
  );
  const returned = readWarningConfirmationResponse(currentReturn, swappedTool);
  assert.equal(returned.status, "return-to-selection");
  assert.equal(returned.proposalId, swappedReview.proposalId);
  assert.equal(returned.proposalToken, swappedReview.proposalToken);
  assert.deepEqual(returned.warning, swappedReview.warning);
  assertNoLoadEffect(returned);

  assert.deepEqual({ estimated, reported, swappedTool }, originalInputs);
});

test("person leaving before response always waits at strong warning 75 across every evidence basis", () => {
  const { estimated, reported, swappedTool } = makeSteps();

  for (const [label, presentInput] of [
    ["estimated context", estimated],
    ["reported context", reported],
    ["swapped equal-size tool", swappedTool],
  ]) {
    const presentReview = createWarningConfirmationReview(presentInput);
    const presentConfirm = formValuesForAction(
      presentReview.view,
      CONFIRM_LOAD_WARNING_ACTION,
    );
    const absentInput = {
      ...presentInput,
      options: { ...presentInput.options, personPresent: false },
    };
    const absentReview = createWarningConfirmationReview(absentInput);
    const absentHtml = renderUpdate(absentReview.view).main;

    assert.equal(absentReview.warning.score, "75", label);
    assert.equal(absentReview.warning.level, "strong-warning", label);
    assert.equal(absentReview.warning.label, "Strong warning", label);
    assert.equal(absentReview.warning.symbol, "!!", label);
    assert.equal(absentReview.warning.message, SLOW_DOWN_MESSAGE, label);
    assert.equal(absentReview.warning.confirm, "waiting", label);
    assert.equal(mayLoad(absentReview.warning, true), false, label);
    assert.notEqual(
      absentReview.proposalToken,
      presentReview.proposalToken,
      label,
    );
    assert.match(absentHtml, /Waiting for a person to be present/i);
    assert.doesNotMatch(absentHtml, /confirm-load-warning/);
    assertMatchesFreshReview(absentReview, absentInput, []);

    const forgedConfirm = {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [absentReview.proposalId],
      proposalToken: [absentReview.proposalToken],
    };
    for (const submission of [presentConfirm, forgedConfirm, {}]) {
      const response = readWarningConfirmationResponse(submission, absentInput);
      assert.equal(response.status, "waiting", label);
      assert.equal(response.reason, "person-absent", label);
      assert.equal(response.proposalId, absentReview.proposalId, label);
      assert.equal(response.proposalToken, absentReview.proposalToken, label);
      assert.deepEqual(response.warning, absentReview.warning, label);
      assert.deepEqual(actionsInView(response.view), [], label);
      assertNoLoadEffect(response);
    }
  }
});

test("missing answer redisplays at 75 and a new selection at 74.9 drops to slow down without confirmation", () => {
  const { swappedTool, lowerSelection } = makeSteps();
  const strongReview = createWarningConfirmationReview(swappedTool);
  const strongConfirm = formValuesForAction(
    strongReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const strongReturn = formValuesForAction(
    strongReview.view,
    RETURN_TO_SELECTION_ACTION,
  );

  // Missing answer cases while a person is present at 75.
  for (const missing of [
    {},
    {
      proposalId: [strongReview.proposalId],
      proposalToken: [strongReview.proposalToken],
    },
    {
      action: ["   "],
      proposalId: [strongReview.proposalId],
      proposalToken: [strongReview.proposalToken],
    },
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [strongReview.proposalId],
    },
  ]) {
    const result = readWarningConfirmationResponse(missing, swappedTool);
    assert.equal(result.status, "redisplay");
    assert.equal(result.reason, "unanswered");
    assert.equal(result.proposalId, strongReview.proposalId);
    assert.equal(result.proposalToken, strongReview.proposalToken);
    assert.deepEqual(result.warning, strongReview.warning);
    assert.deepEqual(actionsInView(result.view), [
      CONFIRM_LOAD_WARNING_ACTION,
      RETURN_TO_SELECTION_ACTION,
    ]);
    assert.deepEqual(accessibilityProblems(result.view), []);
    assertNoLoadEffect(result);
  }

  // New selection at 74.9 (rounds down from 74.94) drops to Slow down.
  const lowerReview = createWarningConfirmationReview(lowerSelection);
  const lowerHtml = renderUpdate(lowerReview.view).main;
  assert.equal(lowerSelection.score.rawScore, 74.94);
  assert.equal(lowerReview.warning.score, "74.9");
  assert.equal(lowerReview.warning.level, "slow-down");
  assert.equal(lowerReview.warning.label, "Slow down");
  assert.equal(lowerReview.warning.symbol, ">");
  assert.equal(lowerReview.warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(lowerReview.warning.note, null);
  assert.equal(lowerReview.warning.confirm, "none");
  assert.ok(lowerHtml.includes("<dd>74.9</dd>"));
  assert.ok(lowerHtml.includes("&gt; Slow down"));
  assert.ok(!lowerHtml.includes("!! Strong warning"));
  assert.ok(!lowerHtml.includes("Estimate:"));
  assert.notEqual(lowerReview.proposalToken, strongReview.proposalToken);
  assertMatchesFreshReview(lowerReview, lowerSelection, [
    RETURN_TO_SELECTION_ACTION,
  ]);

  // Previous 75 responses are stale against the 74.9 selection.
  for (const stale of [strongConfirm, strongReturn]) {
    const result = readWarningConfirmationResponse(stale, lowerSelection);
    assert.equal(result.status, "redisplay");
    assert.equal(result.reason, "stale-proposal");
    assert.equal(result.proposalId, lowerReview.proposalId);
    assert.equal(result.proposalToken, lowerReview.proposalToken);
    assert.deepEqual(result.warning, lowerReview.warning);
    assert.deepEqual(actionsInView(result.view), [RETURN_TO_SELECTION_ACTION]);
    assertNoLoadEffect(result);
  }

  // Forged confirm action matching 74.9 is rejected because confirmation is not offered.
  const forgedConfirm = {
    action: [CONFIRM_LOAD_WARNING_ACTION],
    proposalId: [lowerReview.proposalId],
    proposalToken: [lowerReview.proposalToken],
  };
  const rejected = readWarningConfirmationResponse(
    forgedConfirm,
    lowerSelection,
  );
  assert.equal(rejected.status, "redisplay");
  assert.equal(rejected.reason, "confirmation-not-required");
  assertNoLoadEffect(rejected);

  // Returning from 74.9 performs no load.
  const lowerReturn = formValuesForAction(
    lowerReview.view,
    RETURN_TO_SELECTION_ACTION,
  );
  const returned = readWarningConfirmationResponse(lowerReturn, lowerSelection);
  assert.equal(returned.status, "return-to-selection");
  assert.equal(returned.proposalId, lowerReview.proposalId);
  assert.equal(returned.proposalToken, lowerReview.proposalToken);
  assertNoLoadEffect(returned);

  // At 74.9, absence does not trigger waiting because the score is below strong warning.
  const absentLowerInput = {
    ...lowerSelection,
    options: { ...lowerSelection.options, personPresent: false },
  };
  const absentLowerReview = createWarningConfirmationReview(absentLowerInput);
  assert.equal(absentLowerReview.warning.confirm, "none");
  assertMatchesFreshReview(absentLowerReview, absentLowerInput, [
    RETURN_TO_SELECTION_ACTION,
  ]);
});
