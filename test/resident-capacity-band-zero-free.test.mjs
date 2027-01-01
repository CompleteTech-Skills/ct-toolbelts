import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";

function atFree(input, freeContext) {
  return calculateLoadScore({ ...input, freeContext });
}

function makeRepresentations(unchangedResidents, extraItems, options = {}) {
  const split = 2;
  const kept = unchangedResidents.slice(0, split);
  const summarized = unchangedResidents.slice(split);
  const sumTokens = (list) => list.reduce((sum, item) => sum + item.tokens, 0);

  return [
    {
      name: "explicit residents",
      input: {
        items: [...unchangedResidents, ...extraItems],
        freeContext: 0,
        ...options,
      },
    },
    {
      name: "partially summarized residents",
      input: {
        items: [...kept, ...extraItems],
        residentCount: summarized.length,
        residentTokens: sumTokens(summarized),
        freeContext: 0,
        ...options,
      },
    },
    {
      name: "equivalent count and token totals",
      input: {
        items: [...extraItems],
        residentCount: unchangedResidents.length,
        residentTokens: sumTokens(unchangedResidents),
        freeContext: 0,
        ...options,
      },
    },
  ];
}

function assertUsageAndDenominator(input, expected) {
  const current = calculateLoadScore(input);
  assert.equal(current.itemCount, expected.itemCount);
  assert.equal(current.tokensUsed, expected.tokensUsed);
  assert.equal(current.contextCapacity, expected.contextCapacity);
  return current;
}

test("compressing unchanged residents preserves a bounded band at zero free space", async (t) => {
  const unchangedResidents = [
    { kind: "tool", tokens: 6_000, loaded: true, resident: true },
    { kind: "skill", tokens: 4_500, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 7_500, loaded: true, resident: true },
  ];
  const extraItems = [
    {
      kind: "skill",
      tokens: 4_000,
      loaded: true,
      resident: true,
      residentTokens: 2_000,
    },
    { kind: "tool", tokens: 3_000, loaded: false, inContext: true },
  ];
  const expectedTotals = {
    itemCount: 6,
    tokensUsed: 25_000,
    contextCapacity: 20_000,
  };

  let referenceBand;
  for (const { name, input } of makeRepresentations(
    unchangedResidents,
    extraItems,
  )) {
    await t.test(name, () => {
      const current = assertUsageAndDenominator(input, expectedTotals);
      const band = calculateScoreDisplayCapacityBand(input);
      assert.equal(band.status, "bounded");
      assert.equal(band.display, current.display);
      assert.equal(band.lowerCapacity, 1);
      assert.ok(band.upperCapacity >= band.lowerCapacity);

      assert.equal(atFree(input, band.lowerCapacity).display, band.display);
      assert.equal(atFree(input, band.upperCapacity).display, band.display);
      assert.notEqual(
        atFree(input, band.upperCapacity + 1).display,
        band.display,
      );

      if (referenceBand === undefined) {
        referenceBand = band;
      } else {
        assert.deepEqual(band, referenceBand);
      }
    });
  }
});

test("compressing unchanged residents preserves no-whole-capacity at zero free space", async (t) => {
  const unchangedResidents = [
    { kind: "tool", tokens: 600, loaded: true, resident: true },
    { kind: "skill", tokens: 450, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 750, loaded: true, resident: true },
  ];
  const extraItems = [
    {
      kind: "skill",
      tokens: 400,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    { kind: "tool", tokens: 300, loaded: false, inContext: true },
  ];
  const expectedTotals = {
    itemCount: 6,
    tokensUsed: 2_500,
    contextCapacity: 2_000,
  };

  let referenceBand;
  for (const { name, input } of makeRepresentations(
    unchangedResidents,
    extraItems,
  )) {
    await t.test(name, () => {
      const current = assertUsageAndDenominator(input, expectedTotals);
      const band = calculateScoreDisplayCapacityBand(input);
      assert.deepEqual(band, {
        status: "no-whole-capacity",
        display: current.display,
        lowerCapacity: null,
        upperCapacity: null,
      });
      assert.notEqual(atFree(input, 1).display, band.display);

      if (referenceBand === undefined) {
        referenceBand = band;
      } else {
        assert.deepEqual(band, referenceBand);
      }
    });
  }
});

test("compressing unchanged residents preserves a flat count-only unbounded band at zero free space", async (t) => {
  const unchangedResidents = [
    { kind: "tool", tokens: 600, loaded: true, resident: true },
    { kind: "skill", tokens: 450, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 750, loaded: true, resident: true },
  ];
  const extraItems = [
    {
      kind: "skill",
      tokens: 400,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    { kind: "tool", tokens: 300, loaded: false, inContext: true },
  ];
  const expectedTotals = {
    itemCount: 6,
    tokensUsed: 2_500,
    contextCapacity: 2_000,
  };

  let referenceBand;
  for (const { name, input } of makeRepresentations(
    unchangedResidents,
    extraItems,
    { multiplier: 0 },
  )) {
    await t.test(name, () => {
      const current = assertUsageAndDenominator(input, expectedTotals);
      const band = calculateScoreDisplayCapacityBand(input);
      assert.deepEqual(band, {
        status: "unbounded",
        display: current.display,
        lowerCapacity: 1,
        upperCapacity: null,
      });
      for (const freeContext of [1, 100, 1_000_000]) {
        assert.equal(atFree(input, freeContext).display, band.display);
      }

      if (referenceBand === undefined) {
        referenceBand = band;
      } else {
        assert.deepEqual(band, referenceBand);
      }
    });
  }
});
