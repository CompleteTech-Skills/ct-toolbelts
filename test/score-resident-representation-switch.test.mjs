import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function expectedFromLedger({
  count,
  tokens,
  freeContext,
  measuredResidentTokens,
  multiplierNumerator = 5n,
  multiplierDenominator = 1n,
}) {
  const capacity = freeContext + measuredResidentTokens;
  const countBig = BigInt(count);
  const tokensBig = BigInt(tokens);
  const capacityBig = BigInt(capacity);
  const numerator =
    countBig * multiplierDenominator * capacityBig +
    100n * multiplierNumerator * tokensBig;
  const denominator = 2n * multiplierDenominator * capacityBig;
  const tenths = (20n * numerator + denominator) / (2n * denominator);
  const whole = tenths / 10n;
  const fraction = tenths % 10n;
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed: (tokens / capacity) * 100,
    display: fraction === 0n ? `${whole}` : `${whole}.${fraction}`,
    level:
      tenths >= 750n
        ? "strong-warning"
        : tenths >= 500n
          ? "slow-down"
          : tenths >= 250n
            ? "warning"
            : "good",
  };
}

function assertMatchesLedger(actual, ledger, label) {
  assert.equal(actual.itemCount, ledger.itemCount, `${label}: item count`);
  assert.equal(actual.tokensUsed, ledger.tokensUsed, `${label}: tokens used`);
  assert.equal(
    actual.contextCapacity,
    ledger.contextCapacity,
    `${label}: context capacity`,
  );
  assert.ok(
    Math.abs(actual.percentUsed - ledger.percentUsed) < 1e-12,
    `${label}: percentage used`,
  );
  assert.equal(actual.display, ledger.display, `${label}: display`);
  assert.equal(actual.level, ledger.level, `${label}: level`);
}

function tool(id, tokens, overrides = {}) {
  return {
    id,
    kind: "tool",
    tokens,
    loaded: true,
    ...overrides,
  };
}

function skill(id, tokens, overrides = {}) {
  return {
    id,
    kind: "skill",
    tokens,
    loaded: true,
    ...overrides,
  };
}

test("resident representation can rotate between previews without changing the ledger", () => {
  const anchors = [
    { tokens: 900, totalContext: 1_000_000, score: "14.5" },
    { tokens: 300, totalContext: 200_000, score: "17.5" },
    { tokens: 900, totalContext: 200_000, score: "32.5" },
    { tokens: 300, freeContext: 32_000, score: "56.9" },
    { tokens: 900, freeContext: 60_000, score: "85" },
  ];

  for (const [index, anchor] of anchors.entries()) {
    const items = Array.from({ length: 20 }, (_, itemIndex) =>
      tool(`anchor-${index}-${itemIndex}`, anchor.tokens),
    );
    const result = calculateLoadScore({ items, ...anchor });
    const capacity = anchor.totalContext ?? anchor.freeContext;
    const ledger = expectedFromLedger({
      count: 20,
      tokens: 20 * anchor.tokens,
      freeContext: capacity,
      measuredResidentTokens: 0,
    });
    assertMatchesLedger(result, ledger, `decision example ${index + 1}`);
    assert.equal(result.display, anchor.score, `decision example ${index + 1}`);
  }

  const cohortTokens = 20 * 900;
  const freeContext = 58_000;
  const measuredOccupancy = cohortTokens + 500 + 300;
  const cohort = Array.from({ length: 20 }, (_, index) =>
    tool(`cohort-${index}`, 900, {
      resident: true,
      residentTokens: 900,
    }),
  );
  const expandingSkill = skill("expanding-skill", 500, {
    resident: true,
    residentTokens: 500,
  });
  const leavingTool = tool("leaving-tool", 300, {
    resident: true,
    residentTokens: 300,
  });

  const preview = (listedIndexes, skillState, toolState, multiplier = 5) => {
    const explicitlyListed = cohort.filter((_, index) =>
      listedIndexes.includes(index),
    );
    const anonymousCount = cohort.length - explicitlyListed.length;
    const anonymousTokens = anonymousCount * 900;
    const items = [
      ...explicitlyListed,
      { ...expandingSkill, ...skillState },
      { ...leavingTool, ...toolState },
      // An unseen definition has no current text and is not part of measured
      // occupancy. Its estimate must not enter either count or capacity.
      tool("unseen-definition", 700, {
        loaded: false,
        resident: false,
        definitionInContext: false,
      }),
    ];
    const input = {
      items,
      freeContext,
      residentCount: anonymousCount,
      residentTokens: anonymousTokens,
      multiplier,
    };
    const currentSkillPresent = skillState.inContext !== false;
    const currentToolPresent = toolState.inContext !== false;
    const count =
      anonymousCount +
      explicitlyListed.length +
      Number(currentSkillPresent) +
      Number(currentToolPresent);
    const tokens =
      anonymousTokens +
      explicitlyListed.length * 900 +
      (currentSkillPresent ? skillState.tokens : 0) +
      (currentToolPresent ? toolState.tokens : 0);
    const ledger = expectedFromLedger({
      count,
      tokens,
      freeContext,
      measuredResidentTokens: measuredOccupancy,
      multiplierNumerator: BigInt(multiplier),
    });
    return { result: calculateLoadScore(input), ledger };
  };

  const rotations = [
    { listed: [], skill: { tokens: 500 }, tool: { tokens: 300 } },
    { listed: [0, 2, 4, 6, 8], skill: { tokens: 500 }, tool: { tokens: 300 } },
    {
      listed: [1, 3, 5, 7, 9, 11, 13, 15, 17, 19],
      skill: { tokens: 500 },
      tool: { tokens: 300 },
    },
    {
      listed: cohort.map((_, index) => index),
      skill: { tokens: 500 },
      tool: { tokens: 300 },
    },
    {
      listed: [0, 3, 6, 9, 12, 15, 18],
      skill: { tokens: 800 },
      tool: { tokens: 300 },
    },
    {
      listed: [2, 5, 8, 11, 14, 17],
      skill: { tokens: 800 },
      tool: { tokens: 300, loaded: false, inContext: true },
    },
    {
      listed: [1, 4, 7, 10, 13, 16, 19],
      skill: { tokens: 800 },
      tool: { tokens: 300, loaded: false, inContext: false },
    },
  ];

  for (const [index, state] of rotations.entries()) {
    const { result, ledger } = preview(state.listed, state.skill, state.tool);
    assertMatchesLedger(result, ledger, `preview ${index + 1}`);
  }

  const alternateMultiplier = preview(
    [0, 4, 8, 12, 16],
    { tokens: 800 },
    { tokens: 300, loaded: false, inContext: false },
    3,
  );
  assertMatchesLedger(
    alternateMultiplier.result,
    alternateMultiplier.ledger,
    "multiplier 3",
  );
});

test("half-up ties select each warning boundary after representation rotation", () => {
  const cases = [
    {
      count: 1,
      tokens: 978,
      capacity: 10_000,
      display: "25",
      level: "warning",
    },
    {
      count: 1,
      tokens: 1_978,
      capacity: 10_000,
      display: "50",
      level: "slow-down",
    },
    {
      count: 1,
      tokens: 2_978,
      capacity: 10_000,
      display: "75",
      level: "strong-warning",
    },
  ];

  for (const [index, boundary] of cases.entries()) {
    const detailed = [
      tool(`boundary-${index}`, boundary.tokens, { resident: true }),
    ];
    const anonymous = calculateLoadScore({
      items: [],
      totalContext: boundary.capacity,
      residentTokens: boundary.tokens,
      residentCount: boundary.count,
    });
    const listed = calculateLoadScore({
      items: detailed,
      totalContext: boundary.capacity,
    });
    const ledger = expectedFromLedger({
      count: boundary.count,
      tokens: boundary.tokens,
      freeContext: boundary.capacity,
      measuredResidentTokens: 0,
    });
    assertMatchesLedger(
      anonymous,
      ledger,
      `anonymous boundary ${boundary.display}`,
    );
    assertMatchesLedger(listed, ledger, `listed boundary ${boundary.display}`);
    assert.equal(anonymous.display, boundary.display);
    assert.equal(anonymous.level, boundary.level);
    assert.deepEqual(listed, anonymous, `boundary ${boundary.display}`);
  }
});
