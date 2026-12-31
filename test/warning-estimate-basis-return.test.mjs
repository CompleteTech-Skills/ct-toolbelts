import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
} from "../packages/core/src/usage-context-bridge.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { explainWarningLevelChange } from "../packages/picker/src/warning-level-change-history.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const UNKNOWN_NOTE = "The context size is not known, so there is no score.";

const STALE_CONFIRMATION_PATTERNS = [
  /Load anyway/i,
  /Waiting for a person/i,
  /A person must confirm before loading\./i,
  /Waiting for a person to confirm before loading\./i,
  /name="confirmed"/,
];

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

function makeFixtureReport(tokens) {
  return {
    reported: [
      {
        kind: "skill",
        name: "fixture-skill",
        tokens,
        loaded: true,
        resident: true,
      },
    ],
    events: [],
  };
}

function makeFixtureEvents(tokens) {
  // estimated-usage.ts counts Math.ceil(codePoints / 4) tokens.
  return {
    events: [
      {
        kind: "skill",
        name: "fixture-skill",
        event: "loaded",
        text: "a".repeat(tokens * 4),
        resident: true,
      },
    ],
  };
}

function restoreContext(state, report) {
  const context = changeContext(
    state.context,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report,
      userSetting: null,
    },
    state.context.items,
  );
  return Object.freeze({
    ...state,
    context,
    contextBasis: context.available.basis,
    contextEstimate: context.available.estimate,
    estimate: context.available.estimate || state.usageEstimate,
    scoreInput: toLoadScoreInput(context),
  });
}

function scoreAndDescribe(state, personPresent) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  const options = {
    estimate: report.estimate,
    personPresent,
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
  };
  const warning = describeScore(score, options);
  const text = scoreWarningText(warning);
  return { report, score, options, warning, text };
}

function renderBeltView(requestId, tokens, warning) {
  const view = beltView({
    requestId,
    name: "Fixture belt",
    description: "Offline fixture observation with unchanged load.",
    items: [
      {
        id: "skill-fixture",
        kind: "skill",
        name: "fixture-skill",
        description: "Single fixture skill.",
        provider: "Fixture Org",
        trust: "verified",
        tokens,
      },
    ],
    warning,
  });
  const html = renderNodes(view.body);
  return { view, html, text: plainText(html) };
}

test("tracks score warnings across full loss and recovery with an unknown interval and absent return", () => {
  // Exact half-up tie: (1 + 5 * (29780 / 100000) * 100) / 2 = 74.95 -> "75".
  const tokens = 29_780;
  const capacity = 100_000;
  const freeSpace = capacity - tokens;

  // Step 1: Measured usage + measured context, person present.
  const started = startUsageContext({
    report: { totalWindow: capacity, freeSpace: null },
    userSetting: null,
  });
  const step1State = applyUsageContext(started, makeFixtureReport(tokens));
  const step1 = scoreAndDescribe(step1State, true);

  assert.equal(step1.report.usageBasis, "reported");
  assert.equal(step1.report.contextBasis, "total-window");
  assert.equal(step1.report.usageEstimate, false);
  assert.equal(step1.report.contextEstimate, false);
  assert.equal(step1.report.estimate, false);
  assert.equal(step1.score.tokensUsed, tokens);
  assert.equal(step1.score.contextCapacity, capacity);
  assert.equal(step1.score.rawScore, 74.95);
  assert.equal(step1.score.display, "75");
  assert.equal(step1.score.level, "strong-warning");
  assert.equal(step1.warning.score, step1.score.display);
  assert.equal(step1.warning.level, step1.score.level);
  assert.equal(step1.warning.label, "Strong warning");
  assert.equal(step1.warning.symbol, "!!");
  assert.equal(step1.warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(step1.warning.note, null);
  assert.equal(step1.warning.confirm, "click");
  assert.equal(step1.text, `75 Strong warning ${SLOW_DOWN_MESSAGE}`);
  assert.doesNotMatch(step1.text, /Estimate:/);

  const step1View = renderBeltView("req-1", tokens, step1.warning);
  assert.equal(step1View.view.announcement, step1.text);
  assert.match(step1View.html, /name="confirmed"/);
  assert.match(step1View.text, /Load anyway/);

  // Step 2: Lose usage report; context remains measured.
  const step2State = applyUsageContext(step1State, makeFixtureEvents(tokens));
  const step2 = scoreAndDescribe(step2State, true);

  assert.equal(step2.report.usageBasis, "estimated");
  assert.equal(step2.report.contextBasis, "total-window");
  assert.equal(step2.report.usageEstimate, true);
  assert.equal(step2.report.contextEstimate, false);
  assert.equal(step2.report.estimate, true);
  assert.equal(step2.score.tokensUsed, tokens);
  assert.equal(step2.score.contextCapacity, capacity);
  assert.equal(step2.score.display, "75");
  assert.equal(step2.score.level, "strong-warning");
  assert.equal(step2.warning.score, step2.score.display);
  assert.equal(step2.warning.level, step2.score.level);
  assert.equal(step2.warning.note, "Estimate: item sizes are estimated.");
  assert.equal(step2.warning.confirm, "click");
  assert.equal(
    step2.text,
    `75 Strong warning ${SLOW_DOWN_MESSAGE} Estimate: item sizes are estimated.`,
  );
  assert.doesNotMatch(step2.text, /context capacity is unknown/);
  assert.doesNotMatch(step2.text, /free space is estimated/);

  // Step 3: Lose context too; score enters unknown interval.
  const step3State = updateUsageContextSetting(step2State, null);
  const step3 = scoreAndDescribe(step3State, true);

  assert.equal(step3.report.usageBasis, "estimated");
  assert.equal(step3.report.contextBasis, "unknown");
  assert.equal(step3.report.usageEstimate, true);
  assert.equal(step3.report.contextEstimate, true);
  assert.equal(step3.report.estimate, true);
  assert.equal(step3.score.tokensUsed, tokens);
  assert.equal(step3.score.contextCapacity, null);
  assert.equal(step3.score.rawScore, null);
  assert.equal(step3.score.display, "unknown");
  assert.equal(step3.score.level, null);
  assert.equal(step3.warning.score, "unknown");
  assert.equal(step3.warning.level, null);
  assert.equal(step3.warning.label, "Unknown");
  assert.equal(step3.warning.symbol, "?");
  assert.equal(step3.warning.message, null);
  assert.equal(
    step3.warning.note,
    `${UNKNOWN_NOTE} Estimate: item sizes are estimated and context capacity is unknown.`,
  );
  assert.equal(step3.warning.confirm, "none");
  assert.equal(
    step3.text,
    `unknown Unknown ${UNKNOWN_NOTE} Estimate: item sizes are estimated and context capacity is unknown.`,
  );

  const step3View = renderBeltView("req-3", tokens, step3.warning);
  assert.equal(step3View.view.announcement, step3.text);
  for (const pattern of STALE_CONFIRMATION_PATTERNS) {
    assert.doesNotMatch(step3.text, pattern);
    assert.doesNotMatch(step3View.html, pattern);
    assert.doesNotMatch(step3View.text, pattern);
  }

  // Step 4: Restore usage first while context is still unknown.
  const step4State = applyUsageContext(step3State, makeFixtureReport(tokens));
  const step4 = scoreAndDescribe(step4State, true);

  assert.equal(step4.report.usageBasis, "reported");
  assert.equal(step4.report.contextBasis, "unknown");
  assert.equal(step4.report.usageEstimate, false);
  assert.equal(step4.report.contextEstimate, true);
  assert.equal(step4.report.estimate, true);
  assert.equal(step4.score.tokensUsed, tokens);
  assert.equal(step4.score.contextCapacity, null);
  assert.equal(step4.score.display, "unknown");
  assert.equal(step4.score.level, null);
  assert.equal(
    step4.warning.note,
    `${UNKNOWN_NOTE} Estimate: context capacity is unknown.`,
  );
  assert.equal(step4.warning.confirm, "none");
  assert.equal(
    step4.text,
    `unknown Unknown ${UNKNOWN_NOTE} Estimate: context capacity is unknown.`,
  );
  assert.doesNotMatch(step4.text, /item sizes are estimated/);

  // Step 5: Restore measured context (free-space) with person absent on return.
  const step5State = restoreContext(step4State, {
    totalWindow: null,
    freeSpace,
  });
  const step5 = scoreAndDescribe(step5State, false);

  assert.equal(step5.report.usageBasis, "reported");
  assert.equal(step5.report.contextBasis, "free-space");
  assert.equal(step5.report.usageEstimate, false);
  assert.equal(step5.report.contextEstimate, false);
  assert.equal(step5.report.estimate, false);
  assert.equal(step5.score.tokensUsed, tokens);
  assert.equal(step5.score.contextCapacity, capacity);
  assert.equal(step5.score.rawScore, 74.95);
  assert.equal(step5.score.display, "75");
  assert.equal(step5.score.level, "strong-warning");
  assert.equal(step5.warning.score, step5.score.display);
  assert.equal(step5.warning.level, step5.score.level);
  assert.equal(step5.warning.label, "Strong warning");
  assert.equal(step5.warning.symbol, "!!");
  assert.equal(step5.warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(step5.warning.note, null);
  assert.equal(step5.warning.confirm, "waiting");
  assert.equal(step5.text, `75 Strong warning ${SLOW_DOWN_MESSAGE}`);
  assert.doesNotMatch(step5.text, /Estimate:/);
  assert.doesNotMatch(step5.text, /item sizes are estimated/);
  assert.doesNotMatch(step5.text, /context capacity is unknown/);
  assert.equal(mayLoad(step5.warning, true), false);

  const step5View = renderBeltView("req-5", tokens, step5.warning);
  assert.equal(step5View.view.announcement, step5.text);
  assert.match(step5View.text, /Waiting for a person/);
  assert.doesNotMatch(step5View.html, /name="confirmed"/);
  assert.doesNotMatch(step5View.text, /Load anyway/);
  assert.doesNotMatch(step5View.html, /value="load-items"/);

  // Also verify transition explanation across the unknown interval.
  const dropToUnknown = explainWarningLevelChange(
    { score: step1.score, options: step1.options },
    { score: step3.score, options: step3.options },
  );
  assert.equal(dropToUnknown.requiresConfirmation, false);
  assert.equal(
    dropToUnknown.confirmationText,
    "No confirmation click is required.",
  );
  for (const pattern of STALE_CONFIRMATION_PATTERNS) {
    assert.doesNotMatch(dropToUnknown.currentText, pattern);
    assert.doesNotMatch(dropToUnknown.visibleText, pattern);
    assert.doesNotMatch(dropToUnknown.announcement, pattern);
  }
});

test("mid-session total-window recovery replaces unknown reason with reported-window estimate only", () => {
  const tokens = 29_780;
  const capacity = 100_000;

  const started = startUsageContext({
    report: { totalWindow: capacity, freeSpace: null },
    userSetting: null,
  });
  const measured = applyUsageContext(started, makeFixtureReport(tokens));
  const lostUsage = applyUsageContext(measured, makeFixtureEvents(tokens));
  const lostBoth = updateUsageContextSetting(lostUsage, null);
  const usageRestored = applyUsageContext(lostBoth, makeFixtureReport(tokens));

  const recovered = restoreContext(usageRestored, {
    totalWindow: capacity,
    freeSpace: null,
  });

  const result = scoreAndDescribe(recovered, false);
  assert.equal(result.report.usageBasis, "reported");
  assert.equal(result.report.contextBasis, "total-window");
  assert.equal(result.report.usageEstimate, false);
  assert.equal(result.report.contextEstimate, true);
  assert.equal(result.report.estimate, true);
  assert.equal(result.score.rawScore, 74.95);
  assert.equal(result.score.display, "75");
  assert.equal(result.score.level, "strong-warning");
  assert.equal(
    result.warning.note,
    "Estimate: free space is estimated from the reported window.",
  );
  assert.equal(result.warning.confirm, "waiting");
  assert.equal(
    result.text,
    `75 Strong warning ${SLOW_DOWN_MESSAGE} Estimate: free space is estimated from the reported window.`,
  );
  assert.doesNotMatch(result.text, /item sizes are estimated/);
  assert.doesNotMatch(result.text, /context capacity is unknown/);
});

test("74.95 rounding boundary and lower levels never retain stale confirmation text", () => {
  const capacity = 100_000;
  const atBoundary = calculateLoadScore({
    items: [{ kind: "skill", tokens: 29_780, loaded: true }],
    totalContext: capacity,
  });
  const belowBoundary = calculateLoadScore({
    items: [{ kind: "skill", tokens: 29_776, loaded: true }],
    totalContext: capacity,
  });
  const warningLevel = calculateLoadScore({
    items: [{ kind: "skill", tokens: 10_000, loaded: true }],
    totalContext: capacity,
  });
  const goodLevel = calculateLoadScore({
    items: [{ kind: "skill", tokens: 1_000, loaded: true }],
    totalContext: capacity,
  });

  assert.equal(atBoundary.rawScore, 74.95);
  assert.equal(atBoundary.display, "75");
  assert.equal(atBoundary.level, "strong-warning");

  assert.ok(Math.abs(belowBoundary.rawScore - 74.94) < 1e-12);
  assert.equal(belowBoundary.display, "74.9");
  assert.equal(belowBoundary.level, "slow-down");

  assert.equal(warningLevel.level, "warning");
  assert.equal(goodLevel.level, "good");

  const strongCases = [
    {
      label: "person present",
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedConfirm: "click",
    },
    {
      label: "person absent",
      options: {
        estimate: false,
        personPresent: false,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedConfirm: "waiting",
    },
  ];

  const lowerCases = [
    {
      score: belowBoundary,
      expectedText: `74.9 Slow down ${SLOW_DOWN_MESSAGE}`,
    },
    {
      score: warningLevel,
      expectedText: `${warningLevel.display} Warning ${WARNING_MESSAGE}`,
    },
    {
      score: goodLevel,
      expectedText: `${goodLevel.display} Good`,
    },
  ];

  for (const strong of strongCases) {
    const strongWarning = describeScore(atBoundary, strong.options);
    assert.equal(strongWarning.confirm, strong.expectedConfirm);

    for (const lower of lowerCases) {
      const lowerOptions = { ...strong.options };
      const lowerWarning = describeScore(lower.score, lowerOptions);
      const lowerText = scoreWarningText(lowerWarning);

      assert.equal(lowerWarning.confirm, "none", strong.label);
      assert.equal(lowerText, lower.expectedText, strong.label);

      const lowerView = renderBeltView(
        `req-${lower.score.level}`,
        lower.score.tokensUsed,
        lowerWarning,
      );
      assert.equal(lowerView.view.announcement, lowerText);

      const summary = explainWarningLevelChange(
        { score: atBoundary, options: strong.options },
        { score: lower.score, options: lowerOptions },
      );
      assert.equal(summary.requiresConfirmation, false, strong.label);
      assert.equal(
        summary.confirmationText,
        "No confirmation click is required.",
        strong.label,
      );
      assert.equal(summary.currentText, lowerText, strong.label);

      for (const pattern of STALE_CONFIRMATION_PATTERNS) {
        assert.doesNotMatch(lowerText, pattern, strong.label);
        assert.doesNotMatch(lowerView.html, pattern, strong.label);
        assert.doesNotMatch(lowerView.text, pattern, strong.label);
        assert.doesNotMatch(summary.currentText, pattern, strong.label);
        assert.doesNotMatch(summary.visibleText, pattern, strong.label);
        assert.doesNotMatch(summary.announcement, pattern, strong.label);
      }
    }
  }
});
