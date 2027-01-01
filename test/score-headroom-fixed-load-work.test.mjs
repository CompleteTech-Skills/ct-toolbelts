import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";

function withTokens(input, index, tokens) {
  return {
    ...input,
    items: input.items.map((item, itemIndex) =>
      itemIndex === index ? { ...item, tokens } : item,
    ),
  };
}

function assertFiniteEndpointsMatchScorer(input, index, expectedDisplay) {
  assert.equal(calculateLoadScore(input).display, expectedDisplay);
  const result = calculateScoreRoundingHeadroom(input, index);
  assert.equal(result.status, "finite");
  assert.equal(result.display, expectedDisplay);
  assert.ok(result.minimumTokens >= 0);
  assert.ok(result.minimumTokens <= result.maximumTokens);

  const selected = input.items[index];
  if (Number.isInteger(selected.tokens)) {
    assert.ok(result.minimumTokens <= selected.tokens);
    assert.ok(result.maximumTokens >= selected.tokens);
  }

  for (const tokens of [result.minimumTokens, result.maximumTokens]) {
    assert.equal(
      calculateLoadScore(withTokens(input, index, tokens)).display,
      expectedDisplay,
    );
  }
  if (result.minimumTokens > 0) {
    assert.notEqual(
      calculateLoadScore(withTokens(input, index, result.minimumTokens - 1))
        .display,
      expectedDisplay,
    );
  }
  assert.notEqual(
    calculateLoadScore(withTokens(input, index, result.maximumTokens + 1))
      .display,
    expectedDisplay,
  );
  return result;
}

test("matches calculateLoadScore endpoints and neighbors for all five docs/decisions.md examples", () => {
  const examples = [
    {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: 900,
        loaded: true,
      })),
      totalContext: 1_000_000,
      display: "14.5",
    },
    {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: 300,
        loaded: true,
      })),
      totalContext: 200_000,
      display: "17.5",
    },
    {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: 900,
        loaded: true,
      })),
      totalContext: 200_000,
      display: "32.5",
    },
    {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: 300,
        loaded: true,
      })),
      totalContext: 32_000,
      display: "56.9",
    },
    {
      items: Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: 900,
        loaded: true,
      })),
      freeContext: 60_000,
      display: "85",
    },
  ];

  for (const example of examples) {
    const { display, ...input } = example;
    assertFiniteEndpointsMatchScorer(input, 0, display);
  }
});

test("counts omitted residents once, freezes measured capacity, handles retained skill, unseen tool, and fractional free space", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 300,
      },
      { kind: "skill", tokens: 450, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 2_500,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "tool", tokens: 600, loaded: true },
    ],
    freeContext: 12_345.75,
    residentTokens: 1_200,
    residentCount: 3,
    multiplier: 5,
  };

  const baseline = calculateLoadScore(input);
  assert.equal(baseline.itemCount, 6);
  assert.equal(baseline.contextCapacity, 13_845.75);

  // Resident item grows without changing measured capacity.
  const residentResult = assertFiniteEndpointsMatchScorer(
    input,
    0,
    baseline.display,
  );
  assert.equal(
    calculateLoadScore(withTokens(input, 0, residentResult.maximumTokens))
      .contextCapacity,
    13_845.75,
  );

  // Retained skill participates in the score.
  assertFiniteEndpointsMatchScorer(input, 1, baseline.display);

  // Unseen tool definition does not affect the displayed score.
  assert.deepEqual(calculateScoreRoundingHeadroom(input, 2), {
    status: "constant",
    display: baseline.display,
  });

  // Varying a newly loaded tool leaves omitted residents counted once.
  const loadedResult = assertFiniteEndpointsMatchScorer(
    input,
    3,
    baseline.display,
  );
  assert.equal(
    calculateLoadScore(withTokens(input, 3, loadedResult.minimumTokens))
      .itemCount,
    6,
  );
});

test("preserves resident capacity fixed when residentTokens is omitted on a resident item", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 300, loaded: true, resident: true },
      { kind: "skill", tokens: 200, loaded: true },
    ],
    freeContext: 9_700,
    residentTokens: 1_000,
    residentCount: 2,
  };

  const baseline = calculateLoadScore(input);
  assert.equal(baseline.contextCapacity, 11_000);
  const result = calculateScoreRoundingHeadroom(input, 0);
  assert.equal(result.status, "finite");
  assert.equal(result.display, baseline.display);

  // Verify against a frozen residentTokens measurement matching the initial size.
  const frozenInput = {
    ...input,
    items: [{ ...input.items[0], residentTokens: 300 }, input.items[1]],
  };
  for (const tokens of [result.minimumTokens, result.maximumTokens]) {
    const score = calculateLoadScore(withTokens(frozenInput, 0, tokens));
    assert.equal(score.contextCapacity, 11_000);
    assert.equal(score.display, baseline.display);
  }
  if (result.minimumTokens > 0) {
    assert.notEqual(
      calculateLoadScore(withTokens(frozenInput, 0, result.minimumTokens - 1))
        .display,
      baseline.display,
    );
  }
  assert.notEqual(
    calculateLoadScore(withTokens(frozenInput, 0, result.maximumTokens + 1))
      .display,
    baseline.display,
  );
});

test("preserves zero multiplier constant, unknown capacity, and unrepresentable interval behavior", () => {
  const zeroMultiplier = {
    items: [{ kind: "skill", tokens: 120, loaded: true }],
    totalContext: 10_000,
    multiplier: 0,
  };
  assert.deepEqual(calculateScoreRoundingHeadroom(zeroMultiplier, 0), {
    status: "constant",
    display: "0.5",
  });

  const unknownCapacity = {
    items: [{ kind: "skill", tokens: 120, loaded: true }],
  };
  assert.deepEqual(calculateScoreRoundingHeadroom(unknownCapacity, 0), {
    status: "unknown",
  });

  assert.throws(
    () =>
      calculateScoreRoundingHeadroom(
        {
          items: [{ kind: "skill", tokens: 0.5, loaded: true }],
          totalContext: 1,
          multiplier: 100,
        },
        0,
      ),
    /no whole-token interval/,
  );

  assert.throws(
    () =>
      calculateScoreRoundingHeadroom(
        {
          items: [
            { kind: "skill", tokens: 8e15, loaded: true },
            { kind: "tool", tokens: 2e15, loaded: true },
          ],
          totalContext: 1e17,
          multiplier: 0.01,
        },
        1,
      ),
    /upper whole-token interval exceeds safe integers/,
  );
});

test("handles exact half-up ties that display 25, 50 and 75", () => {
  for (const warning of [25, 50, 75]) {
    const input = {
      items: [{ kind: "tool", tokens: 20 * warning - 11, loaded: true }],
      totalContext: 100,
      multiplier: 0.1,
    };
    const expected = String(warning);
    assertFiniteEndpointsMatchScorer(input, 0, expected);
  }
});

test("performs a single bounded pass over unchanged rows with deterministic read counts on a large load", () => {
  const totalItems = 4_000;
  const selectedIndex = 1_337;
  const rowReads = new Array(totalItems).fill(0);
  const items = Array.from({ length: totalItems }, (_, index) => {
    const raw = {
      kind: index % 2 === 0 ? "tool" : "skill",
      tokens: 100 + (index % 7) * 25,
      loaded: true,
      resident: index % 10 === 0,
      residentTokens: index % 10 === 0 ? 150 : undefined,
      definitionInContext: index % 13 === 0 ? false : undefined,
    };
    return new Proxy(raw, {
      get(target, property, receiver) {
        if (property === "tokens") rowReads[index] += 1;
        return Reflect.get(target, property, receiver);
      },
    });
  });

  const input = {
    items,
    freeContext: 250_000.5,
    residentTokens: 5_000,
    residentCount: 10,
    multiplier: 5,
  };

  const baseline = calculateLoadScore(input);
  rowReads.fill(0);

  const result = calculateScoreRoundingHeadroom(input, selectedIndex);
  assert.equal(result.status, "finite");
  assert.equal(result.display, baseline.display);

  // Every row's tokens property is read exactly once, regardless of search range width.
  let maxReads = 0;
  let totalReads = 0;
  for (const count of rowReads) {
    assert.equal(count, 1);
    totalReads += count;
    if (count > maxReads) maxReads = count;
  }
  assert.equal(totalReads, totalItems);
  assert.equal(maxReads, 1);

  assert.equal(
    calculateLoadScore(withTokens(input, selectedIndex, result.minimumTokens))
      .display,
    baseline.display,
  );
  assert.equal(
    calculateLoadScore(withTokens(input, selectedIndex, result.maximumTokens))
      .display,
    baseline.display,
  );
  assert.notEqual(
    calculateLoadScore(
      withTokens(input, selectedIndex, result.minimumTokens - 1),
    ).display,
    baseline.display,
  );
  assert.notEqual(
    calculateLoadScore(
      withTokens(input, selectedIndex, result.maximumTokens + 1),
    ).display,
    baseline.display,
  );
});
