import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function withTokens(input, index, tokens) {
  return {
    ...input,
    items: input.items.map((item, itemIndex) =>
      itemIndex === index ? { ...item, tokens } : item,
    ),
  };
}

const examples = [
  { items: tools(20, 900), totalContext: 1_000_000, display: "14.5" },
  { items: tools(20, 300), totalContext: 200_000, display: "17.5" },
  { items: tools(20, 900), totalContext: 200_000, display: "32.5" },
  { items: tools(20, 300), totalContext: 32_000, display: "56.9" },
  { items: tools(20, 900), freeContext: 60_000, display: "85" },
];

function assertHeadroomCounterfactuals(input, index = 0) {
  const baseline = calculateLoadScore(input);
  const headroom = calculateScoreRoundingHeadroom(input, index);
  assert.equal(headroom.status, "finite");
  assert.equal(headroom.display, baseline.display);
  assert.ok(headroom.minimumTokens <= input.items[index].tokens);
  assert.ok(headroom.maximumTokens >= input.items[index].tokens);

  for (const [tokens, shouldMatch] of [
    [headroom.minimumTokens - 1, false],
    [headroom.minimumTokens, true],
    [headroom.maximumTokens, true],
    [headroom.maximumTokens + 1, false],
  ]) {
    const counterfactual = withTokens(input, index, tokens);
    const score = calculateLoadScore(counterfactual);
    assert.equal(score.display === baseline.display, shouldMatch);
    const attribution = explainLoadScoreChange(input, counterfactual);
    assert.equal(attribution.before.display, baseline.display);
    assert.equal(attribution.after.display, score.display);
    assert.equal(attribution.components[1].name, "occupied-tokens");
    assert.equal(attribution.components[1].fromScore, baseline.rawScore);
    assert.ok(Number.isFinite(attribution.components[1].delta));
  }
  return headroom;
}

test("checks all five documented examples against real item text changes", async (t) => {
  for (const [index, input] of examples.entries()) {
    await t.test(`example ${index + 1}: ${input.display}`, () => {
      assert.equal(calculateLoadScore(input).display, input.display);
      const headroom = assertHeadroomCounterfactuals(input);
      assert.ok(headroom.minimumTokens < headroom.maximumTokens);
    });
  }
});

test("holds the measured resident size fixed while changing its current text size", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 90,
        loaded: false,
        resident: true,
        residentTokens: 400,
      },
      { kind: "skill", tokens: 120, loaded: true },
    ],
    freeContext: 600,
  };
  const measuredCapacity = calculateLoadScore(input).contextCapacity;
  assert.equal(measuredCapacity, 1_000);
  const headroom = assertHeadroomCounterfactuals(input);
  for (const tokens of [
    headroom.minimumTokens - 1,
    headroom.minimumTokens,
    headroom.maximumTokens,
    headroom.maximumTokens + 1,
  ]) {
    const changed = withTokens(input, 0, tokens);
    assert.equal(calculateLoadScore(changed).contextCapacity, measuredCapacity);
  }
});

test("a raw occupied-token contribution can change while the display stays put", () => {
  const input = {
    items: [{ kind: "skill", tokens: 100, loaded: true }],
    totalContext: 10_000,
  };
  const headroom = assertHeadroomCounterfactuals(input);
  const before = withTokens(input, 0, headroom.minimumTokens);
  const after = withTokens(input, 0, headroom.maximumTokens);
  const attribution = explainLoadScoreChange(before, after);
  assert.equal(attribution.before.display, attribution.after.display);
  assert.notEqual(attribution.before.rawScore, attribution.after.rawScore);
  assert.notEqual(attribution.components[1].delta, 0);
  assert.equal(
    explainLoadScore(before).contextContribution,
    explainLoadScore(after).contextContribution -
      attribution.components[1].delta,
  );
});

test("matches exact half-up ties at every warning boundary and their neighbors", () => {
  for (const boundary of [25, 50, 75]) {
    const input = {
      items: [{ kind: "tool", tokens: 0, loaded: true }],
      totalContext: 100,
      multiplier: 0.1,
    };
    const tieTokens = 20 * boundary - 11;
    const tie = withTokens(input, 0, tieTokens);
    assert.equal(calculateLoadScore(tie).display, String(boundary));
    const headroom = assertHeadroomCounterfactuals(tie);
    assert.equal(
      calculateLoadScore(withTokens(input, 0, headroom.minimumTokens - 1))
        .display,
      `${boundary - 0.1}`,
    );
    assert.equal(
      calculateLoadScore(withTokens(input, 0, headroom.maximumTokens + 1))
        .display,
      `${boundary + 0.1}`,
    );
  }
});

test("accounts for released resident text with a fixed measurement and ignores hidden definitions", () => {
  const released = {
    items: [
      {
        kind: "skill",
        tokens: 80,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 250,
      },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 100, loaded: true },
    ],
    freeContext: 750,
  };
  assert.equal(calculateLoadScore(released).itemCount, 2);
  const headroom = assertHeadroomCounterfactuals(released, 0);
  assert.ok(headroom.minimumTokens <= 80 && headroom.maximumTokens >= 80);
  assert.equal(calculateLoadScore(withTokens(released, 0, 800)).itemCount, 2);
  assert.equal(
    calculateLoadScore(withTokens(released, 0, 800)).contextCapacity,
    1_000,
  );

  const hiddenIndex = 1;
  assert.deepEqual(calculateScoreRoundingHeadroom(released, hiddenIndex), {
    status: "constant",
    display: calculateLoadScore(released).display,
  });
  const hiddenChange = explainLoadScoreChange(
    released,
    withTokens(released, hiddenIndex, 10_000),
  );
  assert.equal(hiddenChange.before.display, hiddenChange.after.display);
  assert.equal(hiddenChange.components[1].delta, 0);
});

test("handles zero multiplier and unknown capacity", () => {
  const zeroMultiplier = {
    items: [{ kind: "skill", tokens: 4, loaded: true }],
    totalContext: 100,
    multiplier: 0,
  };
  assert.deepEqual(calculateScoreRoundingHeadroom(zeroMultiplier, 0), {
    status: "constant",
    display: "0.5",
  });
  assert.equal(
    calculateLoadScore(withTokens(zeroMultiplier, 0, 20_000)).display,
    calculateLoadScore(zeroMultiplier).display,
  );

  const unknown = { items: [{ kind: "skill", tokens: 4, loaded: true }] };
  assert.deepEqual(calculateScoreRoundingHeadroom(unknown, 0), {
    status: "unknown",
  });
  const attribution = explainLoadScoreChange(
    unknown,
    withTokens(unknown, 0, 10),
  );
  assert.equal(attribution.before.display, "unknown");
  assert.equal(attribution.after.display, "unknown");
  assert.ok(
    attribution.components.every((component) => component.delta === null),
  );
});

test("matches a brute-force whole-token interval on small exhaustive cases", () => {
  for (const capacity of [7, 13, 29]) {
    for (const multiplier of [0.5, 2, 5]) {
      for (const otherTokens of [0, 2, 5]) {
        const input = {
          items: [
            { kind: "skill", tokens: 0, loaded: true },
            { kind: "tool", tokens: otherTokens, loaded: true },
          ],
          totalContext: capacity,
          multiplier,
        };
        for (let currentTokens = 0; currentTokens <= 12; currentTokens += 1) {
          const atCurrent = withTokens(input, 0, currentTokens);
          const expectedDisplay = calculateLoadScore(atCurrent).display;
          const matching = [];
          for (let candidate = 0; candidate <= 40; candidate += 1) {
            if (
              calculateLoadScore(withTokens(input, 0, candidate)).display ===
              expectedDisplay
            ) {
              matching.push(candidate);
            }
          }
          const headroom = calculateScoreRoundingHeadroom(atCurrent, 0);
          assert.equal(headroom.status, "finite");
          assert.equal(headroom.minimumTokens, matching[0]);
          assert.equal(headroom.maximumTokens, matching.at(-1));
          assert.equal(
            matching.length,
            headroom.maximumTokens - headroom.minimumTokens + 1,
          );
        }
      }
    }
  }
});
