import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";
import { refreshWarningPreview } from "../packages/picker/src/warning-preview-observation-change.ts";

const BELT_ITEMS = [
  {
    id: "tool-alpha",
    kind: "tool",
    name: "Alpha",
    provider: "Example",
    trust: "verified",
    tokens: 29_784,
  },
];

const REVIEW_ITEMS = [
  {
    id: "tool-alpha",
    kind: "tool",
    name: "Alpha",
    version: "1.0.0",
  },
];

const CUSTOM_SETTINGS = Object.freeze({
  warning: 20,
  slowDown: 40,
  strongWarning: 60,
  multiplier: 5,
});

const CUSTOM_BELT_ITEMS = [
  {
    id: "tool-alpha",
    kind: "tool",
    name: "Alpha",
    provider: "Example",
    trust: "verified",
    tokens: 23_784,
  },
];

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

function baseBeltInput(requestId, score, options) {
  return {
    requestId,
    name: "Review belt",
    items: BELT_ITEMS,
    warning: describeScore(score, options),
  };
}

function escapeHtml(value) {
  return value.replaceAll(">", "&gt;");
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

function reviewActions(view) {
  return view.body
    .flatMap((node) => formsOf(node))
    .map((form) => hiddenValues(form).action?.[0]);
}

function reviewFormValues(view, action) {
  const form = view.body
    .flatMap((node) => formsOf(node))
    .find((entry) => hiddenValues(entry).action?.[0] === action);
  assert.ok(form, `Expected standalone review form for action ${action}`);
  return hiddenValues(form);
}

function beltFormControls(view) {
  const main = renderUpdate(view).main;
  const hasLoad =
    /<button[^>]*name="action"[^>]*value="load-items"[^>]*>Load<\/button>/.test(
      main,
    );
  const hasConfirmCheckbox =
    /<input[^>]*type="checkbox"[^>]*name="confirmed"[^>]*value="yes"/.test(
      main,
    );
  const hasUpdateScore =
    /<button[^>]*name="action"[^>]*value="score-items"[^>]*>Update score<\/button>/.test(
      main,
    );
  const hasWaiting = /Waiting for a person/.test(main);
  return { hasLoad, hasConfirmCheckbox, hasUpdateScore, hasWaiting };
}

function assertAgreement(belt, review, expected) {
  const beltUpdate = renderUpdate(belt.view);
  const reviewUpdate = renderUpdate(review.view);
  const htmlSymbol = escapeHtml(expected.symbol);

  // Underlying warning fields agree verbatim across both paths.
  assert.equal(belt.warning.score, expected.score);
  assert.equal(belt.warning.level, expected.level);
  assert.equal(belt.warning.label, expected.label);
  assert.equal(belt.warning.symbol, expected.symbol);
  assert.equal(belt.warning.message, expected.message);
  assert.equal(belt.warning.note, expected.note);
  assert.equal(belt.warning.confirm, expected.confirm);
  assert.deepEqual(review.warning, belt.warning);

  // Displayed number and level text agree in both rendered bodies.
  assert.ok(
    beltUpdate.main.includes(
      `${htmlSymbol} ${expected.label}: ${expected.score}`,
    ),
    `Belt view missing "${expected.symbol} ${expected.label}: ${expected.score}"`,
  );
  assert.ok(
    reviewUpdate.main.includes(`<dd>${expected.score}</dd>`),
    `Review view missing score "${expected.score}"`,
  );
  assert.ok(
    reviewUpdate.main.includes(`${htmlSymbol} ${expected.label}`),
    `Review view missing level "${expected.symbol} ${expected.label}"`,
  );

  // Announcements agree on number, level text, message and estimate note.
  assert.ok(
    beltUpdate.announcement?.includes(`${expected.score} ${expected.label}`),
  );
  assert.ok(
    reviewUpdate.announcement?.includes(
      `Score ${expected.score}, ${expected.symbol} ${expected.label}.`,
    ),
  );

  if (expected.message !== null) {
    assert.ok(beltUpdate.main.includes(expected.message));
    assert.ok(reviewUpdate.main.includes(expected.message));
    assert.ok(beltUpdate.announcement?.includes(expected.message));
    assert.ok(reviewUpdate.announcement?.includes(expected.message));
  }

  if (expected.note !== null) {
    assert.ok(beltUpdate.main.includes(expected.note));
    assert.ok(reviewUpdate.main.includes(expected.note));
    assert.ok(beltUpdate.announcement?.includes(expected.note));
    assert.ok(reviewUpdate.announcement?.includes(expected.note));
  } else {
    assert.ok(!beltUpdate.main.includes("Estimate:"));
    assert.ok(!reviewUpdate.main.includes("Estimate:"));
  }

  // Available actions match the confirmation mode in both views.
  const controls = beltFormControls(belt.view);
  const actions = reviewActions(review.view);
  assert.equal(controls.hasUpdateScore, true);

  if (expected.confirm === "click") {
    assert.equal(controls.hasLoad, true);
    assert.equal(controls.hasConfirmCheckbox, true);
    assert.equal(controls.hasWaiting, false);
    assert.deepEqual(actions, [
      CONFIRM_LOAD_WARNING_ACTION,
      RETURN_TO_SELECTION_ACTION,
    ]);
  } else if (expected.confirm === "waiting") {
    assert.equal(controls.hasLoad, false);
    assert.equal(controls.hasConfirmCheckbox, false);
    assert.equal(controls.hasWaiting, true);
    assert.deepEqual(actions, []);
    assert.ok(reviewUpdate.main.includes("Waiting for a person to be present"));
  } else {
    assert.equal(controls.hasLoad, true);
    assert.equal(controls.hasConfirmCheckbox, false);
    assert.equal(controls.hasWaiting, false);
    assert.deepEqual(actions, [RETURN_TO_SELECTION_ACTION]);
  }
}

test("belt preview and standalone confirmation review agree through rounding, capacity correction, and absent crossing", () => {
  const initialScore = calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    totalContext: 100_000,
  });
  let currentBelt = baseBeltInput("req-0", initialScore, {
    estimate: false,
    personPresent: true,
  });

  // Observation 1: 74.96 rounds half up to 75 -> strong warning, person present.
  const obs1Score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 29_784, loaded: true }],
    totalContext: 100_000,
  });
  assert.equal(obs1Score.rawScore, 74.96);
  const obs1Options = {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
  };
  const belt1 = refreshWarningPreview(currentBelt, {
    requestId: "req-1",
    score: obs1Score,
    options: obs1Options,
  });
  const review1Input = {
    proposal: { proposalId: "prop-1", items: REVIEW_ITEMS },
    score: obs1Score,
    options: obs1Options,
  };
  const review1 = createWarningConfirmationReview(review1Input);

  assertAgreement(belt1, review1, {
    score: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    note: "Estimate: item sizes are estimated and context size uses your setting.",
    confirm: "click",
  });

  // Stale belt request ID cannot stand in for req-1.
  assert.equal(
    readLoadRequest(
      { request: ["req-0"], item: ["tool-alpha"], confirmed: ["yes"] },
      belt1.input,
    ).ok,
    false,
  );
  // Missing confirmation is rejected at 75.
  assert.equal(
    readLoadRequest({ request: ["req-1"], item: ["tool-alpha"] }, belt1.input)
      .ok,
    false,
  );
  // Current request ID with confirmation is accepted as data only.
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-1"], item: ["tool-alpha"], confirmed: ["yes"] },
      belt1.input,
    ),
    { ok: true, items: ["tool-alpha"] },
  );

  // Return to selection works on the standalone review and grants no load.
  const review1ConfirmValues = reviewFormValues(
    review1.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const review1ReturnValues = reviewFormValues(
    review1.view,
    RETURN_TO_SELECTION_ACTION,
  );
  const returned1 = readWarningConfirmationResponse(
    review1ReturnValues,
    review1Input,
  );
  assert.equal(returned1.status, "return-to-selection");
  assert.equal(returned1.proposalId, "prop-1");
  assert.equal(returned1.proposalToken, review1.proposalToken);
  assert.equal("mayLoad" in returned1, false);
  assert.equal("loaded" in returned1, false);
  assert.equal("allowed" in returned1, false);

  // Reusing the same belt request ID for a refreshed observation is rejected.
  assert.throws(
    () =>
      refreshWarningPreview(belt1.input, {
        requestId: "req-1",
        score: obs1Score,
        options: obs1Options,
      }),
    TypeError,
  );

  // Observation 2: capacity correction drops the score below 75 (74.9 -> slow-down).
  const obs2Score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 29_784, loaded: true }],
    totalContext: 100_100,
  });
  assert.ok(obs2Score.rawScore !== null && obs2Score.rawScore < 74.95);
  const obs2Options = {
    estimate: false,
    personPresent: true,
    usageBasis: "reported",
    contextBasis: "free-space",
  };
  const belt2 = refreshWarningPreview(belt1.input, {
    requestId: "req-2",
    score: obs2Score,
    options: obs2Options,
  });
  const review2Input = {
    proposal: { proposalId: "prop-2", items: REVIEW_ITEMS },
    score: obs2Score,
    options: obs2Options,
  };
  const review2 = createWarningConfirmationReview(review2Input);

  assertAgreement(belt2, review2, {
    score: "74.9",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    note: null,
    confirm: "none",
  });

  // Stale belt request ID from observation 1 cannot stand in for observation 2.
  assert.equal(
    readLoadRequest(
      { request: ["req-1"], item: ["tool-alpha"], confirmed: ["yes"] },
      belt2.input,
    ).ok,
    false,
  );
  // Stale standalone review confirmation from observation 1 redisplays.
  const staleReview2 = readWarningConfirmationResponse(
    review1ConfirmValues,
    review2Input,
  );
  assert.equal(staleReview2.status, "redisplay");
  assert.equal(staleReview2.reason, "stale-proposal");

  // Return to selection also works at slow-down.
  const returned2 = readWarningConfirmationResponse(
    reviewFormValues(review2.view, RETURN_TO_SELECTION_ACTION),
    review2Input,
  );
  assert.equal(returned2.status, "return-to-selection");
  assert.equal("mayLoad" in returned2, false);
  assert.equal("loaded" in returned2, false);

  // Observation 3: crosses 75 again with nobody present -> waiting.
  const obs3Score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 29_784, loaded: true }],
    totalContext: 99_950,
  });
  assert.equal(obs3Score.display, "75");
  const obs3Options = {
    estimate: true,
    personPresent: false,
  };
  const belt3 = refreshWarningPreview(belt2.input, {
    requestId: "req-3",
    score: obs3Score,
    options: obs3Options,
  });
  const review3Input = {
    proposal: { proposalId: "prop-3", items: REVIEW_ITEMS },
    score: obs3Score,
    options: obs3Options,
  };
  const review3 = createWarningConfirmationReview(review3Input);

  assertAgreement(belt3, review3, {
    score: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    note: "Estimate: the agent did not report its context size.",
    confirm: "waiting",
  });

  // Neither stale nor current belt request IDs can load while nobody is present.
  for (const requestId of ["req-0", "req-1", "req-2", "req-3"]) {
    assert.equal(
      readLoadRequest(
        { request: [requestId], item: ["tool-alpha"], confirmed: ["yes"] },
        belt3.input,
      ).ok,
      false,
    );
  }
  // Standalone review remains waiting even if a prior confirmation token is posted.
  const waiting3 = readWarningConfirmationResponse(
    review1ConfirmValues,
    review3Input,
  );
  assert.equal(waiting3.status, "waiting");
  assert.equal(waiting3.reason, "person-absent");
  assert.equal("mayLoad" in waiting3, false);
  assert.equal("loaded" in waiting3, false);
  assert.deepEqual(reviewActions(waiting3.view), []);
});

test("belt preview and standalone confirmation review agree under custom thresholds", () => {
  const initialScore = scoreWithSettings(
    {
      items: [{ kind: "tool", tokens: 10_000, loaded: true }],
      totalContext: 100_000,
    },
    CUSTOM_SETTINGS,
  );
  const currentBelt = {
    requestId: "custom-0",
    name: "Custom threshold belt",
    items: CUSTOM_BELT_ITEMS,
    warning: describeScore(initialScore, {
      estimate: false,
      personPresent: true,
    }),
  };

  // Observation 1: 59.96 rounds half up to 60 (custom strong warning limit).
  const obs1Score = scoreWithSettings(
    {
      items: [{ kind: "tool", tokens: 23_784, loaded: true }],
      totalContext: 100_000,
    },
    CUSTOM_SETTINGS,
  );
  assert.ok(
    obs1Score.rawScore !== null &&
      obs1Score.rawScore > 59.95 &&
      obs1Score.rawScore < 60,
  );
  assert.equal(obs1Score.display, "60");
  const obs1Options = {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
  };
  const belt1 = refreshWarningPreview(currentBelt, {
    requestId: "custom-1",
    score: obs1Score,
    options: obs1Options,
  });
  const review1Input = {
    proposal: { proposalId: "custom-prop-1", items: REVIEW_ITEMS },
    score: obs1Score,
    options: obs1Options,
  };
  const review1 = createWarningConfirmationReview(review1Input);

  assertAgreement(belt1, review1, {
    score: "60",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    note: "Estimate: item sizes are estimated and context size uses your setting.",
    confirm: "click",
  });

  // Stale request ID is rejected; return to selection works cleanly.
  assert.equal(
    readLoadRequest(
      { request: ["custom-0"], item: ["tool-alpha"], confirmed: ["yes"] },
      belt1.input,
    ).ok,
    false,
  );
  const returned1 = readWarningConfirmationResponse(
    reviewFormValues(review1.view, RETURN_TO_SELECTION_ACTION),
    review1Input,
  );
  assert.equal(returned1.status, "return-to-selection");
  assert.equal("loaded" in returned1, false);

  // Observation 2: capacity correction brings score below 60 (59.8 -> slow-down).
  const obs2Score = scoreWithSettings(
    {
      items: [{ kind: "tool", tokens: 23_784, loaded: true }],
      totalContext: 100_200,
    },
    CUSTOM_SETTINGS,
  );
  const obs2Options = {
    estimate: false,
    personPresent: true,
  };
  const belt2 = refreshWarningPreview(belt1.input, {
    requestId: "custom-2",
    score: obs2Score,
    options: obs2Options,
  });
  const review2Input = {
    proposal: { proposalId: "custom-prop-2", items: REVIEW_ITEMS },
    score: obs2Score,
    options: obs2Options,
  };
  const review2 = createWarningConfirmationReview(review2Input);

  assertAgreement(belt2, review2, {
    score: "59.8",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    note: null,
    confirm: "none",
  });

  assert.equal(
    readLoadRequest(
      { request: ["custom-1"], item: ["tool-alpha"], confirmed: ["yes"] },
      belt2.input,
    ).ok,
    false,
  );

  // Observation 3: crosses 60 again with nobody present -> waiting.
  const obs3Score = scoreWithSettings(
    {
      items: [{ kind: "tool", tokens: 23_784, loaded: true }],
      totalContext: 99_950,
    },
    CUSTOM_SETTINGS,
  );
  assert.equal(obs3Score.display, "60");
  const obs3Options = {
    estimate: true,
    personPresent: false,
  };
  const belt3 = refreshWarningPreview(belt2.input, {
    requestId: "custom-3",
    score: obs3Score,
    options: obs3Options,
  });
  const review3Input = {
    proposal: { proposalId: "custom-prop-3", items: REVIEW_ITEMS },
    score: obs3Score,
    options: obs3Options,
  };
  const review3 = createWarningConfirmationReview(review3Input);

  assertAgreement(belt3, review3, {
    score: "60",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    note: "Estimate: the agent did not report its context size.",
    confirm: "waiting",
  });

  for (const requestId of ["custom-0", "custom-1", "custom-2", "custom-3"]) {
    assert.equal(
      readLoadRequest(
        { request: [requestId], item: ["tool-alpha"], confirmed: ["yes"] },
        belt3.input,
      ).ok,
      false,
    );
  }
  const waiting3 = readWarningConfirmationResponse(
    reviewFormValues(review1.view, CONFIRM_LOAD_WARNING_ACTION),
    review3Input,
  );
  assert.equal(waiting3.status, "waiting");
  assert.equal(waiting3.reason, "person-absent");
});
