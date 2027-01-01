import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";

function sumTokens(items) {
  return items.reduce((sum, item) => sum + item.tokens, 0);
}

function summarizeResidents(
  unchangedResidents,
  explicitItems,
  compressedCount,
  options,
) {
  const kept = unchangedResidents.slice(
    0,
    unchangedResidents.length - compressedCount,
  );
  const summarized = unchangedResidents.slice(
    unchangedResidents.length - compressedCount,
  );
  const input = {
    items: [...kept, ...explicitItems],
    ...options,
  };
  if (compressedCount > 0) {
    input.residentCount = summarized.length;
    input.residentTokens = sumTokens(summarized);
  }
  return input;
}

function atFree(input, freeContext) {
  return calculateLoadScore({ ...input, freeContext });
}

function assertBoundedBand(input, expectedTotals, expectedBand) {
  const current = calculateLoadScore(input);
  assert.equal(current.itemCount, expectedTotals.itemCount);
  assert.equal(current.tokensUsed, expectedTotals.tokensUsed);
  assert.equal(current.contextCapacity, expectedTotals.contextCapacity);
  if (expectedTotals.display !== undefined) {
    assert.equal(current.display, expectedTotals.display);
  }
  if (expectedTotals.level !== undefined) {
    assert.equal(current.level, expectedTotals.level);
  }

  const band = calculateScoreDisplayCapacityBand(input);
  assert.equal(band.status, "bounded");
  assert.equal(band.display, current.display);
  assert.ok(band.lowerCapacity >= 1);
  assert.ok(band.upperCapacity >= band.lowerCapacity);
  if (expectedBand !== undefined) {
    assert.deepEqual(band, expectedBand);
  }

  const lowerScore = atFree(input, band.lowerCapacity);
  assert.equal(lowerScore.display, band.display);
  assert.equal(
    lowerScore.contextCapacity,
    band.lowerCapacity + expectedTotals.residentTokens,
  );
  if (band.lowerCapacity > 1) {
    const belowLower = atFree(input, band.lowerCapacity - 1);
    assert.notEqual(belowLower.display, band.display);
    assert.equal(
      belowLower.contextCapacity,
      band.lowerCapacity - 1 + expectedTotals.residentTokens,
    );
  }

  const upperScore = atFree(input, band.upperCapacity);
  assert.equal(upperScore.display, band.display);
  assert.equal(
    upperScore.contextCapacity,
    band.upperCapacity + expectedTotals.residentTokens,
  );
  const aboveUpper = atFree(input, band.upperCapacity + 1);
  assert.notEqual(aboveUpper.display, band.display);
  assert.equal(
    aboveUpper.contextCapacity,
    band.upperCapacity + 1 + expectedTotals.residentTokens,
  );

  return band;
}

test("compressing twenty 300-token resident tools preserves the full 56.9 capacity band", async (t) => {
  const tools = Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 300,
    loaded: true,
    resident: true,
  }));
  const expectedTotals = {
    itemCount: 20,
    tokensUsed: 6_000,
    residentTokens: 6_000,
    contextCapacity: 32_000,
    display: "56.9",
    level: "slow-down",
  };

  let referenceBand;
  for (const compressedCount of [0, 1, 5, 10, 15, 20]) {
    await t.test(`${compressedCount} summarized of 20`, () => {
      const input = summarizeResidents(tools, [], compressedCount, {
        freeContext: 26_000,
      });
      const band = assertBoundedBand(input, expectedTotals, referenceBand);
      if (referenceBand === undefined) {
        referenceBand = band;
      }
    });
  }

  await t.test("supplied totalContext does not displace freeContext", () => {
    for (const compressedCount of [0, 10, 20]) {
      for (const totalContext of [1, 200_000, 1_000_000]) {
        const input = summarizeResidents(tools, [], compressedCount, {
          freeContext: 26_000,
          totalContext,
        });
        assertBoundedBand(input, expectedTotals, referenceBand);
      }
    }
  });
});

test("compressing unchanged residents preserves the band with growing skill, retained text, and invisible definition", async (t) => {
  const unchangedResidents = [
    { kind: "tool", tokens: 300, loaded: true, resident: true },
    { kind: "skill", tokens: 450, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 750, loaded: true, resident: true },
  ];
  const explicitItems = [
    {
      kind: "skill",
      tokens: 900,
      loaded: true,
      resident: true,
      residentTokens: 500,
    },
    { kind: "tool", tokens: 400, loaded: false, inContext: true },
    { kind: "tool", tokens: 700, loaded: true, definitionInContext: false },
  ];
  const expectedTotals = {
    itemCount: 6,
    tokensUsed: 2_800,
    residentTokens: 2_000,
    contextCapacity: 28_000,
  };

  let referenceBand;
  for (const compressedCount of [0, 1, 2, 3, 4]) {
    await t.test(`${compressedCount} unchanged residents summarized`, () => {
      const input = summarizeResidents(
        unchangedResidents,
        explicitItems,
        compressedCount,
        { freeContext: 26_000 },
      );
      const band = assertBoundedBand(input, expectedTotals, referenceBand);
      if (referenceBand === undefined) {
        referenceBand = band;
      }
    });
  }

  await t.test("supplied totalContext does not displace freeContext", () => {
    for (const compressedCount of [0, 2, 4]) {
      const input = summarizeResidents(
        unchangedResidents,
        explicitItems,
        compressedCount,
        { freeContext: 26_000, totalContext: 500_000 },
      );
      assertBoundedBand(input, expectedTotals, referenceBand);
    }
  });
});

test("compressing unchanged residents with zero multiplier preserves an unbounded band", async (t) => {
  const unchangedResidents = [
    { kind: "tool", tokens: 300, loaded: true, resident: true },
    { kind: "skill", tokens: 450, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 750, loaded: true, resident: true },
  ];
  const explicitItems = [
    {
      kind: "skill",
      tokens: 900,
      loaded: true,
      resident: true,
      residentTokens: 500,
    },
    { kind: "tool", tokens: 400, loaded: false, inContext: true },
    { kind: "tool", tokens: 700, loaded: true, definitionInContext: false },
  ];

  let referenceBand;
  for (const compressedCount of [0, 2, 4]) {
    await t.test(`${compressedCount} unchanged residents summarized`, () => {
      const input = summarizeResidents(
        unchangedResidents,
        explicitItems,
        compressedCount,
        { freeContext: 26_000, totalContext: 500_000, multiplier: 0 },
      );
      const current = calculateLoadScore(input);
      assert.equal(current.itemCount, 6);
      assert.equal(current.tokensUsed, 2_800);
      assert.equal(current.contextCapacity, 28_000);
      assert.equal(current.display, "3");

      const band = calculateScoreDisplayCapacityBand(input);
      assert.deepEqual(band, {
        status: "unbounded",
        display: "3",
        lowerCapacity: 1,
        upperCapacity: null,
      });
      for (const freeContext of [1, 26_000, 1_000_000]) {
        const rescored = atFree(input, freeContext);
        assert.equal(rescored.display, "3");
        assert.equal(rescored.contextCapacity, freeContext + 2_000);
      }

      if (referenceBand === undefined) {
        referenceBand = band;
      } else {
        assert.deepEqual(band, referenceBand);
      }
    });
  }
});
