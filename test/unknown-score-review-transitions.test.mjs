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
import { summarizeWarningUnknownIntervals } from "../packages/picker/src/warning-unknown-intervals.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";

const presentOptions = { estimate: false, personPresent: true };
const absentOptions = { estimate: false, personPresent: false };
const unknownPresentOptions = { estimate: true, personPresent: true };
const unknownAbsentOptions = { estimate: true, personPresent: false };

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function scoreAt(score) {
  return calculateLoadScore({
    items: loadedTools(1, 12_400),
    totalContext: 100_000,
    multiplier: (score * 2 - 1) / 12.4,
  });
}

function unknownScore() {
  return calculateLoadScore({ items: loadedTools(1, 100) });
}

function defaultProposal(proposalId = "prop-gap") {
  return {
    proposalId,
    items: [
      { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
      { id: "skill-b", kind: "skill", name: "Beta", version: "2.1.0" },
    ],
  };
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

function assertNoExecutionFields(result) {
  assert.equal("mayLoad" in result, false);
  assert.equal("allowed" in result, false);
  assert.equal("loaded" in result, false);
}

function assertReviewScreen(
  review,
  { score, level, label, symbol, message, confirm, actions },
) {
  const rendered = renderUpdate(review.view);
  assert.equal(review.warning.score, score);
  assert.equal(review.warning.level, level);
  assert.equal(review.warning.label, label);
  assert.equal(review.warning.symbol, symbol);
  assert.equal(review.warning.message, message);
  assert.equal(review.warning.confirm, confirm);

  assert.match(rendered.main, new RegExp(`<dd>${score}</dd>`));
  const htmlSymbol = symbol.replaceAll(">", "&gt;");
  assert.ok(
    rendered.main.includes(`${htmlSymbol} ${label}`),
    `Expected visible level text "${symbol} ${label}"`,
  );
  if (message !== null) {
    assert.ok(rendered.main.includes(message), `Expected message "${message}"`);
  } else {
    assert.ok(!rendered.main.includes(SLOW_DOWN_MESSAGE));
    assert.ok(!rendered.main.includes(WARNING_MESSAGE));
  }
  assert.deepEqual(actionsInView(review.view), actions);
  assert.deepEqual(accessibilityProblems(review.view), []);
  return rendered;
}

function assertUnknownDistinctFromGood(warning, view) {
  assert.equal(warning.score, "unknown");
  assert.equal(warning.level, null);
  assert.equal(warning.label, "Unknown");
  assert.equal(warning.symbol, "?");
  assert.notEqual(warning.symbol, "+");
  assert.notEqual(warning.label, "Good");
  assert.equal(warning.confirm, "none");
  assert.match(
    warning.note ?? "",
    /The context size is not known, so there is no score\./,
  );
  const rendered = renderUpdate(view);
  assert.ok(rendered.main.includes("? Unknown"));
  assert.ok(!rendered.main.includes("+ Good"));
  assert.ok(!rendered.main.includes(CONFIRM_LOAD_WARNING_ACTION));
}

test("known -> unknown -> known returns match across 25, 50, and 75 cutoffs for the same proposal", () => {
  const cutoffCases = [
    {
      name: "below 25 (24.94 -> 24.9 Good)",
      afterRaw: 24.94,
      expected: {
        score: "24.9",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
        summaryConfirmNote: "No confirmation click is required.",
      },
    },
    {
      name: "above 25 (24.96 -> 25 Warning)",
      afterRaw: 24.96,
      expected: {
        score: "25",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: WARNING_MESSAGE,
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
        summaryConfirmNote: "No confirmation click is required.",
      },
    },
    {
      name: "below 50 (49.94 -> 49.9 Warning)",
      afterRaw: 49.94,
      expected: {
        score: "49.9",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: WARNING_MESSAGE,
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
        summaryConfirmNote: "No confirmation click is required.",
      },
    },
    {
      name: "above 50 (49.96 -> 50 Slow down)",
      afterRaw: 49.96,
      expected: {
        score: "50",
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        message: SLOW_DOWN_MESSAGE,
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
        summaryConfirmNote: "No confirmation click is required.",
      },
    },
    {
      name: "below 75 (74.94 -> 74.9 Slow down)",
      afterRaw: 74.94,
      expected: {
        score: "74.9",
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        message: SLOW_DOWN_MESSAGE,
        confirm: "none",
        actions: [RETURN_TO_SELECTION_ACTION],
        summaryConfirmNote: "No confirmation click is required.",
      },
    },
    {
      name: "above 75 (74.96 -> 75 Strong warning)",
      afterRaw: 74.96,
      expected: {
        score: "75",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        confirm: "click",
        actions: [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION],
        summaryConfirmNote: "A person must confirm before loading.",
      },
    },
  ];

  const proposal = defaultProposal("prop-cutoffs");
  const beforeScore = scoreAt(24.94);

  for (const { name, afterRaw, expected } of cutoffCases) {
    const midScore = unknownScore();
    const afterScore = scoreAt(afterRaw);

    const beforeInput = {
      proposal,
      score: beforeScore,
      options: presentOptions,
    };
    const midInput = {
      proposal,
      score: midScore,
      options: unknownPresentOptions,
    };
    const afterInput = { proposal, score: afterScore, options: presentOptions };

    const beforeReview = createWarningConfirmationReview(beforeInput);
    const midReview = createWarningConfirmationReview(midInput);
    const afterReview = createWarningConfirmationReview(afterInput);

    assertReviewScreen(beforeReview, {
      score: "24.9",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      confirm: "none",
      actions: [RETURN_TO_SELECTION_ACTION],
    });
    assertUnknownDistinctFromGood(midReview.warning, midReview.view);
    assert.deepEqual(actionsInView(midReview.view), [
      RETURN_TO_SELECTION_ACTION,
    ]);
    assertReviewScreen(afterReview, expected);

    assert.notEqual(
      midReview.proposalToken,
      beforeReview.proposalToken,
      `${name}: unknown token must differ from prior Good token`,
    );
    assert.notEqual(
      midReview.proposalToken,
      afterReview.proposalToken,
      `${name}: unknown token must differ from recovered token`,
    );

    const summary = summarizeWarningUnknownIntervals([
      { score: beforeScore, options: presentOptions },
      { score: midScore, options: unknownPresentOptions },
      { score: afterScore, options: presentOptions },
    ]);

    assert.equal(summary.hasUnknowns, true);
    assert.equal(summary.unknownCount, 1);
    assert.equal(summary.knownCount, 2);
    assert.equal(summary.intervals.length, 1);
    assert.deepEqual(summary.previews[0], beforeReview.warning);
    assert.deepEqual(summary.previews[1], midReview.warning);
    assert.deepEqual(summary.previews[2], afterReview.warning);

    const [interval] = summary.intervals;
    assert.equal(interval.kind, "middle");
    assert.equal(interval.beforeIndex, 0);
    assert.equal(interval.afterIndex, 2);
    assert.equal(interval.unknownCount, 1);
    assert.deepEqual(interval.before, beforeReview.warning);
    assert.deepEqual(interval.after, afterReview.warning);
    assert.equal(interval.sameDisplayValue, afterRaw === 24.94);
    assert.equal(interval.levelChangedAcrossGap, expected.level !== "good");

    for (const text of [
      interval.summaryText,
      summary.visibleText,
      summary.announcement,
    ]) {
      assert.match(text, /Last known score before gap: 24\.9 Good/);
      assert.match(text, /1 preview could not be scored\./);
      assert.ok(
        text.includes(
          `First known score after gap: ${expected.score} ${expected.label}`,
        ),
        `${name}: expected recovered score and level text in "${text}"`,
      );
      if (expected.message !== null) {
        assert.ok(text.includes(expected.message), `${name}: expected copy`);
      } else {
        assert.ok(!text.includes(SLOW_DOWN_MESSAGE));
        assert.ok(!text.includes(WARNING_MESSAGE));
      }
      assert.ok(
        text.includes(
          `At the first known score after this gap: ${expected.summaryConfirmNote}`,
        ),
        `${name}: expected confirmation note in "${text}"`,
      );
      assert.match(
        text,
        /It is not known when any level change happened during the gap\./,
      );
    }

    const forgedConfirmOnUnknown = readWarningConfirmationResponse(
      {
        action: [CONFIRM_LOAD_WARNING_ACTION],
        proposalId: [midReview.proposalId],
        proposalToken: [midReview.proposalToken],
      },
      midInput,
    );
    assert.equal(forgedConfirmOnUnknown.status, "redisplay");
    assert.equal(forgedConfirmOnUnknown.reason, "confirmation-not-required");
    assertNoExecutionFields(forgedConfirmOnUnknown);

    if (expected.confirm === "click") {
      const confirmValues = formValuesForAction(
        afterReview.view,
        CONFIRM_LOAD_WARNING_ACTION,
      );
      const confirmed = readWarningConfirmationResponse(
        confirmValues,
        afterInput,
      );
      assert.equal(confirmed.status, "confirmed");
      assert.equal(confirmed.proposalToken, afterReview.proposalToken);
      assertNoExecutionFields(confirmed);
    } else {
      const forgedAfter = readWarningConfirmationResponse(
        {
          action: [CONFIRM_LOAD_WARNING_ACTION],
          proposalId: [afterReview.proposalId],
          proposalToken: [afterReview.proposalToken],
        },
        afterInput,
      );
      assert.equal(forgedAfter.status, "redisplay");
      assert.equal(forgedAfter.reason, "confirmation-not-required");
      assertNoExecutionFields(forgedAfter);
    }
  }
});

test("unknown score stays distinguishable from Good when returning to Good", () => {
  const proposal = defaultProposal("prop-good-gap-good");
  const goodScore = scoreAt(24.94);
  const gapScore = unknownScore();

  const beforeReview = createWarningConfirmationReview({
    proposal,
    score: goodScore,
    options: presentOptions,
  });
  const gapReview = createWarningConfirmationReview({
    proposal,
    score: gapScore,
    options: unknownPresentOptions,
  });
  const afterReview = createWarningConfirmationReview({
    proposal,
    score: goodScore,
    options: presentOptions,
  });

  const summary = summarizeWarningUnknownIntervals([
    { score: goodScore, options: presentOptions },
    { score: gapScore, options: unknownPresentOptions },
    { score: goodScore, options: presentOptions },
  ]);

  assert.equal(summary.hasUnknowns, true);
  assert.equal(summary.unknownCount, 1);
  assert.equal(summary.knownCount, 2);
  assert.equal(summary.previews[0].level, "good");
  assert.equal(summary.previews[1].level, null);
  assert.equal(summary.previews[2].level, "good");
  assert.deepEqual(summary.previews[0], beforeReview.warning);
  assert.deepEqual(summary.previews[1], gapReview.warning);
  assert.deepEqual(summary.previews[2], afterReview.warning);
  assert.equal(summary.intervals[0].sameDisplayValue, true);
  assert.equal(summary.intervals[0].levelChangedAcrossGap, false);
  assertUnknownDistinctFromGood(summary.previews[1], gapReview.view);

  const distinctSymbols = new Set([
    createWarningConfirmationReview({
      proposal,
      score: scoreAt(24.94),
      options: presentOptions,
    }).warning.symbol,
    createWarningConfirmationReview({
      proposal,
      score: scoreAt(24.96),
      options: presentOptions,
    }).warning.symbol,
    createWarningConfirmationReview({
      proposal,
      score: scoreAt(49.96),
      options: presentOptions,
    }).warning.symbol,
    createWarningConfirmationReview({
      proposal,
      score: scoreAt(74.96),
      options: presentOptions,
    }).warning.symbol,
    gapReview.warning.symbol,
  ]);
  assert.equal(distinctSymbols.size, 5);
});

test("both presence states align between interval summary and review snapshot at rounded 75", () => {
  const proposal = defaultProposal("prop-presence");
  const strongScore = scoreAt(74.96);
  const gapScore = unknownScore();
  const goodScore = scoreAt(24.94);

  // Absent throughout: good -> unknown -> strong-warning (waiting)
  const absentAfterInput = {
    proposal,
    score: strongScore,
    options: absentOptions,
  };
  const absentAfterReview = createWarningConfirmationReview(absentAfterInput);
  const absentSummary = summarizeWarningUnknownIntervals([
    { score: goodScore, options: absentOptions },
    { score: gapScore, options: unknownAbsentOptions },
    { score: strongScore, options: absentOptions },
  ]);

  const renderedAbsent = assertReviewScreen(absentAfterReview, {
    score: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    confirm: "waiting",
    actions: [],
  });
  assert.match(renderedAbsent.main, /Waiting for a person to be present/i);
  assert.deepEqual(absentSummary.intervals[0].after, absentAfterReview.warning);
  assert.match(
    absentSummary.visibleText,
    /Waiting for a person to confirm before loading\./,
  );
  assert.ok(absentSummary.visibleText.includes(SLOW_DOWN_MESSAGE));

  const forgedAbsent = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [absentAfterReview.proposalId],
      proposalToken: [absentAfterReview.proposalToken],
    },
    absentAfterInput,
  );
  assert.equal(forgedAbsent.status, "waiting");
  assert.equal(forgedAbsent.reason, "person-absent");
  assert.deepEqual(actionsInView(forgedAbsent.view), []);
  assertNoExecutionFields(forgedAbsent);

  // Presence lost during gap: present strong -> unknown -> absent strong
  const presentBeforeInput = {
    proposal,
    score: strongScore,
    options: presentOptions,
  };
  const presentBeforeReview =
    createWarningConfirmationReview(presentBeforeInput);
  const priorConfirm = formValuesForAction(
    presentBeforeReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const lostPresenceResult = readWarningConfirmationResponse(
    priorConfirm,
    absentAfterInput,
  );
  assert.equal(lostPresenceResult.status, "waiting");
  assert.equal(lostPresenceResult.reason, "person-absent");
  assert.deepEqual(actionsInView(lostPresenceResult.view), []);
  assertNoExecutionFields(lostPresenceResult);

  // Presence regained during gap: absent strong -> unknown -> present strong
  const regainedAfterInput = {
    proposal,
    score: strongScore,
    options: presentOptions,
  };
  const regainedAfterReview =
    createWarningConfirmationReview(regainedAfterInput);
  const regainedSummary = summarizeWarningUnknownIntervals([
    { score: strongScore, options: absentOptions },
    { score: gapScore, options: unknownAbsentOptions },
    { score: strongScore, options: presentOptions },
  ]);

  assert.notEqual(
    absentAfterReview.proposalToken,
    regainedAfterReview.proposalToken,
  );
  assert.deepEqual(
    regainedSummary.intervals[0].before,
    absentAfterReview.warning,
  );
  assert.deepEqual(
    regainedSummary.intervals[0].after,
    regainedAfterReview.warning,
  );
  assert.equal(regainedSummary.intervals[0].sameDisplayValue, true);
  assert.equal(regainedSummary.intervals[0].levelChangedAcrossGap, false);
  assert.match(
    regainedSummary.visibleText,
    /A person must confirm before loading\./,
  );
  assert.ok(regainedSummary.visibleText.includes(SLOW_DOWN_MESSAGE));

  const staleRegained = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [absentAfterReview.proposalId],
      proposalToken: [absentAfterReview.proposalToken],
    },
    regainedAfterInput,
  );
  assert.equal(staleRegained.status, "redisplay");
  assert.equal(staleRegained.reason, "stale-proposal");
  assertNoExecutionFields(staleRegained);

  const freshConfirm = formValuesForAction(
    regainedAfterReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const confirmed = readWarningConfirmationResponse(
    freshConfirm,
    regainedAfterInput,
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.proposalToken, regainedAfterReview.proposalToken);
  assertNoExecutionFields(confirmed);
});

test("proposal changed during the gap invalidates prior confirmation even at the same displayed 75 score", () => {
  const sharedScore = scoreAt(74.96);
  const gapScore = unknownScore();
  const baseProposal = defaultProposal("prop-changed");
  const beforeInput = {
    proposal: baseProposal,
    score: sharedScore,
    options: presentOptions,
  };
  const beforeReview = createWarningConfirmationReview(beforeInput);
  const priorConfirm = formValuesForAction(
    beforeReview.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );

  const changedProposals = [
    {
      label: "item id changed",
      proposal: {
        proposalId: "prop-changed",
        items: [
          { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
          { id: "skill-c", kind: "skill", name: "Gamma", version: "2.1.0" },
        ],
      },
      mustInclude: "Gamma",
      mustExclude: "Beta",
    },
    {
      label: "item version changed",
      proposal: {
        proposalId: "prop-changed",
        items: [
          { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
          { id: "skill-b", kind: "skill", name: "Beta", version: "2.2.0" },
        ],
      },
      mustInclude: "2.2.0",
      mustExclude: "2.1.0",
    },
    {
      label: "proposal id changed",
      proposal: {
        proposalId: "prop-changed-2",
        items: baseProposal.items,
      },
      mustInclude: "Beta",
      mustExclude: null,
    },
  ];

  for (const {
    label,
    proposal,
    mustInclude,
    mustExclude,
  } of changedProposals) {
    const afterInput = {
      proposal,
      score: sharedScore,
      options: presentOptions,
    };
    const afterReview = createWarningConfirmationReview(afterInput);
    const summary = summarizeWarningUnknownIntervals([
      { score: sharedScore, options: presentOptions },
      { score: gapScore, options: unknownPresentOptions },
      { score: sharedScore, options: presentOptions },
    ]);

    assert.notEqual(
      beforeReview.proposalToken,
      afterReview.proposalToken,
      label,
    );
    assert.deepEqual(summary.intervals[0].before, beforeReview.warning);
    assert.deepEqual(summary.intervals[0].after, afterReview.warning);
    assert.equal(summary.intervals[0].sameDisplayValue, true);
    assert.equal(summary.intervals[0].levelChangedAcrossGap, false);

    const staleResult = readWarningConfirmationResponse(
      priorConfirm,
      afterInput,
    );
    assert.equal(staleResult.status, "redisplay", label);
    assert.equal(staleResult.reason, "stale-proposal", label);
    assertNoExecutionFields(staleResult);

    const rendered = renderUpdate(staleResult.view);
    assert.ok(rendered.main.includes(mustInclude), label);
    if (mustExclude !== null) {
      assert.ok(!rendered.main.includes(mustExclude), label);
    }
    assert.deepEqual(accessibilityProblems(staleResult.view), []);

    const freshConfirm = formValuesForAction(
      afterReview.view,
      CONFIRM_LOAD_WARNING_ACTION,
    );
    const confirmed = readWarningConfirmationResponse(freshConfirm, afterInput);
    assert.equal(confirmed.status, "confirmed", label);
    assert.equal(confirmed.proposalToken, afterReview.proposalToken, label);
    assertNoExecutionFields(confirmed);
  }
});

test("no unanswered screen before, during, or after the gap counts as a click", () => {
  const proposal = defaultProposal("prop-unanswered");
  const strongScore = scoreAt(74.96);
  const gapScore = unknownScore();

  const screens = [
    {
      name: "before gap (present, 75)",
      input: { proposal, score: strongScore, options: presentOptions },
      expectedStatus: "redisplay",
      expectedReason: "unanswered",
    },
    {
      name: "during gap (present, unknown)",
      input: { proposal, score: gapScore, options: unknownPresentOptions },
      expectedStatus: "redisplay",
      expectedReason: "unanswered",
    },
    {
      name: "after gap (present, 75)",
      input: { proposal, score: strongScore, options: presentOptions },
      expectedStatus: "redisplay",
      expectedReason: "unanswered",
    },
    {
      name: "after gap (absent, 75)",
      input: { proposal, score: strongScore, options: absentOptions },
      expectedStatus: "waiting",
      expectedReason: "person-absent",
    },
  ];

  for (const { name, input, expectedStatus, expectedReason } of screens) {
    const review = createWarningConfirmationReview(input);
    const unansweredSubmissions = [
      {},
      {
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
      {
        action: [CONFIRM_LOAD_WARNING_ACTION],
        proposalId: [review.proposalId],
      },
      {
        action: [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION],
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
      {
        action: ["   "],
        proposalId: [review.proposalId],
        proposalToken: [review.proposalToken],
      },
    ];

    for (const values of unansweredSubmissions) {
      const result = readWarningConfirmationResponse(values, input);
      assert.equal(result.status, expectedStatus, name);
      assert.equal(result.reason, expectedReason, name);
      assert.notEqual(result.status, "confirmed", name);
      assertNoExecutionFields(result);
      assert.deepEqual(accessibilityProblems(result.view), []);
    }
  }
});

test("inputs remain unmutated and returned snapshots and summaries are frozen", () => {
  const proposal = defaultProposal("prop-freeze");
  const previews = [
    { score: scoreAt(24.94), options: { ...presentOptions } },
    { score: unknownScore(), options: { ...unknownPresentOptions } },
    { score: scoreAt(74.96), options: { ...presentOptions } },
  ];
  const reviewInput = {
    proposal,
    score: previews[2].score,
    options: { ...presentOptions },
  };
  const previewsSnapshot = structuredClone(previews);
  const inputSnapshot = structuredClone(reviewInput);

  const summary = summarizeWarningUnknownIntervals(previews);
  const review = createWarningConfirmationReview(reviewInput);

  assert.deepEqual(previews, previewsSnapshot);
  assert.deepEqual(reviewInput, inputSnapshot);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.previews), true);
  assert.equal(Object.isFrozen(summary.intervals), true);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.items), true);
  assert.equal(Object.isFrozen(review.warning), true);
});
