import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import {
  accessibilityProblems,
  announceScoreChange,
} from "../packages/picker/src/accessibility.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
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

const TOTAL_CONTEXT = 100_000;
const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const DEFAULT_ESTIMATE_NOTE =
  "Estimate: the agent did not report its context size.";
const BREAKDOWN_ESTIMATE_NOTE =
  "Estimate: item sizes are estimated and context size uses your setting.";

const BREAKDOWN_ESTIMATE_OPTIONS = Object.freeze({
  estimate: true,
  usageBasis: "estimated",
  contextBasis: "user-setting",
});

// With 1 loaded tool, totalContext 100_000, and multiplier 5:
// rawScore = (1 + 5 * (tokens / 100_000) * 100) / 2 = 0.5 + tokens / 400.
function scoreForTokens(tokens, totalContext = TOTAL_CONTEXT) {
  const input = {
    items: [{ kind: "tool", tokens, loaded: true }],
    ...(totalContext === null ? {} : { totalContext }),
  };
  return calculateLoadScore(input);
}

function customScoreForTokens(tokens, settings) {
  return scoreWithSettings(
    {
      items: [{ kind: "tool", tokens, loaded: true }],
      totalContext: TOTAL_CONTEXT,
    },
    settings,
  );
}

function plainText(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function makeProposal(proposalId, name = "Alpha tool", version = "1.0.0") {
  return {
    proposalId,
    items: [{ id: "tool-alpha", kind: "tool", name, version }],
  };
}

function makeLoadedRows(tokens, name = "Alpha tool") {
  return [{ id: "tool-alpha", kind: "tool", name, tokens }];
}

function expectedConfirmStatusText(confirm) {
  if (confirm === "waiting") return "Waiting for a person to be present.";
  if (confirm === "click") return "Confirmation required.";
  return "No confirmation required.";
}

function assertAllSurfacesConsistent({
  proposalId,
  tokens,
  score,
  options,
  previousWarning,
  expectedDisplay,
  expectedLevel,
  expectedLabel,
  expectedSymbol,
  expectedMessage,
  expectedNote,
  expectedConfirm,
}) {
  const warning = describeScore(score, options);
  assert.equal(score.display, expectedDisplay);
  if (expectedDisplay !== "unknown") {
    assert.doesNotMatch(score.display, /\.0$/);
  }
  assert.equal(score.level, expectedLevel);

  assert.equal(warning.score, expectedDisplay);
  assert.equal(warning.level, expectedLevel);
  assert.equal(warning.label, expectedLabel);
  assert.equal(warning.symbol, expectedSymbol);
  assert.equal(warning.message, expectedMessage);
  assert.equal(warning.note, expectedNote);
  assert.equal(warning.confirm, expectedConfirm);

  // 1. Score warning text & score-change announcement
  const warningText = scoreWarningText(warning);
  const expectedText = [
    expectedDisplay,
    expectedLabel,
    expectedMessage,
    expectedNote,
  ]
    .filter((part) => part !== null)
    .join(" ");
  assert.equal(warningText, expectedText);

  const announcement = announceScoreChange(previousWarning, warning);
  const expectedAnnouncement =
    previousWarning !== null &&
    scoreWarningText(previousWarning) === warningText
      ? null
      : `Load score ${warningText}`;
  assert.equal(announcement, expectedAnnouncement);

  // Pure authorization helper reflects confirmation requirement without side effects.
  if (expectedConfirm === "none") {
    assert.equal(mayLoad(warning, false), true);
  } else if (expectedConfirm === "click") {
    assert.equal(mayLoad(warning, false), false);
    assert.equal(mayLoad(warning, true), true);
  } else {
    assert.equal(mayLoad(warning, false), false);
    assert.equal(mayLoad(warning, true), false);
  }

  // 2. Confirmation review surface
  const reviewInput = {
    proposal: makeProposal(proposalId),
    score,
    options,
  };
  const review = createWarningConfirmationReview(reviewInput);
  assert.deepEqual(accessibilityProblems(review.view), []);
  assert.deepEqual(review.warning, warning);

  const reviewHtml = renderNodes(review.view.body);
  const reviewText = plainText(reviewHtml);
  const reviewUpdate = renderUpdate(review.view);

  assert.match(reviewHtml, new RegExp(`<dd>${expectedDisplay}</dd>`));
  assert.ok(reviewText.includes(`${expectedSymbol} ${expectedLabel}`));
  if (expectedMessage === null) {
    assert.ok(!reviewText.includes(WARNING_MESSAGE));
    assert.ok(!reviewText.includes(SLOW_DOWN_MESSAGE));
  } else {
    assert.ok(reviewText.includes(expectedMessage));
  }
  if (expectedNote === null) {
    assert.ok(!reviewText.includes("Estimate:"));
  } else {
    assert.ok(reviewText.includes(expectedNote));
  }

  const expectedReviewAnnouncement = [
    `Score ${expectedDisplay}, ${expectedSymbol} ${expectedLabel}.`,
    expectedMessage,
    expectedNote,
    expectedConfirmStatusText(expectedConfirm),
  ]
    .filter((part) => part !== null)
    .join(" ");
  assert.equal(review.view.announcement, expectedReviewAnnouncement);
  assert.equal(reviewUpdate.announcement, expectedReviewAnnouncement);

  if (expectedConfirm === "click") {
    assert.deepEqual(actionsInView(review.view), [
      CONFIRM_LOAD_WARNING_ACTION,
      RETURN_TO_SELECTION_ACTION,
    ]);
    assert.doesNotMatch(reviewText, /Waiting for a person/);
  } else if (expectedConfirm === "waiting") {
    assert.deepEqual(actionsInView(review.view), []);
    assert.match(reviewText, /Waiting for a person to be present/i);
    assert.doesNotMatch(reviewHtml, /confirm-load-warning/);
  } else {
    assert.deepEqual(actionsInView(review.view), [RETURN_TO_SELECTION_ACTION]);
    assert.doesNotMatch(reviewText, /Waiting for a person/);
    assert.doesNotMatch(reviewHtml, /confirm-load-warning/);
  }

  // 3. Loaded items view surface
  const loadedView = loadedItemsView(
    {
      loaded: makeLoadedRows(tokens),
      staying: [],
      warning,
    },
    announcement ?? undefined,
  );
  assert.deepEqual(accessibilityProblems(loadedView), []);

  const loadedHtml = renderNodes(loadedView.body);
  const loadedText = plainText(loadedHtml);
  const loadedPage = renderPage(loadedView);
  const loadedUpdate = renderUpdate(loadedView);

  assert.ok(
    loadedText.includes(
      `${expectedSymbol} ${expectedLabel} ${expectedDisplay}`,
    ),
    `expected "${expectedSymbol} ${expectedLabel} ${expectedDisplay}" in "${loadedText}"`,
  );
  if (expectedMessage === null) {
    assert.ok(!loadedText.includes(WARNING_MESSAGE));
    assert.ok(!loadedText.includes(SLOW_DOWN_MESSAGE));
  } else {
    assert.ok(loadedText.includes(expectedMessage));
  }
  if (expectedNote === null) {
    assert.ok(!loadedText.includes("Estimate:"));
  } else {
    assert.ok(loadedText.includes(expectedNote));
  }

  assert.equal(loadedView.announcement, expectedAnnouncement);
  assert.equal(loadedUpdate.announcement, expectedAnnouncement);
  const expectedLiveText =
    expectedAnnouncement === null ? "" : escapeHtml(expectedAnnouncement);
  assert.ok(
    loadedPage.includes(
      `<div id="announcement" aria-live="polite" aria-atomic="true">${expectedLiveText}</div>`,
    ),
  );

  return { warning, review, reviewInput };
}

const BOUNDARY_POINTS = [
  {
    name: "24.94 -> 24.9 Good",
    tokens: 9_776,
    rawScore: 24.94,
    display: "24.9",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
  },
  {
    name: "24.95 -> 25 Warning",
    tokens: 9_780,
    rawScore: 24.95,
    display: "25",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
  },
  {
    name: "24.96 -> 25 Warning",
    tokens: 9_784,
    rawScore: 24.96,
    display: "25",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
  },
  {
    name: "49.94 -> 49.9 Warning",
    tokens: 19_776,
    rawScore: 49.94,
    display: "49.9",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
  },
  {
    name: "49.95 -> 50 Slow down",
    tokens: 19_780,
    rawScore: 49.95,
    display: "50",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
  },
  {
    name: "49.96 -> 50 Slow down",
    tokens: 19_784,
    rawScore: 49.96,
    display: "50",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
  },
  {
    name: "74.94 -> 74.9 Slow down",
    tokens: 29_776,
    rawScore: 74.94,
    display: "74.9",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
  },
  {
    name: "74.95 -> 75 Strong warning",
    tokens: 29_780,
    rawScore: 74.95,
    display: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
  },
  {
    name: "74.96 -> 75 Strong warning",
    tokens: 29_784,
    rawScore: 74.96,
    display: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
  },
];

const REPRESENTATIVE_BY_LEVEL = {
  good: BOUNDARY_POINTS[0],
  warning: BOUNDARY_POINTS[1],
  "slow-down": BOUNDARY_POINTS[4],
  "strong-warning": BOUNDARY_POINTS[7],
};

const LEVEL_ORDER = ["good", "warning", "slow-down", "strong-warning"];

test("half-up boundaries match across warning text, confirmation review, and loaded items view", () => {
  const symbols = new Set();
  const labels = new Set();
  let previousWarning = null;

  for (const point of BOUNDARY_POINTS) {
    const score = scoreForTokens(point.tokens);
    assert.ok(
      Math.abs(score.rawScore - point.rawScore) < 1e-12,
      `${point.name}: expected rawScore ${point.rawScore}, got ${score.rawScore}`,
    );

    const { warning } = assertAllSurfacesConsistent({
      proposalId: `boundary-${point.tokens}`,
      tokens: point.tokens,
      score,
      options: { estimate: false, personPresent: true },
      previousWarning,
      expectedDisplay: point.display,
      expectedLevel: point.level,
      expectedLabel: point.label,
      expectedSymbol: point.symbol,
      expectedMessage: point.message,
      expectedNote: null,
      expectedConfirm: point.level === "strong-warning" ? "click" : "none",
    });

    symbols.add(warning.symbol);
    labels.add(warning.label);
    previousWarning = warning;
  }

  assert.equal(symbols.size, 4);
  assert.equal(labels.size, 4);
});

test("skip-level updates and returns stay consistent across all surfaces for present and absent people", async (t) => {
  for (let fromIdx = 0; fromIdx < LEVEL_ORDER.length; fromIdx += 1) {
    for (let toIdx = 0; toIdx < LEVEL_ORDER.length; toIdx += 1) {
      if (Math.abs(fromIdx - toIdx) < 2) continue;

      for (const personPresent of [true, false]) {
        const fromLevel = LEVEL_ORDER[fromIdx];
        const toLevel = LEVEL_ORDER[toIdx];
        const from = REPRESENTATIVE_BY_LEVEL[fromLevel];
        const to = REPRESENTATIVE_BY_LEVEL[toLevel];
        const label = `${fromLevel} -> ${toLevel} -> ${fromLevel} (${personPresent ? "present" : "absent"})`;

        await t.test(label, () => {
          const options = { estimate: false, personPresent };
          const confirmFor = (level) =>
            level !== "strong-warning"
              ? "none"
              : personPresent
                ? "click"
                : "waiting";

          const step1 = assertAllSurfacesConsistent({
            proposalId: `skip-${fromLevel}-${toLevel}-1`,
            tokens: from.tokens,
            score: scoreForTokens(from.tokens),
            options,
            previousWarning: null,
            expectedDisplay: from.display,
            expectedLevel: from.level,
            expectedLabel: from.label,
            expectedSymbol: from.symbol,
            expectedMessage: from.message,
            expectedNote: null,
            expectedConfirm: confirmFor(from.level),
          });

          const step2 = assertAllSurfacesConsistent({
            proposalId: `skip-${fromLevel}-${toLevel}-2`,
            tokens: to.tokens,
            score: scoreForTokens(to.tokens),
            options,
            previousWarning: step1.warning,
            expectedDisplay: to.display,
            expectedLevel: to.level,
            expectedLabel: to.label,
            expectedSymbol: to.symbol,
            expectedMessage: to.message,
            expectedNote: null,
            expectedConfirm: confirmFor(to.level),
          });

          assertAllSurfacesConsistent({
            proposalId: `skip-${fromLevel}-${toLevel}-3`,
            tokens: from.tokens,
            score: scoreForTokens(from.tokens),
            options,
            previousWarning: step2.warning,
            expectedDisplay: from.display,
            expectedLevel: from.level,
            expectedLabel: from.label,
            expectedSymbol: from.symbol,
            expectedMessage: from.message,
            expectedNote: null,
            expectedConfirm: confirmFor(from.level),
          });
        });
      }
    }
  }
});

test("transitions through unknown and zero capacity keep estimate labels and confirmation consistent", () => {
  const strong = REPRESENTATIVE_BY_LEVEL["strong-warning"];
  const good = REPRESENTATIVE_BY_LEVEL.good;

  const estimatedPresent = { estimate: true, personPresent: true };
  const estimatedAbsent = { estimate: true, personPresent: false };

  // Start at strong warning (estimated) with person present
  const s1 = assertAllSurfacesConsistent({
    proposalId: "unknown-1",
    tokens: strong.tokens,
    score: scoreForTokens(strong.tokens),
    options: estimatedPresent,
    previousWarning: null,
    expectedDisplay: "75",
    expectedLevel: "strong-warning",
    expectedLabel: "Strong warning",
    expectedSymbol: "!!",
    expectedMessage: SLOW_DOWN_MESSAGE,
    expectedNote: DEFAULT_ESTIMATE_NOTE,
    expectedConfirm: "click",
  });

  // Lose context capacity -> unknown
  const unknownScore = scoreForTokens(strong.tokens, null);
  assert.equal(unknownScore.contextCapacity, null);
  const s2 = assertAllSurfacesConsistent({
    proposalId: "unknown-2",
    tokens: strong.tokens,
    score: unknownScore,
    options: estimatedPresent,
    previousWarning: s1.warning,
    expectedDisplay: "unknown",
    expectedLevel: null,
    expectedLabel: "Unknown",
    expectedSymbol: "?",
    expectedMessage: null,
    expectedNote: `The context size is not known, so there is no score. ${DEFAULT_ESTIMATE_NOTE}`,
    expectedConfirm: "none",
  });

  // Known zero capacity -> unknown with zero-capacity explanation
  const zeroScore = scoreForTokens(strong.tokens, 0);
  assert.equal(zeroScore.contextCapacity, 0);
  const s3 = assertAllSurfacesConsistent({
    proposalId: "unknown-3",
    tokens: strong.tokens,
    score: zeroScore,
    options: { ...BREAKDOWN_ESTIMATE_OPTIONS, personPresent: true },
    previousWarning: s2.warning,
    expectedDisplay: "unknown",
    expectedLevel: null,
    expectedLabel: "Unknown",
    expectedSymbol: "?",
    expectedMessage: null,
    expectedNote: `No context space remains, so there is no score. ${BREAKDOWN_ESTIMATE_NOTE}`,
    expectedConfirm: "none",
  });

  // Return to strong warning with nobody present -> waiting
  const s4 = assertAllSurfacesConsistent({
    proposalId: "unknown-4",
    tokens: strong.tokens,
    score: scoreForTokens(strong.tokens),
    options: estimatedAbsent,
    previousWarning: s3.warning,
    expectedDisplay: "75",
    expectedLevel: "strong-warning",
    expectedLabel: "Strong warning",
    expectedSymbol: "!!",
    expectedMessage: SLOW_DOWN_MESSAGE,
    expectedNote: DEFAULT_ESTIMATE_NOTE,
    expectedConfirm: "waiting",
  });

  // Drop directly from strong warning to Good while absent -> clears waiting
  assertAllSurfacesConsistent({
    proposalId: "unknown-5",
    tokens: good.tokens,
    score: scoreForTokens(good.tokens),
    options: estimatedAbsent,
    previousWarning: s4.warning,
    expectedDisplay: "24.9",
    expectedLevel: "good",
    expectedLabel: "Good",
    expectedSymbol: "+",
    expectedMessage: null,
    expectedNote: DEFAULT_ESTIMATE_NOTE,
    expectedConfirm: "none",
  });
});

test("custom threshold renders two nearby raw scores with identical display consistently", () => {
  const settings = Object.freeze({
    warning: 20,
    slowDown: 40,
    strongWarning: 60.1,
    multiplier: 5,
  });

  // 23_816 -> 60.04 ("60"), 23_820 -> 60.05 ("60.1"), 23_856 -> 60.14 ("60.1")
  const justBelow = customScoreForTokens(23_816, settings);
  const lowCollision = customScoreForTokens(23_820, settings);
  const highCollision = customScoreForTokens(23_856, settings);
  const goodControl = customScoreForTokens(7_776, settings); // 19.94 -> "19.9"

  assert.ok(Math.abs(justBelow.rawScore - 60.04) < 1e-12);
  assert.ok(Math.abs(lowCollision.rawScore - 60.05) < 1e-12);
  assert.ok(Math.abs(highCollision.rawScore - 60.14) < 1e-12);
  assert.notEqual(lowCollision.rawScore, highCollision.rawScore);
  assert.equal(justBelow.display, "60");
  assert.equal(justBelow.level, "slow-down");
  assert.equal(lowCollision.display, "60.1");
  assert.equal(highCollision.display, "60.1");
  assert.equal(lowCollision.level, "strong-warning");
  assert.equal(highCollision.level, "strong-warning");

  for (const personPresent of [true, false]) {
    const options = { ...BREAKDOWN_ESTIMATE_OPTIONS, personPresent };
    const confirm = personPresent ? "click" : "waiting";

    const rGood = assertAllSurfacesConsistent({
      proposalId: "custom-good",
      tokens: 7_776,
      score: goodControl,
      options,
      previousWarning: null,
      expectedDisplay: "19.9",
      expectedLevel: "good",
      expectedLabel: "Good",
      expectedSymbol: "+",
      expectedMessage: null,
      expectedNote: BREAKDOWN_ESTIMATE_NOTE,
      expectedConfirm: "none",
    });

    // Skip directly from Good (19.9) to Strong warning (60.1) via 60.05
    const rLow = assertAllSurfacesConsistent({
      proposalId: "custom-collision-low",
      tokens: 23_820,
      score: lowCollision,
      options,
      previousWarning: rGood.warning,
      expectedDisplay: "60.1",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedSymbol: "!!",
      expectedMessage: SLOW_DOWN_MESSAGE,
      expectedNote: BREAKDOWN_ESTIMATE_NOTE,
      expectedConfirm: confirm,
    });

    // Move to nearby raw score 60.14 that displays identically as "60.1":
    // warning text matches and score-change announcement stays quiet.
    const rHigh = assertAllSurfacesConsistent({
      proposalId: "custom-collision-high",
      tokens: 23_856,
      score: highCollision,
      options,
      previousWarning: rLow.warning,
      expectedDisplay: "60.1",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedSymbol: "!!",
      expectedMessage: SLOW_DOWN_MESSAGE,
      expectedNote: BREAKDOWN_ESTIMATE_NOTE,
      expectedConfirm: confirm,
    });

    assert.equal(
      scoreWarningText(rLow.warning),
      scoreWarningText(rHigh.warning),
    );
    assert.equal(announceScoreChange(rLow.warning, rHigh.warning), null);

    // Return to Good (19.9)
    assertAllSurfacesConsistent({
      proposalId: "custom-return",
      tokens: 7_776,
      score: goodControl,
      options,
      previousWarning: rHigh.warning,
      expectedDisplay: "19.9",
      expectedLevel: "good",
      expectedLabel: "Good",
      expectedSymbol: "+",
      expectedMessage: null,
      expectedNote: BREAKDOWN_ESTIMATE_NOTE,
      expectedConfirm: "none",
    });
  }
});

test("requires a fresh confirmation response for the current strong warning", () => {
  const strongScore = scoreForTokens(29_780); // 74.95 -> "75"
  const goodScore = scoreForTokens(9_776); // 24.94 -> "24.9"
  const unknownScore = scoreForTokens(29_780, null);

  const initialInput = {
    proposal: makeProposal("roundtrip-1"),
    score: strongScore,
    options: { estimate: false, personPresent: true },
  };
  const initialReview = createWarningConfirmationReview(initialInput);
  const initialConfirm = formValuesForAction(
    initialReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );

  // Stale response cannot confirm after dropping to Good.
  const atGood = readWarningConfirmationResponse(initialConfirm, {
    ...initialInput,
    score: goodScore,
  });
  assert.equal(atGood.status, "redisplay");
  assert.equal(atGood.reason, "stale-proposal");
  assert.deepEqual(actionsInView(atGood.view), [RETURN_TO_SELECTION_ACTION]);

  // Stale response cannot confirm during unknown capacity.
  const atUnknown = readWarningConfirmationResponse(initialConfirm, {
    ...initialInput,
    score: unknownScore,
  });
  assert.equal(atUnknown.status, "redisplay");
  assert.equal(atUnknown.reason, "stale-proposal");

  // Returning to 75 with an estimate change alters the token and forces redisplay.
  const estimatedInput = {
    proposal: makeProposal("roundtrip-1"),
    score: strongScore,
    options: { estimate: true, personPresent: true },
  };
  const staleAfterEstimate = readWarningConfirmationResponse(
    initialConfirm,
    estimatedInput,
  );
  assert.equal(staleAfterEstimate.status, "redisplay");
  assert.equal(staleAfterEstimate.reason, "stale-proposal");

  // Returning to 75 with a new proposalId also rejects the earlier token.
  const freshInput = {
    proposal: makeProposal("roundtrip-2"),
    score: strongScore,
    options: { estimate: false, personPresent: true },
  };
  const staleAfterNewProposal = readWarningConfirmationResponse(
    initialConfirm,
    freshInput,
  );
  assert.equal(staleAfterNewProposal.status, "redisplay");
  assert.equal(staleAfterNewProposal.reason, "stale-proposal");

  // When nobody is present, even a forged current token stays waiting.
  const absentInput = {
    ...freshInput,
    options: { estimate: false, personPresent: false },
  };
  const absentReview = createWarningConfirmationReview(absentInput);
  const forgedWhenAbsent = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [absentReview.proposalId],
      proposalToken: [absentReview.proposalToken],
    },
    absentInput,
  );
  assert.equal(forgedWhenAbsent.status, "waiting");
  assert.equal(forgedWhenAbsent.reason, "person-absent");
  assert.deepEqual(actionsInView(forgedWhenAbsent.view), []);

  // A fresh response for the current strong warning succeeds as presentation only.
  const freshReview = createWarningConfirmationReview(freshInput);
  const freshConfirm = formValuesForAction(
    freshReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const confirmed = readWarningConfirmationResponse(freshConfirm, freshInput);
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.proposalId, "roundtrip-2");
  assert.equal(confirmed.proposalToken, freshReview.proposalToken);
  assert.equal("mayLoad" in confirmed, false);
  assert.equal("allowed" in confirmed, false);
  assert.equal("loaded" in confirmed, false);
  assert.deepEqual(accessibilityProblems(confirmed.view), []);
});
