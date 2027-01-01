import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";

function levelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function formatTenths(tenths) {
  const whole = tenths / 10n;
  const fraction = tenths % 10n;
  return fraction === 0n ? `${whole}` : `${whole}.${fraction}`;
}

/**
 * Independently computes a prefix score from integer itemCount, tokensUsed,
 * contextCapacity, and multiplier using exact BigInt arithmetic and half-up tenths.
 */
function independentScore(
  itemCount,
  tokensUsed,
  contextCapacity,
  multiplier = 5,
) {
  if (contextCapacity === null || contextCapacity === 0) {
    return {
      itemCount,
      tokensUsed,
      contextCapacity,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }
  const n = BigInt(itemCount);
  const t = BigInt(tokensUsed);
  const c = BigInt(contextCapacity);
  const m = BigInt(multiplier);
  const numerator = n * c + 100n * m * t;
  const denominator = 2n * c;
  const tenths = (20n * numerator + denominator) / (2n * denominator);
  const percentUsed = (tokensUsed / contextCapacity) * 100;
  const rawScore = (itemCount + multiplier * percentUsed) / 2;
  return {
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed,
    rawScore,
    display: formatTenths(tenths),
    level: levelFromTenths(tenths),
  };
}

function expectedFirstCrossing(baseline, steps) {
  let previous = baseline;
  for (const step of steps) {
    if (
      previous.level !== null &&
      step.score.level !== null &&
      previous.level !== step.score.level
    ) {
      return {
        step: step.step,
        itemIndex: step.itemIndex,
        from: previous.level,
        to: step.score.level,
        score: step.score,
      };
    }
    previous = step.score;
  }
  return null;
}

function assertMatchesIndependent(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
  if (expected.rawScore === null) {
    assert.equal(actual.rawScore, null, `${label}: rawScore`);
    assert.equal(actual.percentUsed, null, `${label}: percentUsed`);
  } else {
    assert.ok(
      Math.abs(actual.rawScore - expected.rawScore) < 1e-12,
      `${label}: rawScore (${actual.rawScore} != ${expected.rawScore})`,
    );
    assert.ok(
      Math.abs(actual.percentUsed - expected.percentUsed) < 1e-12,
      `${label}: percentUsed (${actual.percentUsed} != ${expected.percentUsed})`,
    );
  }
}

function verifyRun(
  input,
  expansions,
  { itemCount, initialTokens, contextCapacity, multiplier = 5 },
  label,
) {
  const result = calculateScoreJointExpansion(input, expansions);
  assertMatchesIndependent(
    result.baseline,
    independentScore(itemCount, initialTokens, contextCapacity, multiplier),
    `${label}: baseline`,
  );

  let runningTokens = initialTokens;
  for (let i = 0; i < expansions.length; i += 1) {
    const step = result.steps[i];
    const expansion = expansions[i];
    runningTokens += expansion.additionalTokens;
    assert.equal(step.step, i + 1, `${label}: step number ${i + 1}`);
    assert.equal(
      step.itemIndex,
      expansion.itemIndex,
      `${label}: step itemIndex ${i + 1}`,
    );
    assert.equal(
      step.additionalTokens,
      expansion.additionalTokens,
      `${label}: step additionalTokens ${i + 1}`,
    );
    assertMatchesIndependent(
      step.score,
      independentScore(itemCount, runningTokens, contextCapacity, multiplier),
      `${label}: step ${i + 1}`,
    );
  }

  assert.deepEqual(
    result.finalScore,
    expansions.length === 0
      ? result.baseline
      : result.steps[result.steps.length - 1].score,
    `${label}: finalScore matches last step`,
  );
  assert.deepEqual(
    result.firstCrossing,
    expectedFirstCrossing(result.baseline, result.steps),
    `${label}: firstCrossing matches first displayed level change`,
  );
  return result;
}

function rotate(values, offset) {
  const k = ((offset % values.length) + values.length) % values.length;
  return [...values.slice(k), ...values.slice(0, k)];
}

test("all five documented examples redistribute tool budgets identically across opposite orders and a rotation", () => {
  const examples = [
    {
      name: "1M total, 900-token tools",
      tokensEach: 900,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      display: "14.5",
      level: "good",
      expectsReversal: false,
    },
    {
      name: "200K total, 300-token tools",
      tokensEach: 300,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      display: "17.5",
      level: "good",
      expectsReversal: false,
    },
    {
      name: "200K total, 900-token tools",
      tokensEach: 900,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      display: "32.5",
      level: "warning",
      expectsReversal: true,
    },
    {
      name: "32K free, 300-token tools",
      tokensEach: 300,
      context: { freeContext: 32_000 },
      capacity: 32_000,
      display: "56.9",
      level: "slow-down",
      expectsReversal: true,
    },
    {
      name: "60K free mid-session, 900-token tools",
      tokensEach: 900,
      context: { totalContext: 200_000, freeContext: 60_000 },
      capacity: 60_000,
      display: "85",
      level: "strong-warning",
      expectsReversal: true,
    },
  ];

  for (const example of examples) {
    const fullItems = Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: example.tokensEach,
      loaded: true,
    }));
    const fullScore = calculateLoadScore({
      items: fullItems,
      ...example.context,
    });
    assertMatchesIndependent(
      fullScore,
      independentScore(20, 20 * example.tokensEach, example.capacity),
      `${example.name}: full documented example`,
    );
    assert.equal(
      fullScore.display,
      example.display,
      `${example.name}: display`,
    );
    assert.equal(fullScore.level, example.level, `${example.name}: level`);

    // Redistribute each tool budget into initial tokens + later growth so that
    // initial + additional === tokensEach for every tool and final usage is unchanged.
    const items = [];
    const expansions = [];
    let initialTokens = 0;
    for (let index = 0; index < 20; index += 1) {
      const initial =
        Math.floor(example.tokensEach / 10) * (index % 3 === 0 ? 1 : 2);
      const additional = example.tokensEach - initial;
      items.push({ kind: "tool", tokens: initial, loaded: true });
      expansions.push({ itemIndex: index, additionalTokens: additional });
      initialTokens += initial;
    }

    const input = { items, ...example.context };
    const forward = expansions;
    const reverse = [...expansions].reverse();
    const rotated = rotate(expansions, 7);

    const meta = {
      itemCount: 20,
      initialTokens,
      contextCapacity: example.capacity,
    };
    const rForward = verifyRun(input, forward, meta, `${example.name} forward`);
    const rReverse = verifyRun(input, reverse, meta, `${example.name} reverse`);
    const rRotated = verifyRun(input, rotated, meta, `${example.name} rotated`);

    assert.deepEqual(
      rForward.finalScore,
      fullScore,
      `${example.name}: forward final`,
    );
    assert.deepEqual(
      rReverse.finalScore,
      fullScore,
      `${example.name}: reverse final`,
    );
    assert.deepEqual(
      rRotated.finalScore,
      fullScore,
      `${example.name}: rotated final`,
    );

    if (example.expectsReversal) {
      assert.ok(
        rForward.firstCrossing !== null,
        `${example.name}: forward crosses`,
      );
      assert.ok(
        rReverse.firstCrossing !== null,
        `${example.name}: reverse crosses`,
      );
      assert.ok(
        rRotated.firstCrossing !== null,
        `${example.name}: rotated crosses`,
      );
      const crossingItems = new Set([
        rForward.firstCrossing.itemIndex,
        rReverse.firstCrossing.itemIndex,
        rRotated.firstCrossing.itemIndex,
      ]);
      assert.ok(
        crossingItems.size > 1,
        `${example.name}: expected first crossing to move to a different item`,
      );
    } else {
      assert.equal(
        rForward.firstCrossing,
        null,
        `${example.name}: forward no crossing`,
      );
      assert.equal(
        rReverse.firstCrossing,
        null,
        `${example.name}: reverse no crossing`,
      );
      assert.equal(
        rRotated.firstCrossing,
        null,
        `${example.name}: rotated no crossing`,
      );
    }
  }
});

test("half-up tenth ties immediately below 25, 50, and 75 reverse the crossing item", () => {
  // With itemCount = 20, capacity = 200_000, multiplier = 5:
  // rawScore = (20 + tokens / 400) / 2 = 10 + tokens / 800
  // Exact half-up ties (.95) occur at tokens = 11_960 (24.95 -> "25"),
  // 31_960 (49.95 -> "50"), and 51_960 (74.95 -> "75").
  const boundaries = [
    {
      name: "good -> warning at 24.95",
      targetTieTokens: 11_960,
      fromDisplay: "24.9",
      fromLevel: "good",
      toDisplay: "25",
      toLevel: "warning",
    },
    {
      name: "warning -> slow-down at 49.95",
      targetTieTokens: 31_960,
      fromDisplay: "49.9",
      fromLevel: "warning",
      toDisplay: "50",
      toLevel: "slow-down",
    },
    {
      name: "slow-down -> strong-warning at 74.95",
      targetTieTokens: 51_960,
      fromDisplay: "74.9",
      fromLevel: "slow-down",
      toDisplay: "75",
      toLevel: "strong-warning",
    },
  ];

  for (const b of boundaries) {
    const capacity = 200_000;
    const basePerItem = Math.floor((b.targetTieTokens - 10) / 20);
    const initialTokens = basePerItem * 20;
    const delta = b.targetTieTokens - initialTokens;

    const items = Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: basePerItem,
      loaded: true,
    }));
    const input = { items, totalContext: capacity };

    // Confirm the integer total immediately below the half-up tie stays in the lower level.
    const justBelow = calculateLoadScore({
      items: items.map((item, idx) =>
        idx === 0 ? { ...item, tokens: item.tokens + delta - 1 } : item,
      ),
      totalContext: capacity,
    });
    assertMatchesIndependent(
      justBelow,
      independentScore(20, b.targetTieTokens - 1, capacity),
      `${b.name}: just below tie`,
    );
    assert.equal(justBelow.display, b.fromDisplay, `${b.name}: below display`);
    assert.equal(justBelow.level, b.fromLevel, `${b.name}: below level`);

    // Split the exact delta across three items so any two leave us strictly below the tie,
    // and the final 1-token or larger step crosses onto the exact .95 tie.
    const expansions = [
      { itemIndex: 0, additionalTokens: delta - 2 },
      { itemIndex: 1, additionalTokens: 1 },
      { itemIndex: 2, additionalTokens: 1 },
    ];
    const forward = expansions;
    const reverse = [...expansions].reverse();
    const rotated = rotate(expansions, 1);

    const meta = {
      itemCount: 20,
      initialTokens,
      contextCapacity: capacity,
    };
    const rForward = verifyRun(input, forward, meta, `${b.name} forward`);
    const rReverse = verifyRun(input, reverse, meta, `${b.name} reverse`);
    const rRotated = verifyRun(input, rotated, meta, `${b.name} rotated`);

    for (const [orderName, run] of [
      ["forward", rForward],
      ["reverse", rReverse],
      ["rotated", rRotated],
    ]) {
      assert.equal(
        run.finalScore.display,
        b.toDisplay,
        `${b.name} ${orderName}: final display`,
      );
      assert.equal(
        run.finalScore.level,
        b.toLevel,
        `${b.name} ${orderName}: final level`,
      );
      assert.equal(
        run.firstCrossing.step,
        3,
        `${b.name} ${orderName}: crosses on final step`,
      );
      assert.equal(
        run.firstCrossing.from,
        b.fromLevel,
        `${b.name} ${orderName}: from level`,
      );
      assert.equal(
        run.firstCrossing.to,
        b.toLevel,
        `${b.name} ${orderName}: to level`,
      );
    }

    assert.equal(
      rForward.firstCrossing.itemIndex,
      2,
      `${b.name}: forward item`,
    );
    assert.equal(
      rReverse.firstCrossing.itemIndex,
      0,
      `${b.name}: reverse item`,
    );
    assert.equal(
      rRotated.firstCrossing.itemIndex,
      0,
      `${b.name}: rotated item`,
    );
    assert.notEqual(
      rForward.firstCrossing.itemIndex,
      rReverse.firstCrossing.itemIndex,
      `${b.name}: crossing moved between opposite orders`,
    );
  }
});

test("starting strong warning and unknown window report null firstCrossing across orders", () => {
  // Starting strong warning in the 60K free mid-session case:
  // initial 16_000 tokens -> (20 + 5 * 16_000 / 60_000 * 100) / 2 = 76.666... -> "76.7"
  // final 18_000 tokens -> "85" (still strong-warning).
  const strongItems = Array.from({ length: 20 }, (_, index) => ({
    kind: "tool",
    tokens: index < 4 ? 400 : 900,
    loaded: true,
  }));
  const strongInput = {
    items: strongItems,
    totalContext: 200_000,
    freeContext: 60_000,
  };
  const strongExpansions = [0, 1, 2, 3].map((itemIndex) => ({
    itemIndex,
    additionalTokens: 500,
  }));
  const strongMeta = {
    itemCount: 20,
    initialTokens: 16_000,
    contextCapacity: 60_000,
  };
  const sForward = verifyRun(
    strongInput,
    strongExpansions,
    strongMeta,
    "strong-warning forward",
  );
  const sReverse = verifyRun(
    strongInput,
    [...strongExpansions].reverse(),
    strongMeta,
    "strong-warning reverse",
  );
  const sRotated = verifyRun(
    strongInput,
    rotate(strongExpansions, 2),
    strongMeta,
    "strong-warning rotated",
  );

  for (const run of [sForward, sReverse, sRotated]) {
    assert.equal(run.baseline.level, "strong-warning");
    assert.equal(run.baseline.contextCapacity, 60_000);
    assert.equal(run.finalScore.display, "85");
    assert.equal(run.finalScore.level, "strong-warning");
    assert.equal(run.firstCrossing, null);
  }
  assert.deepEqual(sForward.finalScore, sReverse.finalScore);
  assert.deepEqual(sForward.finalScore, sRotated.finalScore);

  // Unknown window (no totalContext or freeContext):
  const unknownInput = { items: strongItems };
  const unknownMeta = {
    itemCount: 20,
    initialTokens: 16_000,
    contextCapacity: null,
  };
  const uForward = verifyRun(
    unknownInput,
    strongExpansions,
    unknownMeta,
    "unknown forward",
  );
  const uReverse = verifyRun(
    unknownInput,
    [...strongExpansions].reverse(),
    unknownMeta,
    "unknown reverse",
  );
  const uRotated = verifyRun(
    unknownInput,
    rotate(strongExpansions, 2),
    unknownMeta,
    "unknown rotated",
  );

  for (const run of [uForward, uReverse, uRotated]) {
    assert.equal(run.baseline.display, "unknown");
    assert.equal(run.baseline.level, null);
    assert.equal(run.finalScore.display, "unknown");
    assert.equal(run.finalScore.level, null);
    assert.equal(run.firstCrossing, null);
  }
  assert.deepEqual(uForward.finalScore, uReverse.finalScore);
  assert.deepEqual(uForward.finalScore, uRotated.finalScore);
});

test("retained skills count and undisclosed tools stay excluded as controls", () => {
  // Base 60K free mid-session tools redistributed across initial + growth.
  const baseTools = Array.from({ length: 20 }, (_, index) => ({
    kind: "tool",
    tokens: index % 2 === 0 ? 100 : 200,
    loaded: true,
  }));
  const retainedSkill = {
    kind: "skill",
    tokens: 600,
    loaded: false,
    resident: true,
    inContext: true,
    residentTokens: 600,
  };
  const undisclosedTools = [
    { kind: "tool", tokens: 5_000, loaded: true, definitionInContext: false },
    {
      kind: "tool",
      tokens: 4_000,
      loaded: true,
      resident: true,
      definitionInContext: false,
    },
  ];

  // Keeping freeContext at 59_400 + 600 resident skill tokens preserves 60_000 capacity.
  const withoutUndisclosed = {
    items: [...baseTools, retainedSkill],
    totalContext: 200_000,
    freeContext: 59_400,
  };
  const withUndisclosed = {
    items: [...baseTools, retainedSkill, ...undisclosedTools],
    totalContext: 200_000,
    freeContext: 59_400,
  };

  const expansions = baseTools.map((tool, itemIndex) => ({
    itemIndex,
    additionalTokens: 900 - tool.tokens,
  }));
  const meta = {
    itemCount: 21,
    initialTokens: 3_000 + 600,
    contextCapacity: 60_000,
  };

  for (const [label, order] of [
    ["forward", expansions],
    ["reverse", [...expansions].reverse()],
    ["rotated", rotate(expansions, 5)],
  ]) {
    const clean = verifyRun(
      withoutUndisclosed,
      order,
      meta,
      `retained skill ${label}`,
    );
    const controlled = verifyRun(
      withUndisclosed,
      order,
      meta,
      `with undisclosed tools ${label}`,
    );
    assert.deepEqual(
      controlled,
      clean,
      `${label}: undisclosed tools must have zero effect on scoring or crossings`,
    );
    assert.ok(clean.firstCrossing !== null, `${label}: crosses level`);
  }

  assert.throws(
    () =>
      calculateScoreJointExpansion(withUndisclosed, [
        { itemIndex: 21, additionalTokens: 100 },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreJointExpansion(withUndisclosed, [
        { itemIndex: 22, additionalTokens: 100 },
      ]),
    RangeError,
  );
});
