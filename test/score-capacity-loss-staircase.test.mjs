import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const items = [
  { kind: "tool", tokens: 11, loaded: true, resident: true, residentTokens: 7 },
  {
    kind: "skill",
    tokens: 13,
    loaded: true,
    resident: true,
    residentTokens: 3,
  },
  { kind: "skill", tokens: 5, loaded: false, inContext: true },
  { kind: "tool", tokens: 100, loaded: true, definitionInContext: false },
  { kind: "tool", tokens: 17, loaded: true },
];
const itemCount = 4;
const tokensUsed = 46;
const residentTokens = 10;
const multiplierNumerator = 3n;
const multiplierDenominator = 2n;
const multiplier = 1.5;

function expectedForFreeSpace(freeSpace) {
  const capacity = BigInt(residentTokens + freeSpace);
  // Ten times the score is (10*count + 1000*m*tokens/capacity)/2.
  // Round its exact rational value to the nearest integer, with ties upward.
  const numerator =
    10n * BigInt(itemCount) * multiplierDenominator * capacity +
    1000n * multiplierNumerator * BigInt(tokensUsed);
  const denominator = 2n * multiplierDenominator * capacity;
  const tenths = (2n * numerator + denominator) / (2n * denominator);
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  const decimal = tenths % 10n;
  return {
    itemCount,
    tokensUsed,
    contextCapacity: Number(capacity),
    percentUsed: (tokensUsed / Number(capacity)) * 100,
    rawScore:
      (itemCount + multiplier * ((tokensUsed / Number(capacity)) * 100)) / 2,
    display: `${tenths / 10n}${decimal ? `.${decimal}` : ""}`,
    level,
    tenths,
  };
}

test("fixed mixed load follows the exact capacity-loss staircase in both directions", () => {
  const forward = [];
  for (let freeSpace = 1; freeSpace <= 180; freeSpace += 1) {
    const expected = expectedForFreeSpace(freeSpace);
    const actual = calculateLoadScore({
      items,
      freeContext: freeSpace,
      multiplier,
    });
    assert.deepEqual(
      actual,
      {
        itemCount: expected.itemCount,
        tokensUsed: expected.tokensUsed,
        contextCapacity: expected.contextCapacity,
        percentUsed: expected.percentUsed,
        rawScore: expected.rawScore,
        display: expected.display,
        level: expected.level,
      },
      `freeContext=${freeSpace}`,
    );
    forward.push(actual);
  }

  const displays = forward.map(({ display }) => Number(display));
  assert.ok(
    displays.every(
      (value, index) => index === 0 || value <= displays[index - 1],
    ),
  );
  assert.ok(
    forward.some(
      (result, index) => index > 0 && result.level !== forward[index - 1].level,
    ),
    "the sweep should cross warning levels",
  );
  assert.ok(
    forward.some(
      (result, index) =>
        index > 0 &&
        Number(result.display) < Number(forward[index - 1].display) - 0.1,
    ),
    "some adjacent free-space values should skip displayed tenths",
  );

  for (let freeSpace = 180; freeSpace >= 1; freeSpace -= 1) {
    assert.deepEqual(
      calculateLoadScore({ items, freeContext: freeSpace, multiplier }),
      forward[freeSpace - 1],
      `reverse freeContext=${freeSpace}`,
    );
  }
});

test("half-up ties and the measured-resident capacity floor remain distinct from unknown capacity", () => {
  // At capacity 24, the exact displayed-tenths value is 1457.5, so it rounds up.
  const tie = calculateLoadScore({ items, freeContext: 14, multiplier });
  assert.equal(tie.contextCapacity, 24);
  assert.equal(tie.display, "145.8");
  assert.equal(tie.level, "strong-warning");

  const zeroFree = calculateLoadScore({ items, freeContext: 0, multiplier });
  assert.equal(zeroFree.itemCount, itemCount);
  assert.equal(zeroFree.tokensUsed, tokensUsed);
  assert.equal(zeroFree.contextCapacity, residentTokens);
  assert.equal(zeroFree.display, "347");
  assert.equal(zeroFree.level, "strong-warning");

  const unknown = calculateLoadScore({ items, multiplier });
  assert.equal(unknown.itemCount, itemCount);
  assert.equal(unknown.tokensUsed, tokensUsed);
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});
