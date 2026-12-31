import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  confirmationInstruction,
  warningTextWithConfirmationInstructions,
} from "../packages/picker/src/warning-confirmation-instructions.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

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

test("keeps exact slow-down message and omits confirmation instruction below 75", () => {
  const slowDown = describeScore(scoreAt(49.96), {
    estimate: false,
    personPresent: true,
  });
  assert.equal(slowDown.score, "50");
  assert.equal(slowDown.level, "slow-down");
  assert.equal(slowDown.confirm, "none");
  assert.equal(slowDown.message, SLOW_DOWN_MESSAGE);
  assert.equal(confirmationInstruction(slowDown), null);
  assert.equal(
    warningTextWithConfirmationInstructions(slowDown),
    scoreWarningText(slowDown),
  );
  assert.equal(
    warningTextWithConfirmationInstructions(slowDown),
    `50 Slow down ${SLOW_DOWN_MESSAGE}`,
  );
  assert.equal(mayLoad(slowDown, false), true);
});

test("handles half-up promotion across the 75 threshold", () => {
  const below = scoreAt(74.94);
  const above = scoreAt(74.96);

  assert.equal(below.display, "74.9");
  assert.equal(below.level, "slow-down");
  assert.equal(above.display, "75");
  assert.equal(above.level, "strong-warning");

  const belowWarning = describeScore(below, {
    estimate: false,
    personPresent: true,
  });
  assert.equal(belowWarning.confirm, "none");
  assert.equal(
    warningTextWithConfirmationInstructions(belowWarning),
    `74.9 Slow down ${SLOW_DOWN_MESSAGE}`,
  );

  const promotedPresent = describeScore(above, {
    estimate: false,
    personPresent: true,
  });
  assert.equal(promotedPresent.confirm, "click");
  assert.equal(
    confirmationInstruction(promotedPresent),
    "Confirm with a click before loading.",
  );
  assert.equal(
    warningTextWithConfirmationInstructions(promotedPresent),
    `${scoreWarningText(promotedPresent)} Confirm with a click before loading.`,
  );
  assert.equal(mayLoad(promotedPresent, false), false);
  assert.equal(mayLoad(promotedPresent, true), true);

  const promotedAbsent = describeScore(above, {
    estimate: false,
    personPresent: false,
  });
  assert.equal(promotedAbsent.confirm, "waiting");
  assert.equal(
    confirmationInstruction(promotedAbsent),
    "Waiting for a person to confirm before loading, or request fewer items.",
  );
  assert.equal(
    warningTextWithConfirmationInstructions(promotedAbsent),
    `${scoreWarningText(promotedAbsent)} Waiting for a person to confirm before loading, or request fewer items.`,
  );
  assert.equal(mayLoad(promotedAbsent, true), false);
  assert.equal(mayLoad(promotedAbsent, false), false);
});

test("updates instructions when presence changes without altering load decisions", () => {
  const score = scoreAt(75);
  const present = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const absent = describeScore(score, {
    estimate: false,
    personPresent: false,
  });
  const presentAgain = describeScore(score, {
    estimate: false,
    personPresent: true,
  });

  const presentText = warningTextWithConfirmationInstructions(present);
  const absentText = warningTextWithConfirmationInstructions(absent);
  const presentAgainText =
    warningTextWithConfirmationInstructions(presentAgain);

  assert.equal(scoreWarningText(present), scoreWarningText(absent));
  assert.notEqual(presentText, absentText);
  assert.match(presentText, /click/i);
  assert.doesNotMatch(presentText, /fewer items/i);
  assert.match(absentText, /waiting/i);
  assert.match(absentText, /fewer items/i);
  assert.equal(presentAgainText, presentText);

  assert.equal(mayLoad(present, false), false);
  assert.equal(mayLoad(present, true), true);
  assert.equal(mayLoad(absent, true), false);
  assert.equal(mayLoad(presentAgain, true), true);
});

test("preserves estimate note for estimated capacity alongside confirmation text", () => {
  const score = scoreAt(75);
  const estimatedPresent = describeScore(score, {
    estimate: true,
    personPresent: true,
    contextBasis: "user-setting",
  });
  const estimatedAbsent = describeScore(score, {
    estimate: true,
    personPresent: false,
    contextBasis: "user-setting",
  });

  assert.equal(
    estimatedPresent.note,
    "Estimate: context size uses your setting.",
  );
  assert.equal(
    warningTextWithConfirmationInstructions(estimatedPresent),
    `75 Strong warning ${SLOW_DOWN_MESSAGE} Estimate: context size uses your setting. Confirm with a click before loading.`,
  );
  assert.equal(
    warningTextWithConfirmationInstructions(estimatedAbsent),
    `75 Strong warning ${SLOW_DOWN_MESSAGE} Estimate: context size uses your setting. Waiting for a person to confirm before loading, or request fewer items.`,
  );
});

test("leaves unknown score text unchanged with no confirmation instruction", () => {
  const unknown = describeScore(
    calculateLoadScore({ items: loadedTools(1, 100) }),
    { estimate: true, personPresent: false },
  );
  assert.equal(unknown.score, "unknown");
  assert.equal(unknown.level, null);
  assert.equal(unknown.confirm, "none");
  assert.equal(confirmationInstruction(unknown), null);
  assert.equal(
    warningTextWithConfirmationInstructions(unknown),
    scoreWarningText(unknown),
  );
  assert.match(
    warningTextWithConfirmationInstructions(unknown),
    /The context size is not known, so there is no score\./,
  );
  assert.doesNotMatch(
    warningTextWithConfirmationInstructions(unknown),
    /Confirm with a click|Waiting for a person|fewer items/,
  );
  assert.equal(mayLoad(unknown, false), true);
});

test("drops confirmation instruction when a smaller request no longer requires confirmation", () => {
  const largeItems = loadedTools(8, 5_000);
  const smallerItems = loadedTools(4, 5_000);

  const largeScore = calculateLoadScore({
    items: largeItems,
    totalContext: 100_000,
    multiplier: 4,
  });
  const smallerScore = calculateLoadScore({
    items: smallerItems,
    totalContext: 100_000,
    multiplier: 4,
  });

  assert.equal(largeScore.level, "strong-warning");
  assert.equal(smallerScore.level, "warning");

  const largeWaiting = describeScore(largeScore, {
    estimate: false,
    personPresent: false,
  });
  const smallerWaiting = describeScore(smallerScore, {
    estimate: false,
    personPresent: false,
  });

  assert.equal(largeWaiting.confirm, "waiting");
  assert.match(
    warningTextWithConfirmationInstructions(largeWaiting),
    /Waiting for a person to confirm before loading, or request fewer items\./,
  );
  assert.equal(mayLoad(largeWaiting, true), false);

  assert.equal(smallerWaiting.confirm, "none");
  assert.equal(confirmationInstruction(smallerWaiting), null);
  assert.equal(
    warningTextWithConfirmationInstructions(smallerWaiting),
    scoreWarningText(smallerWaiting),
  );
  assert.doesNotMatch(
    warningTextWithConfirmationInstructions(smallerWaiting),
    /Confirm with a click|Waiting for a person|fewer items/,
  );
  assert.equal(mayLoad(smallerWaiting, false), true);
});

test("uses the supplied confirm state without recalculating thresholds or mutating input", () => {
  const lowWithWaiting = Object.freeze({
    score: "10",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
    note: null,
    confirm: "waiting",
  });
  const highWithNone = Object.freeze({
    score: "95",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    note: null,
    confirm: "none",
  });

  assert.equal(
    warningTextWithConfirmationInstructions(lowWithWaiting),
    "10 Good Waiting for a person to confirm before loading, or request fewer items.",
  );
  assert.equal(
    warningTextWithConfirmationInstructions(highWithNone),
    `95 Strong warning ${SLOW_DOWN_MESSAGE}`,
  );
});
