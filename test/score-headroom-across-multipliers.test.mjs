import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const examples = [
  { tokens: 900, capacity: { totalContext: 1_000_000 }, display: "14.5" },
  { tokens: 300, capacity: { totalContext: 200_000 }, display: "17.5" },
  { tokens: 900, capacity: { totalContext: 200_000 }, display: "32.5" },
  { tokens: 300, capacity: { totalContext: 32_000 }, display: "56.9" },
  { tokens: 900, capacity: { freeContext: 60_000 }, display: "85" },
];

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function withTokens(input, index, tokens, multiplier) {
  return {
    ...input,
    multiplier,
    items: input.items.map((item, itemIndex) =>
      itemIndex === index ? { ...item, tokens } : item,
    ),
  };
}

function levelFor(display) {
  const score = Number(display);
  if (score >= 75) return "strong-warning";
  if (score >= 50) return "slow-down";
  if (score >= 25) return "warning";
  return "good";
}

test("checks one item's full display interval at sampled multipliers for all five decisions examples", () => {
  const multipliers = [0, 2.5, 5, 10];
  for (const example of examples) {
    const input = { items: tools(20, example.tokens), ...example.capacity };
    assert.equal(
      calculateLoadScore({ ...input, multiplier: 5 }).display,
      example.display,
    );

    const compared = compareLoadScoreMultiplierDisplayIntervals(
      input,
      multipliers,
    );
    for (const multiplier of multipliers) {
      const direct = calculateLoadScore({ ...input, multiplier });
      const grouped = compared.levels.find(({ multipliers: values }) =>
        values.includes(multiplier),
      );
      assert.equal(grouped?.level, direct.level, `multiplier ${multiplier}`);
      assert.equal(
        compared.unknownMultipliers.includes(multiplier),
        direct.level === null,
      );

      const interval = calculateScoreRoundingHeadroom(
        { ...input, multiplier },
        0,
      );
      if (interval.status === "finite") {
        assert.equal(
          calculateLoadScore(
            withTokens(input, 0, interval.minimumTokens, multiplier),
          ).display,
          interval.display,
        );
        assert.equal(
          calculateLoadScore(
            withTokens(input, 0, interval.maximumTokens, multiplier),
          ).display,
          interval.display,
        );
        if (interval.minimumTokens > 0) {
          assert.notEqual(
            calculateLoadScore(
              withTokens(input, 0, interval.minimumTokens - 1, multiplier),
            ).display,
            interval.display,
            "token immediately below interval",
          );
        }
        assert.notEqual(
          calculateLoadScore(
            withTokens(input, 0, interval.maximumTokens + 1, multiplier),
          ).display,
          interval.display,
          "token immediately above interval",
        );
      } else {
        assert.equal(interval.status, "constant");
        assert.equal(interval.display, direct.display);
      }
    }
  }
});

test("separates display digit changes from warning level changes", () => {
  const input = { items: tools(20, 900), totalContext: 200_000 };
  const multipliers = [5, 5.1, 10];
  const compared = compareLoadScoreMultiplierDisplayIntervals(
    input,
    multipliers,
  );
  const scores = multipliers.map((multiplier) =>
    calculateLoadScore({ ...input, multiplier }),
  );

  assert.notEqual(scores[0].display, scores[1].display);
  assert.equal(scores[0].level, scores[1].level);
  assert.notEqual(scores[1].level, scores[2].level);
  assert.deepEqual(
    compared.levels.flatMap(({ multipliers: values }) => values),
    multipliers,
  );
  for (const score of scores)
    assert.equal(score.level, levelFor(score.display));
});

test("checks half-up ties at each warning threshold and adjacent legal token counts", () => {
  for (const threshold of [25, 50, 75]) {
    const input = {
      items: [{ kind: "tool", tokens: 0, loaded: true }],
      totalContext: 100,
      multiplier: 0.1,
    };
    const tieTokens = 20 * threshold - 11;
    const tied = withTokens(input, 0, tieTokens, 0.1);
    const direct = calculateLoadScore(tied);
    assert.equal(direct.display, String(threshold));
    assert.equal(direct.level, levelFor(String(threshold)));

    const interval = calculateScoreRoundingHeadroom(tied, 0);
    assert.equal(interval.status, "finite");
    if (interval.status !== "finite") continue;
    for (const tokens of [interval.minimumTokens, interval.maximumTokens]) {
      assert.equal(
        calculateLoadScore(withTokens(input, 0, tokens, 0.1)).display,
        interval.display,
      );
    }
    if (interval.minimumTokens > 0) {
      assert.notEqual(
        calculateLoadScore(
          withTokens(input, 0, interval.minimumTokens - 1, 0.1),
        ).display,
        interval.display,
      );
    }
    assert.notEqual(
      calculateLoadScore(withTokens(input, 0, interval.maximumTokens + 1, 0.1))
        .display,
      interval.display,
    );
  }
});

test("handles zero multiplier, unknown capacity, and fixed measured resident size", () => {
  const constant = {
    items: [{ kind: "tool", tokens: 123, loaded: true }],
    totalContext: 1000,
    multiplier: 0,
  };
  assert.deepEqual(calculateScoreRoundingHeadroom(constant, 0), {
    status: "constant",
    display: "0.5",
  });
  assert.deepEqual(
    compareLoadScoreMultiplierDisplayIntervals(constant, [0]).levels.map(
      ({ multipliers }) => multipliers,
    ),
    [[0], [], [], []],
  );

  const unknown = { items: tools(20, 900) };
  assert.deepEqual(calculateScoreRoundingHeadroom(unknown, 0), {
    status: "unknown",
  });
  assert.deepEqual(
    compareLoadScoreMultiplierDisplayIntervals(unknown, [0, 5])
      .unknownMultipliers,
    [0, 5],
  );

  const retained = {
    items: [
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 500,
      },
      { kind: "tool", tokens: 900, loaded: true },
    ],
    freeContext: 9_500,
  };
  const baseline = calculateLoadScore({ ...retained, multiplier: 5 });
  assert.equal(baseline.contextCapacity, 10_000);
  for (const multiplier of [2, 5, 8]) {
    const interval = calculateScoreRoundingHeadroom(
      { ...retained, multiplier },
      1,
    );
    assert.equal(interval.status, "finite");
    if (interval.status !== "finite") continue;
    for (const tokens of [interval.minimumTokens, interval.maximumTokens]) {
      const score = calculateLoadScore(
        withTokens(retained, 1, tokens, multiplier),
      );
      assert.equal(score.contextCapacity, 10_000);
      assert.equal(score.tokensUsed, 300 + tokens);
      assert.equal(score.display, interval.display);
    }
  }
});
