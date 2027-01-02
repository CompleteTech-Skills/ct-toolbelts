import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { mayLoad } from "../packages/picker/src/score-warning.ts";
import { compareWarningExpansionReadingOrder } from "../packages/picker/src/warning-expansion-reading-order.ts";

const SLOW_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WAITING_MESSAGE =
  "Waiting for a person to confirm before loading, or request fewer items.";
const CLICK_MESSAGE = "Confirm with a click before loading.";

test("only one reading order crosses a warning boundary on the first read", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "skill", tokens: 400, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 400,
      expandedTokens: 600,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 400,
      expandedTokens: 500,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: {
      estimate: false,
      personPresent: true,
      usageBasis: "exact",
      contextBasis: "total-window",
      contextEstimate: true,
    },
  });

  assert.equal(result.measurementBasis, "total-window");
  assert.equal(result.outcome, "only-first-crosses");
  assert.equal(result.baselineWarning.score, "21");
  assert.equal(result.baselineWarning.level, "good");
  assert.equal(result.baselineWarning.symbol, "+");

  const [firstOrder, secondOrder] = result.orders;
  assert.equal(firstOrder.intermediate.crossedBoundary, true);
  assert.equal(firstOrder.intermediate.warning.score, "26");
  assert.equal(firstOrder.intermediate.warning.level, "warning");
  assert.equal(firstOrder.intermediate.warning.symbol, "!");
  assert.equal(
    firstOrder.intermediate.warning.message,
    "Results may suffer with this much loaded.",
  );

  assert.equal(secondOrder.intermediate.crossedBoundary, false);
  assert.equal(secondOrder.intermediate.warning.score, "23.5");
  assert.equal(secondOrder.intermediate.warning.level, "good");
  assert.equal(secondOrder.intermediate.warning.symbol, "+");
  assert.equal(secondOrder.intermediate.warning.message, null);

  assert.deepEqual(firstOrder.finalScore, secondOrder.finalScore);
  assert.equal(result.finalWarning.score, "28.5");
  assert.equal(result.finalWarning.level, "warning");

  const html = renderNodes([result.section]);
  assert.match(html, /Only reading alpha first crosses a warning boundary/);
  assert.match(html, /total context window/);
  assert.match(html, /free space is estimated from the reported window/);
});

test("both reading orders cross a warning boundary on the first read", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "skill", tokens: 400, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 400,
      expandedTokens: 600,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 400,
      expandedTokens: 600,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: {
      estimate: false,
      personPresent: true,
      usageBasis: "exact",
      contextBasis: "free-space",
    },
  });

  assert.equal(result.outcome, "both-cross");
  assert.equal(result.orders[0].intermediate.crossedBoundary, true);
  assert.equal(result.orders[1].intermediate.crossedBoundary, true);
  assert.equal(result.orders[0].intermediate.warning.score, "26");
  assert.equal(result.orders[1].intermediate.warning.score, "26");
  assert.equal(result.finalWarning.score, "31");
  assert.equal(result.finalWarning.level, "warning");
});

test("neither order crosses on the first read even when the final result does", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "skill", tokens: 400, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 400,
      expandedTokens: 500,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 400,
      expandedTokens: 500,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: {
      estimate: false,
      personPresent: true,
      usageBasis: "exact",
      contextBasis: "free-space",
    },
  });

  assert.equal(result.outcome, "neither-crosses");
  assert.equal(result.orders[0].intermediate.crossedBoundary, false);
  assert.equal(result.orders[1].intermediate.crossedBoundary, false);
  assert.equal(result.orders[0].intermediate.warning.score, "23.5");
  assert.equal(result.orders[1].intermediate.warning.score, "23.5");
  assert.equal(result.finalWarning.score, "26");
  assert.equal(result.finalWarning.level, "warning");
});

test("unknown capacity reports unknown scores and retains estimate labels", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "skill", tokens: 400, loaded: true },
      ],
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 400,
      expandedTokens: 600,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 400,
      expandedTokens: 700,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: {
      estimate: true,
      personPresent: false,
      usageBasis: "estimated",
      contextBasis: "unknown",
    },
  });

  assert.equal(result.measurementBasis, "unknown");
  assert.equal(result.outcome, "unknown-capacity");
  assert.equal(result.baselineWarning.score, "unknown");
  assert.equal(result.baselineWarning.level, null);
  assert.equal(result.baselineWarning.symbol, "?");
  assert.equal(result.orders[0].intermediate.crossedBoundary, false);
  assert.equal(result.orders[1].intermediate.crossedBoundary, false);
  assert.equal(result.finalWarning.score, "unknown");
  assert.match(result.finalWarning.note ?? "", /item sizes are estimated/);
  assert.match(result.finalWarning.note ?? "", /context capacity is unknown/);
});

test("half-up ties drive displayed scores and warning levels across 25, 50, and 75", () => {
  // With 2 skills, capacity 10000, multiplier 5: score = 1 + tokens / 40.
  const at25Tie = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "skill", tokens: 400, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "tie-25",
      beforeTokens: 400,
      expandedTokens: 558,
    },
    second: {
      itemIndex: 1,
      name: "just-below-25",
      beforeTokens: 400,
      expandedTokens: 557,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: { estimate: false, personPresent: true },
  });

  assert.equal(at25Tie.outcome, "only-first-crosses");
  assert.equal(at25Tie.orders[0].intermediate.warning.score, "25");
  assert.equal(at25Tie.orders[0].intermediate.warning.level, "warning");
  assert.equal(at25Tie.orders[1].intermediate.warning.score, "24.9");
  assert.equal(at25Tie.orders[1].intermediate.warning.level, "good");

  const at50Tie = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 900, loaded: true },
        { kind: "skill", tokens: 900, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "tie-50",
      beforeTokens: 900,
      expandedTokens: 1058,
    },
    second: {
      itemIndex: 1,
      name: "just-below-50",
      beforeTokens: 900,
      expandedTokens: 1057,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: { estimate: false, personPresent: true },
  });

  assert.equal(at50Tie.outcome, "only-first-crosses");
  assert.equal(at50Tie.orders[0].intermediate.warning.score, "50");
  assert.equal(at50Tie.orders[0].intermediate.warning.level, "slow-down");
  assert.equal(at50Tie.orders[0].intermediate.warning.symbol, ">");
  assert.equal(at50Tie.orders[0].intermediate.warning.message, SLOW_MESSAGE);
  assert.equal(at50Tie.orders[1].intermediate.warning.score, "49.9");
  assert.equal(at50Tie.orders[1].intermediate.warning.level, "warning");
});

test("strong warning with nobody present shows waiting message and never grants confirmation", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 1400, loaded: true },
        { kind: "skill", tokens: 1400, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "tie-75",
      beforeTokens: 1400,
      expandedTokens: 1558,
    },
    second: {
      itemIndex: 1,
      name: "just-below-75",
      beforeTokens: 1400,
      expandedTokens: 1557,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: { estimate: false, personPresent: false },
  });

  assert.equal(result.outcome, "only-first-crosses");
  const firstStep = result.orders[0].intermediate;
  assert.equal(firstStep.warning.score, "75");
  assert.equal(firstStep.warning.level, "strong-warning");
  assert.equal(firstStep.warning.symbol, "!!");
  assert.equal(firstStep.warning.message, SLOW_MESSAGE);
  assert.equal(firstStep.warning.confirm, "waiting");
  assert.equal(firstStep.confirmationInstruction, WAITING_MESSAGE);
  assert.equal(mayLoad(firstStep.warning, true), false);

  const secondStep = result.orders[1].intermediate;
  assert.equal(secondStep.warning.score, "74.9");
  assert.equal(secondStep.warning.level, "slow-down");
  assert.equal(secondStep.warning.confirm, "none");
  assert.equal(secondStep.confirmationInstruction, null);

  assert.equal(result.finalWarning.level, "strong-warning");
  assert.equal(result.finalWarning.confirm, "waiting");
  assert.equal(result.finalConfirmationInstruction, WAITING_MESSAGE);
  assert.equal(mayLoad(result.finalWarning, true), false);

  const html = renderNodes([result.section]);
  assert.match(html, /Waiting for a person to confirm before loading/);
  assert.doesNotMatch(html, /Confirm with a click before loading/);
});

test("strong warning with a person present shows click instruction", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 1400, loaded: true },
        { kind: "skill", tokens: 1400, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 1400,
      expandedTokens: 1600,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 1400,
      expandedTokens: 1500,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: { estimate: false, personPresent: true },
  });

  assert.equal(result.finalWarning.level, "strong-warning");
  assert.equal(result.finalWarning.confirm, "click");
  assert.equal(result.finalConfirmationInstruction, CLICK_MESSAGE);
  assert.equal(mayLoad(result.finalWarning, false), false);
});

test("freeContext retains measured residentTokens and estimate basis labels", () => {
  const input = {
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true, resident: true },
        { kind: "skill", tokens: 400, loaded: true, resident: true },
      ],
      freeContext: 9200,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 400,
      expandedTokens: 600,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 400,
      expandedTokens: 500,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: {
      estimate: true,
      personPresent: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
    },
  };

  const result = compareWarningExpansionReadingOrder(input);
  assert.equal(result.measurementBasis, "free-space");
  // Capacity stays 9200 + 400 + 400 = 10000 across all steps.
  assert.equal(result.baselineScore.contextCapacity, 10000);
  assert.equal(result.orders[0].intermediate.score.contextCapacity, 10000);
  assert.equal(result.orders[1].intermediate.score.contextCapacity, 10000);
  assert.equal(result.finalScore.contextCapacity, 10000);
  assert.equal(result.orders[0].intermediate.warning.score, "26");
  assert.equal(result.orders[1].intermediate.warning.score, "23.5");
  assert.equal(result.finalWarning.score, "28.5");
  assert.match(
    result.finalWarning.note ?? "",
    /item sizes are estimated and context size uses your setting/,
  );
  // Original input items are untouched.
  assert.equal(input.initial.items[0].tokens, 400);
  assert.equal(input.initial.items[1].tokens, 400);
});

test("uses supplied score settings thresholds and multiplier", () => {
  const result = compareWarningExpansionReadingOrder({
    initial: {
      items: [
        { kind: "skill", tokens: 200, loaded: true },
        { kind: "skill", tokens: 200, loaded: true },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 200,
      expandedTokens: 300,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 200,
      expandedTokens: 250,
    },
    settings: { warning: 10, slowDown: 20, strongWarning: 30, multiplier: 4 },
    options: { estimate: false, personPresent: true },
  });

  // With multiplier 4, capacity 10000, count 2: score = 1 + tokens / 50.
  assert.equal(result.baselineWarning.score, "9");
  assert.equal(result.baselineWarning.level, "good");
  assert.equal(result.orders[0].intermediate.warning.score, "11");
  assert.equal(result.orders[0].intermediate.warning.level, "warning");
  assert.equal(result.orders[1].intermediate.warning.score, "10");
  assert.equal(result.orders[1].intermediate.warning.level, "warning");
  assert.equal(result.outcome, "both-cross");
  assert.equal(result.finalWarning.score, "12");
});

test("rejects invalid inputs without side effects", () => {
  const base = {
    initial: {
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "tool", tokens: 400, loaded: true },
        { kind: "skill", tokens: 400, loaded: false },
      ],
      totalContext: 10000,
    },
    first: {
      itemIndex: 0,
      name: "alpha",
      beforeTokens: 400,
      expandedTokens: 500,
    },
    second: {
      itemIndex: 1,
      name: "beta",
      beforeTokens: 400,
      expandedTokens: 500,
    },
    settings: DEFAULT_SCORE_SETTINGS,
    options: { estimate: false, personPresent: true },
  };

  assert.throws(
    () => compareWarningExpansionReadingOrder(base),
    /must be a skill/,
  );
  assert.throws(
    () =>
      compareWarningExpansionReadingOrder({
        ...base,
        second: { ...base.second, itemIndex: 0 },
      }),
    /distinct/,
  );
  assert.throws(
    () =>
      compareWarningExpansionReadingOrder({
        ...base,
        second: { ...base.second, itemIndex: 2 },
      }),
    /already be loaded/,
  );
  assert.throws(
    () =>
      compareWarningExpansionReadingOrder({
        ...base,
        first: { ...base.first, expandedTokens: 300 },
      }),
    /cannot be less than beforeTokens/,
  );
  assert.throws(
    () =>
      compareWarningExpansionReadingOrder({
        ...base,
        first: { ...base.first, beforeTokens: 399 },
      }),
    /must match initial\.items/,
  );
  assert.throws(
    () =>
      compareWarningExpansionReadingOrder({
        ...base,
        first: { ...base.first, name: "  " },
      }),
    /nonempty text/,
  );
  assert.throws(
    () =>
      compareWarningExpansionReadingOrder({
        ...base,
        settings: {
          warning: 50,
          slowDown: 25,
          strongWarning: 75,
          multiplier: 5,
        },
      }),
    /Warning limit must be lower than slow down limit/,
  );
});
