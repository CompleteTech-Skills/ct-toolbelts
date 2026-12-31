import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
} from "../packages/picker/src/score-warning.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { explainWarningCountVersusSpace } from "../packages/picker/src/warning-count-versus-space.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

test("explains two loads with identical displayed scores but different item and space contributions", () => {
  const itemHeavyInput = {
    items: Array.from({ length: 80 }, () => ({
      kind: "tool",
      tokens: 50,
      loaded: true,
    })),
    totalContext: 100_000,
    multiplier: 5,
  };
  const spaceHeavyInput = {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 800,
      loaded: true,
    })),
    totalContext: 100_000,
    multiplier: 5,
  };

  const itemHeavyScore = calculateLoadScore(itemHeavyInput);
  const spaceHeavyScore = calculateLoadScore(spaceHeavyInput);
  assert.equal(itemHeavyScore.display, "50");
  assert.equal(spaceHeavyScore.display, "50");
  assert.equal(itemHeavyScore.level, "slow-down");
  assert.equal(spaceHeavyScore.level, "slow-down");

  const itemHeavyWarning = describeScore(itemHeavyScore, {
    estimate: false,
    personPresent: true,
  });
  const spaceHeavyWarning = describeScore(spaceHeavyScore, {
    estimate: false,
    personPresent: true,
  });

  const itemHeavy = explainWarningCountVersusSpace(
    itemHeavyScore,
    itemHeavyWarning,
    { multiplier: 5, includeExplanation: true },
  );
  const spaceHeavy = explainWarningCountVersusSpace(
    spaceHeavyScore,
    spaceHeavyWarning,
    { multiplier: 5, includeExplanation: true },
  );

  assert.equal(itemHeavy.headline, "> Slow down: 50");
  assert.equal(spaceHeavy.headline, "> Slow down: 50");

  assert.equal(itemHeavy.itemCountContribution, 40);
  assert.equal(itemHeavy.spaceContribution, 10);
  assert.match(itemHeavy.explanation, /Item count: 80 \(contribution: 40\)/);
  assert.match(itemHeavy.explanation, /Occupied tokens: 4,000/);
  assert.match(itemHeavy.explanation, /Available capacity: 100,000 tokens/);
  assert.match(
    itemHeavy.explanation,
    /More of the score comes from item count/,
  );

  assert.equal(spaceHeavy.itemCountContribution, 10);
  assert.equal(spaceHeavy.spaceContribution, 40);
  assert.match(spaceHeavy.explanation, /Item count: 20 \(contribution: 10\)/);
  assert.match(spaceHeavy.explanation, /Occupied tokens: 16,000/);
  assert.match(spaceHeavy.explanation, /Available capacity: 100,000 tokens/);
  assert.match(
    spaceHeavy.explanation,
    /More of the score comes from occupied space/,
  );

  assert.ok(itemHeavy.text.includes(SLOW_DOWN_MESSAGE));
  assert.ok(spaceHeavy.text.includes(SLOW_DOWN_MESSAGE));
  assert.ok(renderUpdate(itemHeavy.view).main.includes(SLOW_DOWN_MESSAGE));
  assert.ok(renderUpdate(spaceHeavy.view).main.includes(SLOW_DOWN_MESSAGE));
});

test("includes a retained skill in item count, occupied tokens, and capacity", () => {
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

  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const result = explainWarningCountVersusSpace(score, warning, {
    multiplier: 5,
    includeExplanation: true,
  });

  assert.equal(result.itemCountContribution, 1);
  assert.equal(result.spaceContribution, 50);
  assert.match(result.explanation, /Item count: 2 \(contribution: 1\)/);
  assert.match(result.explanation, /Occupied tokens: 2,000/);
  assert.match(result.explanation, /Available capacity: 10,000 tokens/);
  assert.match(result.explanation, /20% of capacity/);
  assert.ok(result.text.includes(SLOW_DOWN_MESSAGE));
});

test("handles a zero-capacity report without inventing percentages or NaN", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 500, loaded: true }],
    totalContext: 0,
  });
  assert.equal(score.contextCapacity, 0);
  assert.equal(score.level, null);
  assert.equal(score.display, "unknown");

  const warning = describeScore(score, {
    estimate: true,
    personPresent: true,
  });
  const result = explainWarningCountVersusSpace(score, warning, {
    includeExplanation: true,
  });

  assert.equal(result.headline, "? Unknown: unknown");
  assert.equal(result.spaceContribution, null);
  assert.match(result.explanation, /Available capacity: 0 tokens/);
  assert.match(result.explanation, /no space remains/i);
  assert.doesNotMatch(result.explanation, /NaN|Infinity|%/);
  assert.equal(result.warning.confirm, "none");
  assert.ok(result.text.includes("No context space remains"));
});

test("keeps missing capacity visibly unknown and preserves supplied estimate label", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 900, loaded: true }],
  });
  assert.equal(score.contextCapacity, null);
  assert.equal(score.level, null);

  const warning = describeScore(score, {
    estimate: true,
    personPresent: false,
  });
  const customEstimateLabel = "Estimate: capacity reported as pending.";
  const result = explainWarningCountVersusSpace(score, warning, {
    estimateLabel: customEstimateLabel,
    includeExplanation: true,
  });

  assert.equal(result.headline, "? Unknown: unknown");
  assert.equal(result.spaceContribution, null);
  assert.match(result.explanation, /Available capacity: unknown/);
  assert.ok(result.explanation.includes(customEstimateLabel));
  assert.ok(result.text.includes(customEstimateLabel));
  assert.ok(renderUpdate(result.view).main.includes(customEstimateLabel));
  assert.ok(
    result.text.includes(
      "Estimate: the agent did not report its context size.",
    ),
  );
  assert.doesNotMatch(result.explanation, /NaN|Infinity|%/);
});

test("uses a custom multiplier and rejects invalid multipliers", () => {
  const input = {
    items: Array.from({ length: 4 }, () => ({
      kind: "tool",
      tokens: 2_500,
      loaded: true,
    })),
    totalContext: 100_000,
    multiplier: 10,
  };
  const score = calculateLoadScore(input);
  assert.equal(score.display, "52");
  assert.equal(score.level, "slow-down");

  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const result = explainWarningCountVersusSpace(score, warning, {
    multiplier: 10,
    includeExplanation: true,
  });

  assert.equal(result.multiplier, 10);
  assert.equal(result.itemCountContribution, 2);
  assert.equal(result.spaceContribution, 50);
  assert.match(result.explanation, /multiplier 10 \(contribution: 50\)/);
  assert.ok(result.text.includes(SLOW_DOWN_MESSAGE));

  assert.throws(
    () => explainWarningCountVersusSpace(score, warning, { multiplier: -1 }),
    RangeError,
  );
  assert.throws(
    () =>
      explainWarningCountVersusSpace(score, warning, {
        multiplier: Number.NaN,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      explainWarningCountVersusSpace(score, warning, {
        multiplier: Number.POSITIVE_INFINITY,
      }),
    RangeError,
  );
});

test("keeps explanation optional and never changes the approval flow", () => {
  const score = calculateLoadScore({
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    freeContext: 60_000,
  });
  assert.equal(score.level, "strong-warning");

  const clickWarning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const waitingWarning = describeScore(score, {
    estimate: false,
    personPresent: false,
  });

  assert.equal(clickWarning.confirm, "click");
  assert.equal(waitingWarning.confirm, "waiting");

  const compactClick = explainWarningCountVersusSpace(score, clickWarning);
  assert.equal(compactClick.includeExplanation, false);
  assert.doesNotMatch(compactClick.text, /Item count:/);
  assert.doesNotMatch(
    renderUpdate(compactClick.view).main,
    /Score contribution explanation/,
  );
  assert.ok(compactClick.text.includes(SLOW_DOWN_MESSAGE));
  assert.match(compactClick.text, /Confirm before loading/);
  assert.match(renderUpdate(compactClick.view).main, /Confirm before loading/);
  assert.equal(compactClick.warning.confirm, "click");
  assert.equal(mayLoad(compactClick.warning, false), false);
  assert.equal(mayLoad(compactClick.warning, true), true);

  const expandedWaiting = explainWarningCountVersusSpace(
    score,
    waitingWarning,
    { includeExplanation: true },
  );
  assert.equal(expandedWaiting.includeExplanation, true);
  assert.match(expandedWaiting.text, /Item count: 20/);
  assert.match(
    renderUpdate(expandedWaiting.view).main,
    /Score contribution explanation/,
  );
  assert.ok(expandedWaiting.text.includes(SLOW_DOWN_MESSAGE));
  assert.match(
    expandedWaiting.text,
    /Waiting for a person to confirm; loading is paused/,
  );
  assert.match(
    renderUpdate(expandedWaiting.view).main,
    /Waiting for a person to confirm; loading is paused/,
  );
  assert.equal(expandedWaiting.warning.confirm, "waiting");
  assert.equal(mayLoad(expandedWaiting.warning, false), false);
  assert.equal(mayLoad(expandedWaiting.warning, true), false);
});

test("uses the score's own display and level for the headline", () => {
  const score = calculateLoadScore({
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
    totalContext: 32_000,
  });
  assert.equal(score.display, "56.9");
  assert.equal(score.level, "slow-down");

  const mismatchedWarning = {
    score: "99",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    note: null,
    confirm: "click",
  };

  const result = explainWarningCountVersusSpace(score, mismatchedWarning, {
    includeExplanation: true,
  });
  assert.equal(result.headline, "> Slow down: 56.9");
  assert.ok(result.text.startsWith("> Slow down: 56.9"));
  assert.match(renderUpdate(result.view).main, /&gt; Slow down: 56\.9/);
  assert.equal(result.warning.confirm, "click");
});
