import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const BASE_CAPACITY = 5_000;
const BASE_MULTIPLIER = 5;

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

/**
 * Independent BigInt integer oracle for:
 *   rawScore = (itemCount + multiplier * tokens / capacity * 100) / 2
 * rounded half up to one decimal place.
 */
function expectedFromIntegers({ itemCount, tokens, capacity, multiplier }) {
  const num =
    BigInt(itemCount) * BigInt(capacity) +
    100n * BigInt(multiplier) * BigInt(tokens);
  const den = 2n * BigInt(capacity);
  const tenths = (20n * num + den) / (2n * den);
  const fractional = tenths % 10n;
  const display = `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { num, den, tenths, display, level };
}

function assertCancellationHolds(base, doubled, expected) {
  assert.equal(base.itemCount, doubled.itemCount);
  assert.equal(base.tokensUsed, doubled.tokensUsed);
  assert.equal(doubled.contextCapacity, base.contextCapacity * 2);

  assert.equal(base.display, expected.display);
  assert.equal(base.level, expected.level);
  assert.equal(doubled.display, base.display);
  assert.equal(doubled.level, base.level);

  assert.notEqual(doubled.percentUsed, base.percentUsed);
  assert.ok(
    doubled.percentUsed < base.percentUsed,
    `expected doubled capacity to lower percentUsed (${doubled.percentUsed} < ${base.percentUsed})`,
  );
  assert.ok(
    Math.abs(doubled.percentUsed * 2 - base.percentUsed) <= 1e-12,
    `expected percentUsed to halve (${doubled.percentUsed} * 2 vs ${base.percentUsed})`,
  );
}

const BOUNDARY_FIXTURES = [
  {
    threshold: 25,
    cases: [
      {
        label: "one token below 24.95",
        tokens: 488,
        display: "24.9",
        level: "good",
      },
      {
        label: "exact half-up tie 24.95",
        tokens: 489,
        display: "25",
        level: "warning",
      },
      {
        label: "one token above 24.95",
        tokens: 490,
        display: "25",
        level: "warning",
      },
    ],
  },
  {
    threshold: 50,
    cases: [
      {
        label: "one token below 49.95",
        tokens: 988,
        display: "49.9",
        level: "warning",
      },
      {
        label: "exact half-up tie 49.95",
        tokens: 989,
        display: "50",
        level: "slow-down",
      },
      {
        label: "one token above 49.95",
        tokens: 990,
        display: "50",
        level: "slow-down",
      },
    ],
  },
  {
    threshold: 75,
    cases: [
      {
        label: "one token below 74.95",
        tokens: 1_488,
        display: "74.9",
        level: "slow-down",
      },
      {
        label: "exact half-up tie 74.95",
        tokens: 1_489,
        display: "75",
        level: "strong-warning",
      },
      {
        label: "one token above 74.95",
        tokens: 1_490,
        display: "75",
        level: "strong-warning",
      },
    ],
  },
];

test("doubling total capacity and multiplier cancels exactly at 25, 50 and 75 half-up boundaries", async (t) => {
  for (const group of BOUNDARY_FIXTURES) {
    await t.test(`boundary below ${group.threshold}`, () => {
      for (const fixture of group.cases) {
        const expectedBase = expectedFromIntegers({
          itemCount: 1,
          tokens: fixture.tokens,
          capacity: BASE_CAPACITY,
          multiplier: BASE_MULTIPLIER,
        });
        const expectedDoubled = expectedFromIntegers({
          itemCount: 1,
          tokens: fixture.tokens,
          capacity: BASE_CAPACITY * 2,
          multiplier: BASE_MULTIPLIER * 2,
        });

        assert.equal(expectedBase.display, fixture.display, fixture.label);
        assert.equal(expectedBase.level, fixture.level, fixture.label);
        assert.equal(
          expectedDoubled.tenths,
          expectedBase.tenths,
          fixture.label,
        );
        assert.equal(
          expectedDoubled.display,
          expectedBase.display,
          fixture.label,
        );
        assert.equal(expectedDoubled.level, expectedBase.level, fixture.label);

        const base = calculateLoadScore({
          items: loadedTools(1, fixture.tokens),
          totalContext: BASE_CAPACITY,
          multiplier: BASE_MULTIPLIER,
        });
        const doubled = calculateLoadScore({
          items: loadedTools(1, fixture.tokens),
          totalContext: BASE_CAPACITY * 2,
          multiplier: BASE_MULTIPLIER * 2,
        });

        assertCancellationHolds(base, doubled, expectedBase);
      }
    });
  }
});

test("doubling capacity via free space plus measured residents cancels the doubled multiplier", async (t) => {
  for (const group of BOUNDARY_FIXTURES) {
    await t.test(
      `freeContext + resident at boundary below ${group.threshold}`,
      () => {
        for (const fixture of group.cases) {
          const expected = expectedFromIntegers({
            itemCount: 1,
            tokens: fixture.tokens,
            capacity: BASE_CAPACITY,
            multiplier: BASE_MULTIPLIER,
          });

          const base = calculateLoadScore({
            items: loadedTools(1, fixture.tokens),
            totalContext: BASE_CAPACITY,
            multiplier: BASE_MULTIPLIER,
          });

          const largerCapacity = BASE_CAPACITY * 2;
          const withResidentItem = calculateLoadScore({
            items: [
              {
                kind: "tool",
                tokens: fixture.tokens,
                loaded: false,
                resident: true,
              },
            ],
            freeContext: largerCapacity - fixture.tokens,
            multiplier: BASE_MULTIPLIER * 2,
          });
          assertCancellationHolds(base, withResidentItem, expected);

          const measuredResidentTokens = 200;
          const withSnapshotResident = calculateLoadScore({
            items: [
              {
                kind: "tool",
                tokens: fixture.tokens,
                loaded: true,
                resident: true,
                residentTokens: measuredResidentTokens,
              },
            ],
            freeContext: largerCapacity - measuredResidentTokens,
            multiplier: BASE_MULTIPLIER * 2,
          });
          assertCancellationHolds(base, withSnapshotResident, expected);
        }
      },
    );
  }
});

test("five decisions.md examples act as controls with default settings and under doubled capacity and multiplier", async (t) => {
  const examples = [
    {
      name: "20 tools of 900 tokens in 1M window",
      items: loadedTools(20, 900),
      capacityKey: "totalContext",
      capacity: 1_000_000,
      tokens: 18_000,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools of 300 tokens in 200K window",
      items: loadedTools(20, 300),
      capacityKey: "totalContext",
      capacity: 200_000,
      tokens: 6_000,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools of 900 tokens in 200K window",
      items: loadedTools(20, 900),
      capacityKey: "totalContext",
      capacity: 200_000,
      tokens: 18_000,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools of 300 tokens with 32K free later",
      items: loadedTools(20, 300),
      capacityKey: "freeContext",
      capacity: 32_000,
      tokens: 6_000,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools of 900 tokens with 60K free later",
      items: loadedTools(20, 900),
      capacityKey: "freeContext",
      capacity: 60_000,
      tokens: 18_000,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    await t.test(example.name, () => {
      const expected = expectedFromIntegers({
        itemCount: 20,
        tokens: example.tokens,
        capacity: example.capacity,
        multiplier: BASE_MULTIPLIER,
      });
      assert.equal(expected.display, example.display);
      assert.equal(expected.level, example.level);

      const base = calculateLoadScore({
        items: example.items,
        [example.capacityKey]: example.capacity,
      });
      assert.equal(base.rawScore, example.rawScore);
      assert.equal(base.display, example.display);
      assert.equal(base.level, example.level);

      const doubled = calculateLoadScore({
        items: example.items,
        [example.capacityKey]: example.capacity * 2,
        multiplier: BASE_MULTIPLIER * 2,
      });
      assertCancellationHolds(base, doubled, expected);
    });
  }
});
