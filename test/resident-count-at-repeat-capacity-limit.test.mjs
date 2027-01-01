import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

function representations(zeroCount, skillTokens = 200) {
  const residents = [
    { kind: "tool", tokens: 120, loaded: true, resident: true },
    { kind: "skill", tokens: 80, loaded: true, resident: true },
  ];
  const zeros = Array.from({ length: zeroCount }, () => ({
    kind: "tool",
    tokens: 0,
    loaded: true,
    resident: true,
  }));

  // The growing skill occupied 100 tokens when free space was measured.
  // The unloaded tool's text entered context later and is still present.
  const items = [
    {
      kind: "skill",
      tokens: skillTokens,
      loaded: true,
      resident: true,
      residentTokens: 100,
    },
    { kind: "tool", tokens: 58, loaded: false, inContext: true },
  ];
  const freeContext = 9_700;
  return {
    listed: { freeContext, items: [...residents, ...zeros, ...items] },
    compressed: {
      freeContext,
      items,
      residentCount: 2 + zeroCount,
      residentTokens: 200,
    },
    zerosOnly: {
      freeContext,
      items: [...residents, ...items],
      residentCount: zeroCount,
      residentTokens: 0,
    },
  };
}

function withDefinitions(input, count, tokens) {
  const additions = Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
  return { ...input, items: [...input.items, ...additions] };
}

function checkedScore(input, count, tokens) {
  const score = calculateLoadScore(input);
  assert.equal(score.contextCapacity, 10_000);
  assert.equal(score.tokensUsed, tokens);
  assert.equal(score.itemCount, count);
  return score;
}

// The two loads use 458 tokens each. One more zero-token resident moves
// the displayed score from 14.5 to 15, taking the last slot at every level.
for (const { tokensEach, zeroCount, fits } of [
  { tokensEach: 180, zeroCount: 2, fits: [2, 7, 12] },
  { tokensEach: 180, zeroCount: 3, fits: [1, 6, 11] },
  { tokensEach: 0, zeroCount: 2, fits: [20, 70, 120] },
  { tokensEach: 0, zeroCount: 3, fits: [19, 69, 119] },
]) {
  test(`${tokensEach}-token definitions fit equally with ${zeroCount} zero-token residents listed or compressed`, () => {
    const expected = [25, 50, 75].map((threshold, index) => ({
      threshold,
      status: "possible",
      additionalItems: fits[index],
    }));
    for (const [name, input] of Object.entries(representations(zeroCount))) {
      const scoreAt = (added) =>
        checkedScore(
          withDefinitions(input, added, tokensEach),
          4 + zeroCount + added,
          458 + added * tokensEach,
        );

      assert.equal(scoreAt(0).display, zeroCount === 2 ? "14.5" : "15", name);
      assert.deepEqual(
        calculateRepeatedItemCapacities(input, tokensEach),
        expected,
        name,
      );
      for (const { threshold, additionalItems } of expected) {
        assert.ok(Number(scoreAt(additionalItems).display) < threshold, name);
        assert.ok(
          Number(scoreAt(additionalItems + 1).display) >= threshold,
          name,
        );
      }
    }
  });
}

function checkRemainingSlots(input, threshold, additionalItems, name) {
  const expected = {
    threshold,
    status: additionalItems === null ? "impossible" : "possible",
    additionalItems,
  };
  for (const tokensEach of [0, 180]) {
    const row = calculateRepeatedItemCapacities(input, tokensEach).find(
      (result) => result.threshold === threshold,
    );
    assert.deepEqual(row, expected, `${name}, ${tokensEach}-token definitions`);
  }
}

// At each limit one more zero-token resident reaches the half-up tie.
// Reducing the grown skill by one token puts the display just below it.
for (const [threshold, zerosAtLimit, below, reached] of [
  [25, 23, "good", "warning"],
  [50, 73, "warning", "slow-down"],
  [75, 123, "slow-down", "strong-warning"],
]) {
  test(`distinguishes zero slots below ${threshold} from reaching it by rounding`, () => {
    for (const [zeroCount, skillTokens, display, level, additionalItems] of [
      [zerosAtLimit - 1, 200, String(threshold - 0.5), below, 0],
      [zerosAtLimit, 199, String(threshold - 0.1), below, 0],
      [zerosAtLimit, 200, String(threshold), reached, null],
    ]) {
      const inputs = representations(zeroCount, skillTokens);
      for (const [name, input] of Object.entries(inputs)) {
        const count = 4 + zeroCount;
        const tokens = 200 + skillTokens + 58;
        const score = checkedScore(input, count, tokens);
        assert.ok(score.rawScore < threshold, name);
        assert.equal(score.display, display, name);
        assert.equal(score.level, level, name);
        checkRemainingSlots(input, threshold, additionalItems, name);

        if (additionalItems === 0) {
          // Even a definition with no tokens consumes the last half point.
          const next = checkedScore(
            withDefinitions(input, 1, 0),
            count + 1,
            tokens,
          );
          assert.ok(Number(next.display) >= threshold, name);
        }
      }
    }
  });
}
