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

function expandedWarning(count, tokens, totalContext, multiplier) {
  return expandedLoad({
    items: Array.from({ length: count }, () => ({
      kind: "tool",
      tokens,
      loaded: true,
    })),
    totalContext,
    multiplier,
  });
}

function expandedLoad(input) {
  const score = calculateLoadScore(input);
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  return explainWarningCountVersusSpace(score, warning, {
    multiplier: input.multiplier,
    includeExplanation: true,
  });
}

function renderings(result) {
  return [result.text, renderUpdate(result.view).main];
}

test("reports equal contributions despite rounding in either direction", () => {
  for (const count of [28, 11]) {
    const result = expandedWarning(count, 200, 100_000, 5);
    assert.equal(result.itemCountContribution, count / 2);
    assert.equal(result.spaceContribution, count / 2);
    for (const output of renderings(result)) {
      assert.match(output, /Item count and occupied space contribute equally/);
      assert.doesNotMatch(output, /More of the score/);
      assert.ok(
        output.includes(`Item count: ${count} (contribution: ${count / 2})`),
      );
      assert.ok(output.includes(`multiplier 5 (contribution: ${count / 2})`));
    }
  }
});

test("distinguishes real differences even within a hundredth of a point", () => {
  for (const [tokens, points, leader] of [
    [199.999, /contribution: (?:about )?0\.4999975\)/, "item count"],
    [200.001, /contribution: (?:about )?0\.5000025\)/, "occupied space"],
  ]) {
    const result = expandedWarning(1, tokens, 100_000, 5);
    for (const output of renderings(result)) {
      assert.match(output, points);
      assert.ok(output.includes(`More of the score comes from ${leader}`));
    }
  }
});

test("preserves a small multiplier alongside its nonzero contribution", () => {
  const result = expandedWarning(50, 1_000, 100_000, 0.004);
  assert.equal(result.score.display, "25.1");
  for (const output of renderings(result)) {
    assert.match(
      output,
      /50% of capacity with multiplier 0\.004 \(contribution: 0\.1\)/,
    );
  }
});

test("preserves small percentages even with a large multiplier", () => {
  const result = expandedWarning(1, 40, 1_000_000, 12_500);
  for (const output of renderings(result)) {
    assert.match(
      output,
      /0\.004% of capacity with multiplier 12,500 \(contribution: 25\)/,
    );
  }
});

test("marks rounded percentages and contributions while retaining the supplied multiplier", () => {
  const result = expandedWarning(1, 0.001, 0.003, 0.000123456789);
  for (const output of renderings(result)) {
    assert.match(output, /Occupied tokens: 0\.001\./);
    assert.match(output, /Available capacity: 0\.003 tokens/);
    assert.match(
      output,
      /about 33\.33\d*% of capacity with multiplier 0\.000123456789/,
    );
    assert.match(output, /contribution: about 0\.00205\d*/);
  }
});

for (const [multiplier, contribution, leader] of [
  [1e-308, 50, "occupied space"],
  [0, 0, "item count"],
]) {
  test(`keeps the space contribution when percentage overflows with multiplier ${multiplier}`, () => {
    const result = expandedWarning(1, 1e308, 1, multiplier);
    assert.equal(result.score.rawScore, 0.5 + contribution);
    assert.equal(result.spaceContribution, contribution);
    assert.equal(result.percentUsed, null);
    for (const output of renderings(result)) {
      assert.match(output, /percentage unavailable/i);
      assert.ok(
        output.includes(
          `multiplier ${multiplier} (contribution: ${contribution})`,
        ),
      );
      assert.ok(output.includes(`More of the score comes from ${leader}`));
      assert.doesNotMatch(output, /NaN|Infinity|∞|%|contribute equally/);
    }
  });
}

test("counts resident and newly loaded items once in a tie", () => {
  const score = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 1_200, resident: true, loaded: false },
      ...Array.from({ length: 10 }, () => ({
        kind: "tool",
        tokens: 100,
        loaded: true,
      })),
    ],
    freeContext: 98_800,
  });
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const result = explainWarningCountVersusSpace(score, warning, {
    includeExplanation: true,
  });
  assert.equal(result.itemCountContribution, 5.5);
  assert.equal(result.spaceContribution, 5.5);
  for (const output of renderings(result)) {
    assert.match(output, /Item count: 11 \(contribution: 5\.5\)/);
    assert.match(output, /Occupied tokens: 2,200/);
    assert.match(output, /Available capacity: 100,000 tokens/);
    assert.match(output, /contribute equally/);
  }
});

test("distinguishes product overflow from an unrepresentable contribution", () => {
  const finite = expandedWarning(1, 2, 100, Number.MAX_VALUE);
  assert.equal(finite.spaceContribution, Number.MAX_VALUE);
  const overflow = expandedWarning(1, 3, 100, Number.MAX_VALUE);
  assert.equal(overflow.spaceContribution, null);
  for (const output of renderings(overflow)) {
    assert.match(output, /3% of capacity/);
    assert.match(output, /contribution: unavailable/);
    assert.doesNotMatch(
      output,
      /NaN|Infinity|∞|contribute equally|More of the score/,
    );
  }
});

test("retains a small contribution when a positive percentage underflows", () => {
  const result = expandedWarning(1, 1e-30, 1e300, 1e308);
  assert.equal(result.percentUsed, null);
  assert.ok(Math.abs(result.spaceContribution - 5e-21) < 1e-35);
  for (const output of renderings(result)) {
    assert.match(output, /percentage unavailable/);
    assert.match(output, /contribution: (?:about )?5e-21/);
    assert.doesNotMatch(output, /0%/);
  }
});

function assertContribution(result, value, displayed, leader) {
  assert.equal(result.spaceContribution, value);
  for (const output of renderings(result)) {
    assert.ok(output.includes(`(contribution: ${displayed})`), output);
    assert.ok(
      output.includes(`More of the score comes from ${leader}.`),
      output,
    );
    assert.doesNotMatch(output, /contribute equally|NaN|Infinity|∞/);
  }
}

test("preserves a half-point space lead even at a large item count", () => {
  const result = expandedLoad({
    items: [],
    residentCount: 2_000_000_000_000_000,
    residentTokens: 2_000_000_000_000_001,
    totalContext: 1e16,
    multiplier: 1e14,
  });
  assert.equal(result.headline, "!! Strong warning: 2000000000000000.5");
  assert.equal(result.itemCountContribution, 1e15);
  assertContribution(
    result,
    1_000_000_000_000_000.5,
    "1,000,000,000,000,000.5",
    "occupied space",
  );
});

test("keeps a small multiplier increase visible for ordinary tools", () => {
  const result = expandedWarning(50, 200, 100_000, 5.000000000000004);
  assert.equal(result.itemCountContribution, 25);
  assert.equal(result.score.tokensUsed, 10_000);
  assertContribution(
    result,
    25.00000000000002,
    "25.00000000000002",
    "occupied space based on the rounded totals",
  );
});

test("keeps a narrow count lead for a resident skill and new tools", () => {
  const result = expandedLoad({
    items: [
      { kind: "skill", tokens: 200, resident: true, loaded: false },
      ...Array.from({ length: 49 }, () => ({
        kind: "tool",
        tokens: 200,
        loaded: true,
      })),
    ],
    freeContext: 99_800,
    multiplier: 4.999999999999996,
  });
  assert.equal(result.itemCountContribution, 25);
  assert.equal(result.score.tokensUsed, 10_000);
  assert.equal(result.score.contextCapacity, 100_000);
  assertContribution(
    result,
    24.99999999999998,
    "24.99999999999998",
    "item count based on the rounded totals",
  );
});

test("compares before rounding even when both terms round to the same number", () => {
  const result = expandedWarning(
    1,
    1.0000000000000002,
    100,
    0.9999999999999998,
  );
  assertContribution(
    result,
    0.5,
    "just under 0.5",
    "item count based on the rounded totals",
  );
});

test("display rounding cannot move space to the other side of count", () => {
  const result = expandedLoad({
    items: [],
    residentCount: 2_000_000_002,
    residentTokens: 2_000_000_003,
    totalContext: 100,
    multiplier: 1,
  });
  assert.equal(result.itemCountContribution, 1_000_000_001);
  assertContribution(
    result,
    1_000_000_001.5,
    "1,000,000,001.5",
    "occupied space",
  );
});

test("recovers a tiny contribution lost from the rounded score after percentage overflow", () => {
  const result = expandedLoad({
    items: [],
    residentCount: 50,
    residentTokens: 1e308,
    totalContext: 50,
    multiplier: 1e-323,
  });
  assert.equal(result.score.rawScore, 25);
  assert.equal(result.percentUsed, null);
  assertContribution(result, 1e-15, "1e-15", "item count");
});

test("does not amplify rounding of a subnormal percentage", () => {
  const result = expandedLoad({
    items: [],
    residentCount: 50,
    residentTokens: 3e-26,
    totalContext: 1e300,
    multiplier: 1e308,
  });
  assert.equal(result.score.percentUsed, Number.MIN_VALUE);
  for (const output of renderings(result)) {
    assert.match(output, /about 5e-324% of capacity/);
  }
  assertContribution(result, 1.5e-16, "1.5e-16", "item count");
});

test("marks positive contributions that round to zero unavailable", () => {
  for (const result of [
    expandedWarning(1, 1e-30, 1e300, 1),
    expandedWarning(1, 1, 1000, Number.MIN_VALUE),
  ]) {
    assert.equal(result.spaceContribution, null);
    for (const output of renderings(result)) {
      assert.match(output, /contribution: unavailable/);
      assert.doesNotMatch(output, /contribute equally|More of the score/);
    }
  }
});

test("rounds a representable subnormal space contribution only once", () => {
  const result = expandedWarning(1, 1, 100, Number.MIN_VALUE);
  assertContribution(result, Number.MIN_VALUE, "about 5e-324", "item count");
});

function explainWithInput(input, score = calculateLoadScore(input)) {
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  return explainWarningCountVersusSpace(score, warning, {
    input,
    includeExplanation: true,
  });
}

test("distinguishes just below the confirmation threshold from an exact half-up score", () => {
  for (const [tokens, multiplier, contribution, headline, confirm] of [
    [36_000, 4.136111111111111, "just under 74.45", "Slow down: 74.9", "none"],
    [29_780, 5, "74.45", "Strong warning: 75", "click"],
  ]) {
    const input = {
      items: [{ kind: "tool", loaded: true, tokens }],
      totalContext: 100_000,
      multiplier,
    };
    // The two exact terms are 74.449999999999998 and 74.45.
    for (const result of [explainWithInput(input), expandedLoad(input)]) {
      assertContribution(result, 74.45, contribution, "occupied space");
      assert.equal(result.warning.confirm, confirm);
      assert.equal(mayLoad(result.warning, false), confirm === "none");
      assert.equal(mayLoad(result.warning, true), true);
      for (const output of renderings(result)) {
        assert.ok(output.includes(headline));
        assert.ok(output.includes(SLOW_DOWN_MESSAGE));
        assert.ok(output.includes("Item count: 1 (contribution: 0.5)"));
        assert.equal(
          output.includes("Confirm before loading."),
          confirm === "click",
        );
      }
    }
  }
});

test("keeps extra digits when shortening a mixed load's contribution would imply slow-down", () => {
  const result = explainWithInput({
    items: [
      { kind: "skill", tokens: 2_000, resident: true, loaded: false },
      { kind: "tool", tokens: 17_580, loaded: true },
    ],
    freeContext: 98_000,
    multiplier: 4.99999999,
  });
  assert.equal(result.itemCountContribution, 1);
  assertContribution(result, 48.9499999021, "48.9499999021", "occupied space");
  for (const output of renderings(result)) {
    assert.match(output, /! Warning: 49\.9/);
    assert.match(output, /Occupied tokens: 19,580/);
    assert.match(output, /Available capacity: 100,000 tokens/);
    assert.match(output, /19\.58% of capacity/);
  }
});

test("qualifies usage when the percentage and contribution both round up to the confirmation boundary", () => {
  const result = explainWithInput({
    items: [
      { kind: "skill", tokens: 29_579, resident: true, loaded: false },
      { kind: "tool", tokens: 0.9999999999999999, loaded: true },
    ],
    freeContext: 70_421,
  });
  assert.equal(result.headline, "> Slow down: 74.9");
  assert.equal(result.warning.confirm, "none");
  assertContribution(result, 73.95, "just under 73.95", "occupied space");
  for (const output of renderings(result)) {
    assert.match(output, /about 29\.58% of capacity/);
  }
});

test("shows a half point lost when a large space contribution becomes a number", () => {
  const result = explainWithInput({
    items: [
      { kind: "tool", tokens: 1e16, loaded: true },
      { kind: "tool", tokens: 1, loaded: true },
    ],
    totalContext: 100,
    multiplier: 1,
  });
  assert.equal(result.headline, "!! Strong warning: 5000000000000001.5");
  assert.equal(result.itemCountContribution, 1);
  assertContribution(result, 5e15, "5,000,000,000,000,000.5", "occupied space");
});

const largeResidentLoad = {
  residentCount: 1_999_999_999_999_999,
  residentTokens: 1e16,
  multiplier: 2e13,
};

for (const [term, load, display, value, formatted, leader] of [
  [
    "occupied tokens",
    { items: [{ kind: "tool", tokens: 1, loaded: true }], totalContext: 1e16 },
    "2000000000000000.1",
    1_000_000_000_000_000.1,
    "1,000,000,000,000,000.1",
    "occupied space",
  ],
  [
    "available capacity",
    { items: [{ kind: "tool", tokens: 0, loaded: true }], freeContext: 1 },
    "1999999999999999.9",
    999_999_999_999_999.9,
    "999,999,999,999,999.9",
    "item count",
  ],
]) {
  const input = { ...largeResidentLoad, ...load };

  test(`uses the original input when rounding ${term} hides a tenth-point lead`, () => {
    const result = explainWithInput(input);
    assert.equal(result.multiplier, input.multiplier);
    assert.equal(result.score.tokensUsed, 1e16);
    assert.equal(result.score.contextCapacity, 1e16);
    assert.equal(result.headline, `!! Strong warning: ${display}`);
    assert.equal(result.itemCountContribution, 1e15);
    assertContribution(result, value, formatted, leader);
    for (const output of renderings(result)) {
      assert.match(output, /rounded for display/);
    }
  });

  test(`withholds the space contribution when rounding ${term} changes the headline`, () => {
    const result = expandedLoad(input);
    assert.equal(result.spaceContribution, null);
    assert.equal(result.percentUsed, 100);
    for (const output of renderings(result)) {
      assert.ok(output.includes(`!! Strong warning: ${display}`));
      assert.match(output, /contribution: unavailable/);
      assert.match(
        output,
        /rounded totals cannot reproduce the displayed score/i,
      );
      assert.doesNotMatch(
        output,
        /contribute equally|More of the score|just (over|under)/,
      );
      assert.match(output, /Confirm before loading/);
    }
  });
}

test("qualifies a score-only tie when even the headline hides a fractional token", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 1, loaded: false, resident: true },
      { kind: "tool", tokens: 1e-17, loaded: true },
    ],
    freeContext: 49,
    multiplier: 1,
  };
  const tie = {
    ...input,
    items: [input.items[0], { ...input.items[1], tokens: 0 }],
  };
  const estimated = expandedLoad(input);
  assert.deepEqual(estimated.score, calculateLoadScore(tie));
  for (const output of renderings(estimated)) {
    assert.match(output, /contribute equally based on the rounded totals/);
  }
  const exact = explainWithInput(input);
  assert.equal(exact.itemCountContribution, 1);
  assertContribution(exact, 1, "just over 1", "occupied space");
  for (const output of renderings(explainWithInput(tie))) {
    assert.match(output, /Item count and occupied space contribute equally\./);
  }
});

test("rejects original inputs for a different load even when the display matches", () => {
  const input = {
    items: [{ kind: "tool", tokens: 200, loaded: true }],
    totalContext: 100_000,
  };
  const score = calculateLoadScore(input);
  const other = { ...input, items: [{ ...input.items[0], tokens: 201 }] };
  assert.equal(calculateLoadScore(other).display, score.display);
  assert.throws(() => explainWithInput(other, score), /input does not match/);
});

test("rejects a conflicting multiplier even when it leaves the headline unchanged", () => {
  const input = {
    items: [{ kind: "tool", tokens: 200, loaded: true }],
    totalContext: 100_000,
    multiplier: 5,
  };
  const score = calculateLoadScore(input);
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  assert.throws(
    () =>
      explainWarningCountVersusSpace(score, warning, {
        input,
        multiplier: 5.000000000000004,
      }),
    /multiplier does not match/,
  );
});

test("keeps a score-only contribution when core adjusts the count to zero", () => {
  const score = calculateLoadScore(
    {
      items: [{ kind: "tool", tokens: 200, loaded: true }],
      totalContext: 100_000,
    },
    -1,
  );
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const result = explainWarningCountVersusSpace(score, warning, {
    includeExplanation: true,
  });
  assert.equal(result.itemCountContribution, 0);
  assert.equal(result.percentUsed, 0.2);
  assertContribution(result, 0.5, "0.5", "occupied space");
});

for (const residentCount of [0, 2]) {
  test(`counts listing tokens without counting the listing alongside ${residentCount} residents`, () => {
    const input = {
      items: [
        {
          kind: "tool",
          tokens: 4_000,
          loaded: true,
          definitionInContext: false,
        },
        { kind: "skill", tokens: 3_000, loaded: false, inContext: true },
      ],
      totalContext: 10_000,
      residentCount,
      residentTokens: 0,
    };
    const score = calculateLoadScore(input, -1);
    const warning = describeScore(score, {
      estimate: false,
      personPresent: false,
    });
    assert.throws(
      () => explainWarningCountVersusSpace(score, warning, { input }),
      /input does not match/,
    );
    const result = explainWarningCountVersusSpace(score, warning, {
      input,
      itemCountAdjustment: -1,
      includeExplanation: true,
    });
    assert.equal(
      result.headline,
      `!! Strong warning: ${75 + residentCount / 2}`,
    );
    assert.equal(result.itemCountContribution, residentCount / 2);
    assert.equal(result.percentUsed, 30);
    assertContribution(result, 75, "75", "occupied space");
    assert.equal(result.warning.confirm, "waiting");
    assert.equal(mayLoad(result.warning, true), false);
    for (const output of renderings(result)) {
      assert.ok(output.includes(SLOW_DOWN_MESSAGE));
      assert.match(
        output,
        /Waiting for a person to confirm; loading is paused/,
      );
      assert.ok(
        output.includes(
          `Item count: ${residentCount} (contribution: ${residentCount / 2})`,
        ),
      );
      assert.match(output, /Occupied tokens: 3,000/);
      assert.match(
        output,
        /30% of capacity with multiplier 5 \(contribution: 75\)/,
      );
    }
  });
}

// The two decimal inputs add to 4.5e-323, but tokensUsed rounds to 4.4e-323.
for (const [changed, totalContext, multiplier, contribution] of [
  [["percentUsed", "rawScore"], 1e-14, 5e306, 1.125],
  [["percentUsed"], 1e-14, 1, 2.25e-307],
  [["rawScore"], 50, 4e307, 1.8e-15],
]) {
  test(`withholds space when rounded tokens change ${changed.join(" and ")} but preserve the headline`, () => {
    const input = {
      items: [5e-324, 4e-323].map((tokens) => ({
        kind: "tool",
        loaded: true,
        tokens,
      })),
      residentCount: 48,
      residentTokens: 0,
      totalContext,
      multiplier,
    };
    const result = expandedLoad(input);
    const { score } = result;
    const rounded = calculateLoadScore({
      ...input,
      items: [],
      residentCount: score.itemCount,
      residentTokens: score.tokensUsed,
    });
    assert.equal(rounded.display, score.display);
    assert.deepEqual(
      ["percentUsed", "rawScore"].filter((key) => rounded[key] !== score[key]),
      changed,
    );
    assert.equal(result.percentUsed, score.percentUsed);
    assert.equal(result.spaceContribution, null);
    for (const output of renderings(result)) {
      assert.match(output, /contribution: unavailable/);
      assert.match(output, /precision/);
      assert.match(output, /about [\d.e+-]+% of capacity/);
      assert.doesNotMatch(
        output,
        /contribute equally|More of the score|cannot reproduce the displayed score/,
      );
    }
    const exact = explainWithInput(input);
    assertContribution(exact, contribution, String(contribution), "item count");
  });
}

function tinyLoad(tokens, multiplier) {
  return {
    items: tokens.map((tokens) => ({ kind: "tool", tokens, loaded: true })),
    residentCount: 50 - tokens.length,
    residentTokens: 0,
    totalContext: 1e-322,
    multiplier,
  };
}

test("labels space estimates when different subnormal totals give identical scores", () => {
  const split = tinyLoad([5e-324, 4e-323], 0.05);
  const single = tinyLoad([4.4e-323], 0.05);
  const score = calculateLoadScore(split);
  assert.deepEqual(score, calculateLoadScore(single));
  assert.equal(score.display, "26.1");
  assert.equal(score.tokensUsed, 4.4e-323);
  for (const [input, percent, points] of [
    [split, 45, 1.125],
    [single, 44, 1.1],
  ]) {
    const estimate = expandedLoad(input);
    for (const output of renderings(estimate)) {
      assert.match(
        output,
        /Occupied space \(estimate from rounded totals\): 44% of capacity with multiplier 0\.05 \(contribution: 1\.1\)/,
      );
    }
    const exact = explainWithInput(input, score);
    assert.equal(exact.percentUsed, percent);
    assertContribution(exact, points, String(points), "item count");
    for (const output of renderings(exact)) {
      assert.ok(output.includes(`Occupied space: ${percent}% of capacity`));
      assert.doesNotMatch(output, /estimate from rounded totals/);
    }
  }
});

test("uses the percentage that makes count win without changing the warning", () => {
  const input = tinyLoad([4.4e-323], 1.12);
  const result = explainWithInput(input);
  assert.equal(result.score.percentUsed, 45);
  assert.equal(result.percentUsed, 44);
  assert.equal(result.headline, "! Warning: 49.6");
  assert.equal(result.warning.confirm, "none");
  assert.equal(result.itemCountContribution, 25);
  assertContribution(result, 24.64, "24.64", "item count");
  for (const output of renderings(result)) {
    assert.match(output, /! Warning: 49\.6/);
    assert.match(output, /44% of capacity with multiplier 1\.12/);
    assert.doesNotMatch(output, /45%|Confirm before loading/);
  }
});

test("recovers the unweighted percentage even with a zero multiplier", () => {
  const result = explainWithInput(tinyLoad([4.4e-323], 0));
  assert.equal(result.percentUsed, 44);
  assertContribution(result, 0, "0", "item count");
  for (const output of renderings(result)) {
    assert.match(
      output,
      /44% of capacity with multiplier 0 \(contribution: 0\)/,
    );
  }
});

test("uses exact resident and free space when capacity rounds down", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 5e-324, resident: true, loaded: false },
      { kind: "tool", tokens: 9.4e-323, loaded: true },
    ],
    freeContext: 4e-323,
    multiplier: 2,
  };
  // Decimal inputs occupy 9.9e-323 of 4.5e-323 available tokens.
  const result = explainWithInput(input);
  assert.equal(result.itemCountContribution, 1);
  assert.equal(result.percentUsed, 220);
  assertContribution(result, 220, "220", "occupied space");
  assert.equal(result.warning.confirm, "click");
  for (const output of renderings(result)) {
    assert.match(output, /220% of capacity with multiplier 2/);
    assert.match(output, /Confirm before loading/);
    assert.ok(output.includes(SLOW_DOWN_MESSAGE));
  }
});

test("qualifies a score-only estimate when a normal total loses one token", () => {
  const input = {
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    residentCount: 49,
    residentTokens: 1e16,
    totalContext: 1e16,
    multiplier: 0.1,
  };
  const estimate = expandedLoad(input);
  assert.equal(estimate.spaceContribution, 5);
  for (const output of renderings(estimate)) {
    assert.match(output, /Occupied space \(estimate from rounded totals\)/);
  }
  assert.equal(explainWithInput(input).spaceContribution, 5.000000000000001);
});

test("copies inherited score fields into a frozen snapshot", () => {
  const input = {
    items: [{ kind: "tool", loaded: true, tokens: 3_000 }],
    totalContext: 10_000,
  };
  const score = calculateLoadScore(input);
  const result = explainWithInput(input, Object.create(score));
  assert.deepEqual(result.score, score);
  assert.ok(Object.isFrozen(result.score));
  assert.equal(result.headline, "!! Strong warning: 75.5");
  assertContribution(result, 75, "75", "occupied space");
});

test("preserves inherited warning fields and a non-enumerable click requirement", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", loaded: true, tokens: 3_000 }],
    totalContext: 10_000,
  });
  const warning = describeScore(score, { estimate: true, personPresent: true });
  const hiddenWarning = Object.create(warning, {
    confirm: { value: warning.confirm, enumerable: false },
  });
  const result = explainWarningCountVersusSpace(score, hiddenWarning, {
    includeExplanation: true,
  });

  assert.deepEqual(result.warning, warning);
  assert.ok(Object.isFrozen(result.warning));
  assert.equal(result.warning.confirm, "click");
  for (const clicked of [false, true]) {
    assert.equal(
      mayLoad(result.warning, clicked),
      mayLoad(hiddenWarning, clicked),
    );
  }
  for (const output of [
    ...renderings(result),
    renderUpdate(result.view).announcement,
  ]) {
    assert.match(output, /!! Strong warning: 75\.5/);
    assert.ok(output.includes(SLOW_DOWN_MESSAGE));
    assert.ok(output.includes(warning.note));
    assert.match(output, /Confirm before loading/);
  }
});

test("reads a prototype capacity getter once for validation and calculation", () => {
  let reads = 0;
  class Load {
    items = [{ kind: "tool", loaded: true, tokens: 3_000 }];
    get totalContext() {
      reads++;
      return 10_000;
    }
  }
  const input = new Load();
  const score = calculateLoadScore(input);
  reads = 0;
  const result = explainWithInput(input, score);
  assert.equal(reads, 1);
  assert.equal(result.headline, "!! Strong warning: 75.5");
  assertContribution(result, 75, "75", "occupied space");
});

test("uses the validated token count in both renderings when a getter changes", () => {
  let reads = 0;
  const tool = Object.create({
    kind: "tool",
    loaded: true,
    get tokens() {
      // Allow both passes of initial scoring and validation, then change.
      return ++reads <= 4 ? 3_000 : 0;
    },
  });
  const input = { items: [tool], totalContext: 10_000 };
  const score = calculateLoadScore(input);
  const initialReads = reads;
  const result = explainWithInput(input, score);

  assert.equal(result.itemCountContribution, 0.5);
  assertContribution(result, 75, "75", "occupied space");
  assert.equal(result.percentUsed, 30);
  for (const output of renderings(result)) {
    assert.match(output, /!! Strong warning: 75\.5/);
    assert.match(output, /Occupied tokens: 3,000/);
    assert.match(output, /30% of capacity with multiplier 5/);
  }
  assert.equal(reads - initialReads, 1);
});

test("reads each inherited item field once in a mixed load", () => {
  const resident = {
    kind: "tool",
    loaded: false,
    tokens: 1_200,
    definitionInContext: true,
    inContext: true,
    resident: true,
    residentTokens: 1_000,
  };
  const skill = { kind: "skill", loaded: true, tokens: 800 };
  const score = calculateLoadScore({
    items: [resident, skill],
    freeContext: 9_000,
  });
  const prototype = {};
  const reads = [];
  for (const [field, value] of Object.entries(resident)) {
    Object.defineProperty(prototype, field, {
      get() {
        reads.push(field);
        return value;
      },
    });
  }
  const result = explainWithInput(
    { items: [Object.create(prototype), skill], freeContext: 9_000 },
    score,
  );

  assert.deepEqual(reads.sort(), Object.keys(resident).sort());
  assert.equal(result.itemCountContribution, 1);
  assertContribution(result, 50, "50", "occupied space");
  for (const output of renderings(result)) {
    assert.match(output, /Occupied tokens: 2,000/);
    assert.match(output, /Available capacity: 10,000 tokens/);
    assert.match(output, /20% of capacity with multiplier 5/);
  }
});

test("snapshots inherited resident and new load fields once, including the multiplier", () => {
  let reads = 0;
  const input = Object.create({
    items: [
      { kind: "skill", loaded: false, resident: true, tokens: 1_200 },
      { kind: "tool", loaded: true, tokens: 800 },
    ],
    residentCount: 1,
    residentTokens: 500,
    freeContext: 8_300,
    get multiplier() {
      reads++;
      return 2;
    },
  });
  const score = calculateLoadScore(input);
  reads = 0;
  const result = explainWithInput(input, score);
  assert.equal(reads, 1);
  assert.equal(result.itemCountContribution, 1.5);
  assertContribution(result, 25, "25", "occupied space");
  for (const output of renderings(result)) {
    assert.match(output, /Occupied tokens: 2,500/);
    assert.match(output, /Available capacity: 10,000 tokens/);
    assert.match(output, /25% of capacity with multiplier 2/);
    assert.doesNotMatch(output, /rounded for display/);
  }
});

const roundedUsage = {
  ...tinyLoad([5e-324, 4.4e-323], 0.5),
  totalContext: 5e-323,
};

test("explains why equal rounded totals can represent less than full capacity", () => {
  const result = explainWithInput(roundedUsage);
  assert.equal(result.score.tokensUsed, result.score.contextCapacity);
  assert.equal(result.headline, "! Warning: 49.5");
  assert.equal(result.percentUsed, 98);
  assertContribution(result, 24.5, "24.5", "item count");
  for (const output of renderings(result)) {
    assert.match(output, /Occupied tokens: 5e-323/);
    assert.match(output, /Available capacity: 5e-323 tokens/);
    assert.match(
      output,
      /Occupied tokens and available capacity are rounded for display/,
    );
    assert.match(output, /98% of capacity/);
  }
});

test("marks reported usage approximate when rounded totals cannot reproduce the score", () => {
  const result = expandedLoad(roundedUsage);
  assert.equal(result.headline, "! Warning: 49.5");
  assert.equal(result.spaceContribution, null);
  for (const output of renderings(result)) {
    assert.match(output, /about 100% of capacity/);
    assert.match(output, /rounded totals cannot reproduce the displayed score/);
    assert.match(output, /contribution: unavailable/);
  }
});
