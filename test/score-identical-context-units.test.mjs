import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function loadedTools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));
}

function assertExactScore(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
}

const DOCUMENTED_EXAMPLES = [
  {
    name: "20 tools of 900 tokens in a 1M window",
    items: loadedTools(20, 900),
    totalCapacity: 1_000_000,
    context: { totalContext: 1_000_000 },
    itemCount: 20,
    tokensUsed: 18_000,
    percentUsed: 1.8,
    rawScore: 14.5,
    display: "14.5",
    level: "good",
    listedResidentCount: 6,
    unlistedResidentCount: 4,
    partialResidentTokens: 500,
  },
  {
    name: "20 tools of 300 tokens in a 200K window",
    items: loadedTools(20, 300),
    totalCapacity: 200_000,
    context: { totalContext: 200_000 },
    itemCount: 20,
    tokensUsed: 6_000,
    percentUsed: 3,
    rawScore: 17.5,
    display: "17.5",
    level: "good",
    listedResidentCount: 5,
    unlistedResidentCount: 3,
    partialResidentTokens: 120,
  },
  {
    name: "20 tools of 900 tokens in a 200K window",
    items: loadedTools(20, 900),
    totalCapacity: 200_000,
    context: { totalContext: 200_000 },
    itemCount: 20,
    tokensUsed: 18_000,
    percentUsed: 9,
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
    listedResidentCount: 8,
    unlistedResidentCount: 5,
    partialResidentTokens: 350,
  },
  {
    name: "20 tools of 300 tokens with 32K free later",
    items: loadedTools(20, 300),
    totalCapacity: 32_000,
    context: { freeContext: 32_000 },
    itemCount: 20,
    tokensUsed: 6_000,
    percentUsed: 18.75,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
    listedResidentCount: 7,
    unlistedResidentCount: 4,
    partialResidentTokens: 150,
  },
  {
    name: "20 tools of 900 tokens with 60K free later",
    items: loadedTools(20, 900),
    totalCapacity: 60_000,
    context: { freeContext: 60_000 },
    itemCount: 20,
    tokensUsed: 18_000,
    percentUsed: 30,
    rawScore: 85,
    display: "85",
    level: "strong-warning",
    listedResidentCount: 10,
    unlistedResidentCount: 6,
    partialResidentTokens: 400,
  },
];

test("all five documented examples match exact values across reporting modes", async (t) => {
  for (const example of DOCUMENTED_EXAMPLES) {
    await t.test(example.name, () => {
      const expectedPercentUsed =
        (example.tokensUsed / example.totalCapacity) * 100;
      const expected = {
        itemCount: example.itemCount,
        tokensUsed: example.tokensUsed,
        contextCapacity: example.totalCapacity,
        percentUsed: expectedPercentUsed,
        rawScore: example.rawScore,
        display: example.display,
        level: example.level,
      };

      const totalBaseline = calculateLoadScore({
        items: example.items,
        totalContext: example.totalCapacity,
      });
      assertExactScore(totalBaseline, expected, "totalContext baseline");

      const documented = calculateLoadScore({
        items: example.items,
        ...example.context,
      });
      assertExactScore(documented, expected, "documented context");

      // Move a measured portion of items into listed preexisting context
      // (one item partially measured, the rest measured at full size).
      let listedMeasured = 0;
      const withListedResidents = example.items.map((item, index) => {
        if (index === 0) {
          listedMeasured += example.partialResidentTokens;
          return {
            ...item,
            resident: true,
            residentTokens: example.partialResidentTokens,
          };
        }
        if (index < example.listedResidentCount) {
          listedMeasured += item.tokens;
          return { ...item, resident: true };
        }
        return item;
      });
      const listedResult = calculateLoadScore({
        items: withListedResidents,
        totalContext: example.totalCapacity * 2,
        freeContext: example.totalCapacity - listedMeasured,
      });
      assertExactScore(listedResult, totalBaseline, "listed resident shift");

      // Move a portion into unlisted preexisting context while keeping
      // remaining items unchanged and reducing free space accordingly.
      const unlistedSlice = example.items.slice(
        0,
        example.unlistedResidentCount,
      );
      const remainingSlice = example.items.slice(example.unlistedResidentCount);
      const unlistedMeasured = unlistedSlice.reduce(
        (sum, item) => sum + item.tokens,
        0,
      );
      const unlistedResult = calculateLoadScore({
        items: remainingSlice,
        totalContext: example.totalCapacity * 3,
        freeContext: example.totalCapacity - unlistedMeasured,
        residentCount: unlistedSlice.length,
        residentTokens: unlistedMeasured,
      });
      assertExactScore(
        unlistedResult,
        totalBaseline,
        "unlisted resident shift",
      );

      // Combine listed and unlisted residents so every selected item is
      // accounted for once across the two reporting forms.
      const splitSlice = example.items.slice(0, example.listedResidentCount);
      const splitUnlisted = splitSlice.slice(0, example.unlistedResidentCount);
      const splitListed = example.items
        .slice(example.unlistedResidentCount)
        .map((item, idx) =>
          idx < example.listedResidentCount - example.unlistedResidentCount
            ? { ...item, resident: true, residentTokens: item.tokens }
            : item,
        );
      const splitMeasured = splitSlice.reduce(
        (sum, item) => sum + item.tokens,
        0,
      );
      const combinedResult = calculateLoadScore({
        items: splitListed,
        freeContext: example.totalCapacity - splitMeasured,
        residentCount: splitUnlisted.length,
        residentTokens: splitUnlisted.reduce(
          (sum, item) => sum + item.tokens,
          0,
        ),
      });
      assertExactScore(
        combinedResult,
        totalBaseline,
        "combined listed and unlisted resident shift",
      );
    });
  }
});

test("mixed load with partially expanded skills, retained unloaded text, and invisible tool definitions stays equivalent", () => {
  const totalCapacity = 10_000;

  // Baseline using totalContext: only the 3 visible items count.
  // 600 (expanded skill) + 450 (retained unloaded skill) + 750 (loaded tool) = 1800
  const baseline = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 600, loaded: true },
      { kind: "skill", tokens: 450, loaded: false, inContext: true },
      { kind: "tool", tokens: 750, loaded: true },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        inContext: true,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 300, loaded: false, inContext: false },
    ],
    totalContext: totalCapacity,
  });

  assert.equal(baseline.itemCount, 3);
  assert.equal(baseline.tokensUsed, 1_800);
  assert.equal(baseline.contextCapacity, totalCapacity);
  assert.equal(baseline.percentUsed, 18);
  assert.equal(baseline.rawScore, 46.5);
  assert.equal(baseline.display, "46.5");
  assert.equal(baseline.level, "warning");

  // Same occupied context reported as freeContext + measured resident portions:
  // - skill measured at 150 before expanding to 600
  // - retained unloaded skill measured at 450
  // - loaded tool measured at 500 before growing to 750
  // - unloaded removed skill measured at 200 before leaving context
  // - hidden code-mode tool measured at 0 (definition absent)
  const measuredResidents = 150 + 450 + 500 + 200 + 0;
  const listedShifted = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 150,
      },
      {
        kind: "skill",
        tokens: 450,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 450,
      },
      {
        kind: "tool",
        tokens: 750,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        inContext: true,
        definitionInContext: false,
        resident: true,
      },
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 200,
      },
    ],
    freeContext: totalCapacity - measuredResidents,
  });
  assertExactScore(
    listedShifted,
    baseline,
    "listed shifted mixed load matches totalContext baseline",
  );

  // Move the retained unloaded skill (450) into unlisted residents while
  // keeping the partially expanded skill and invisible tools listed.
  const mixedListedUnlisted = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 150,
      },
      { kind: "tool", tokens: 750, loaded: true },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        inContext: true,
        definitionInContext: false,
      },
    ],
    freeContext: totalCapacity - (150 + 450),
    residentCount: 1,
    residentTokens: 450,
  });
  assertExactScore(
    mixedListedUnlisted,
    baseline,
    "mixed listed/unlisted shift matches totalContext baseline",
  );
});

test("half-up ties, unrounded percentages, and levels match with a fractional multiplier", async (t) => {
  const multiplier = 2.5;
  const totalCapacity = 10_000;

  // score = (2 + 2.5 * percentUsed) / 2
  const cases = [
    {
      name: "strictly below warning tie at 24.85 rounds half-up to 24.9 (good)",
      firstTokens: 1_000,
      secondTokens: 908,
      percentUsed: 19.08,
      rawScore: 24.85,
      display: "24.9",
      level: "good",
    },
    {
      name: "warning tie at 24.95 rounds half-up to 25 (warning)",
      firstTokens: 1_000,
      secondTokens: 916,
      percentUsed: 19.16,
      rawScore: 24.95,
      display: "25",
      level: "warning",
    },
    {
      name: "slow-down tie at 49.95 rounds half-up to 50 (slow-down)",
      firstTokens: 2_000,
      secondTokens: 1_916,
      percentUsed: 39.16,
      rawScore: 49.95,
      display: "50",
      level: "slow-down",
    },
    {
      name: "strong-warning tie at 74.95 rounds half-up to 75 (strong-warning)",
      firstTokens: 3_000,
      secondTokens: 2_916,
      percentUsed: 59.16,
      rawScore: 74.95,
      display: "75",
      level: "strong-warning",
    },
  ];

  for (const c of cases) {
    await t.test(c.name, () => {
      const totalBaseline = calculateLoadScore({
        items: [
          { kind: "skill", tokens: c.firstTokens, loaded: true },
          {
            kind: "skill",
            tokens: c.secondTokens,
            loaded: false,
            inContext: true,
          },
          {
            kind: "tool",
            tokens: 500,
            loaded: true,
            definitionInContext: false,
          },
        ],
        totalContext: totalCapacity,
        multiplier,
      });

      const tokensUsed = c.firstTokens + c.secondTokens;
      const expectedPercentUsed = (tokensUsed / totalCapacity) * 100;
      const expectedRawScore = (2 + multiplier * expectedPercentUsed) / 2;

      assert.equal(totalBaseline.itemCount, 2);
      assert.equal(totalBaseline.tokensUsed, tokensUsed);
      assert.equal(totalBaseline.contextCapacity, totalCapacity);
      assert.equal(totalBaseline.percentUsed, expectedPercentUsed);
      assert.equal(totalBaseline.rawScore, expectedRawScore);
      assert.ok(Math.abs(totalBaseline.percentUsed - c.percentUsed) < 1e-12);
      assert.ok(Math.abs(totalBaseline.rawScore - c.rawScore) < 1e-12);
      assert.equal(totalBaseline.display, c.display);
      assert.equal(totalBaseline.level, c.level);

      // Listed shift with partial measurement on the first skill.
      const partial = c.firstTokens / 2;
      const listed = calculateLoadScore({
        items: [
          {
            kind: "skill",
            tokens: c.firstTokens,
            loaded: true,
            resident: true,
            residentTokens: partial,
          },
          {
            kind: "skill",
            tokens: c.secondTokens,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: c.secondTokens,
          },
          {
            kind: "tool",
            tokens: 500,
            loaded: true,
            definitionInContext: false,
            resident: true,
            residentTokens: 0,
          },
        ],
        freeContext: totalCapacity - (partial + c.secondTokens),
        multiplier,
      });
      assertExactScore(listed, totalBaseline, "listed resident tie");

      // Unlisted shift for the retained unloaded skill.
      const unlisted = calculateLoadScore({
        items: [
          { kind: "skill", tokens: c.firstTokens, loaded: true },
          {
            kind: "tool",
            tokens: 500,
            loaded: true,
            definitionInContext: false,
          },
        ],
        freeContext: totalCapacity - c.secondTokens,
        residentCount: 1,
        residentTokens: c.secondTokens,
        multiplier,
      });
      assertExactScore(unlisted, totalBaseline, "unlisted resident tie");
    });
  }
});

test("distinguishes genuinely unknown window from zero free space with measured residents", () => {
  // 1. Genuinely unknown window (no totalContext, no freeContext) stays null
  //    even when measured resident items are provided.
  const unknownListed = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 200,
      },
      { kind: "tool", tokens: 300, loaded: false, inContext: true },
    ],
  });
  assertExactScore(
    unknownListed,
    {
      itemCount: 2,
      tokensUsed: 900,
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
    "unknown window with listed residents",
  );

  const unknownUnlisted = calculateLoadScore({
    items: [{ kind: "skill", tokens: 600, loaded: true }],
    residentCount: 1,
    residentTokens: 300,
  });
  assertExactScore(
    unknownUnlisted,
    unknownListed,
    "unknown window with unlisted residents",
  );

  // 2. Zero free space with no measured residents reports capacity 0 (not null)
  //    and remains unscored.
  const zeroNoResidents = calculateLoadScore({
    items: [
      { kind: "tool", tokens: 500, loaded: true },
      { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
    ],
    freeContext: 0,
  });
  assertExactScore(
    zeroNoResidents,
    {
      itemCount: 1,
      tokensUsed: 500,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
    "zero freeContext with no residents",
  );
  assert.notEqual(
    zeroNoResidents.contextCapacity,
    unknownListed.contextCapacity,
  );

  // 3. Zero free space with measured residents yields positive capacity equal
  //    to the measured residents and scores identically to totalContext.
  const measuredCapacity = 1_000;
  const zeroFreeListed = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 600,
      },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 400,
      },
    ],
    freeContext: 0,
  });
  const totalEquivalent = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 600, loaded: true },
      { kind: "tool", tokens: 400, loaded: false, inContext: true },
    ],
    totalContext: measuredCapacity,
  });
  assertExactScore(
    zeroFreeListed,
    totalEquivalent,
    "zero freeContext with listed residents",
  );
  assert.equal(zeroFreeListed.contextCapacity, measuredCapacity);
  assert.equal(zeroFreeListed.percentUsed, 100);
  assert.equal(zeroFreeListed.rawScore, 251);
  assert.equal(zeroFreeListed.display, "251");
  assert.equal(zeroFreeListed.level, "strong-warning");

  const zeroFreeUnlisted = calculateLoadScore({
    items: [{ kind: "skill", tokens: 600, loaded: true }],
    freeContext: 0,
    residentCount: 1,
    residentTokens: 400,
  });
  assert.equal(zeroFreeUnlisted.contextCapacity, 400);
  assert.equal(zeroFreeUnlisted.tokensUsed, 1_000);
  assert.equal(zeroFreeUnlisted.percentUsed, 250);
  assert.equal(zeroFreeUnlisted.rawScore, 626);
  assert.equal(zeroFreeUnlisted.display, "626");
  assert.equal(zeroFreeUnlisted.level, "strong-warning");
});
