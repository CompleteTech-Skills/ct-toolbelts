import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstWarningCapacities } from "../packages/core/src/score-first-warning-capacity.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

const thresholds = [25, 50, 75];
const tool = (tokens, options = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...options,
});
const tools = (count, tokens) =>
  Array.from({ length: count }, () => tool(tokens));

// Independent integer-tenths calculation for integer inputs. Rounding is half-up.
function tenths({ count, tokens, capacity, multiplier = 5 }) {
  if (capacity === 0) return null;
  const denominator = BigInt(capacity);
  const numerator =
    5n * BigInt(count) * denominator +
    500n * BigInt(multiplier) * BigInt(tokens);
  return Number((numerator * 2n + denominator) / (2n * denominator));
}

function isBelow(model, threshold) {
  const shownTenths = tenths(model);
  return shownTenths !== null && shownTenths < threshold * 10;
}

function append(input, count, tokensEach) {
  return { ...input, items: [...input.items, ...tools(count, tokensEach)] };
}

function capacityInput(input, capacity) {
  return {
    ...input,
    totalContext: input.freeContext === undefined ? capacity : undefined,
    freeContext: input.freeContext === undefined ? undefined : capacity,
  };
}

test("five documented loads retain half-up displays and levels", () => {
  const examples = [
    [{ items: tools(20, 900), totalContext: 1_000_000 }, 14.5, "good"],
    [{ items: tools(20, 300), totalContext: 200_000 }, 17.5, "good"],
    [{ items: tools(20, 900), totalContext: 200_000 }, 32.5, "warning"],
    [{ items: tools(20, 300), freeContext: 32_000 }, 56.9, "slow-down"],
    [{ items: tools(20, 900), freeContext: 60_000 }, 85, "strong-warning"],
  ];
  for (const [input, display, level] of examples) {
    const score = calculateLoadScore(input);
    assert.equal(score.display, String(display));
    assert.equal(score.level, level);
  }
});

test("maximum repeated tools and inverse capacity agree at every threshold", () => {
  const examples = [
    {
      input: { items: tools(20, 900), totalContext: 1_000_000 },
      model: { count: 20, tokens: 18_000, capacity: 1_000_000 },
    },
    {
      input: { items: tools(20, 300), totalContext: 200_000 },
      model: { count: 20, tokens: 6_000, capacity: 200_000 },
    },
    {
      input: { items: tools(20, 900), totalContext: 200_000 },
      model: { count: 20, tokens: 18_000, capacity: 200_000 },
    },
    {
      input: { items: tools(20, 300), freeContext: 32_000 },
      model: { count: 20, tokens: 6_000, capacity: 32_000 },
    },
    {
      input: { items: tools(20, 900), freeContext: 60_000 },
      model: { count: 20, tokens: 18_000, capacity: 60_000 },
    },
  ];

  for (const { input, model } of examples) {
    const repeated = calculateRepeatedItemCapacities(input, 300);
    assert.deepEqual(
      repeated.map((result) => result.threshold),
      thresholds,
    );
    for (const result of repeated) {
      if (result.status === "impossible") {
        assert.equal(result.additionalItems, null);
        assert.ok(!isBelow(model, result.threshold));
        continue;
      }
      assert.equal(result.status, "possible");
      const n = result.additionalItems;
      assert.ok(
        isBelow(
          { ...model, count: model.count + n, tokens: model.tokens + 300 * n },
          result.threshold,
        ),
      );
      assert.ok(
        !isBelow(
          {
            ...model,
            count: model.count + n + 1,
            tokens: model.tokens + 300 * (n + 1),
          },
          result.threshold,
        ),
      );

      const atN = calculateFirstWarningCapacities(append(input, n, 300)).find(
        (row) => row.threshold === result.threshold,
      );
      const atNext = calculateFirstWarningCapacities(
        append(input, n + 1, 300),
      ).find((row) => row.threshold === result.threshold);
      assert.equal(atN.status, "possible");
      assert.equal(atNext.status, "possible");
      assert.ok(
        isBelow(
          {
            ...model,
            count: model.count + n,
            tokens: model.tokens + 300 * n,
            capacity: atN.availableContext,
          },
          result.threshold,
        ),
      );
      assert.ok(
        !isBelow(
          {
            ...model,
            count: model.count + n,
            tokens: model.tokens + 300 * n,
            capacity: atN.availableContext - 1,
          },
          result.threshold,
        ),
      );
      assert.ok(atN.availableContext <= model.capacity);
      assert.ok(atNext.availableContext > model.capacity);
      assert.ok(
        isBelow(
          {
            ...model,
            count: model.count + n + 1,
            tokens: model.tokens + 300 * (n + 1),
            capacity: atNext.availableContext,
          },
          result.threshold,
        ),
      );
      assert.ok(
        !isBelow(
          {
            ...model,
            count: model.count + n + 1,
            tokens: model.tokens + 300 * (n + 1),
            capacity: atNext.availableContext - 1,
          },
          result.threshold,
        ),
      );
    }
  }
});

test("retained and omitted residents keep the inverse window consistent", () => {
  const input = {
    items: [
      tool(80, { loaded: false, resident: true, residentTokens: 240 }),
      tool(500, { tokens: 500, inContext: true }),
      tool(200, { tokens: 200, definitionInContext: false }),
    ],
    freeContext: 900,
    residentTokens: 300,
    residentCount: 2,
    multiplier: 2,
  };
  // Count 4, occupied 880, and 1,440 total capacity are independently specified.
  const model = { count: 4, tokens: 880, capacity: 1_440, multiplier: 2 };
  assert.equal(calculateLoadScore(input).display, `${tenths(model) / 10}`);
  for (const result of calculateRepeatedItemCapacities(input, 125)) {
    if (result.status !== "possible") continue;
    const n = result.additionalItems;
    const withN = {
      ...model,
      count: model.count + n,
      tokens: model.tokens + 125 * n,
    };
    const withNext = {
      ...model,
      count: model.count + n + 1,
      tokens: model.tokens + 125 * (n + 1),
    };
    assert.ok(
      isBelow({ ...withN, capacity: model.capacity }, result.threshold),
    );
    assert.ok(
      !isBelow({ ...withNext, capacity: model.capacity }, result.threshold),
    );
    const inverse = calculateFirstWarningCapacities(append(input, n, 125)).find(
      (row) => row.threshold === result.threshold,
    );
    assert.ok(
      isBelow(
        { ...withN, capacity: inverse.availableContext + 540 },
        result.threshold,
      ),
    );
    assert.ok(
      !isBelow(
        { ...withN, capacity: inverse.availableContext - 1 + 540 },
        result.threshold,
      ),
    );
  }
});

test("zero multiplier, count-only limits, unknown and impossible stay distinct", () => {
  const zeroMultiplier = {
    items: tools(2, 100),
    totalContext: 10_000,
    multiplier: 0,
  };
  const repeated = calculateRepeatedItemCapacities(zeroMultiplier, 0);
  assert.deepEqual(
    repeated.map(({ additionalItems }) => additionalItems),
    [47, 97, 147],
  );
  for (const result of repeated) {
    const model = {
      count: 2 + result.additionalItems,
      tokens: 200,
      capacity: 10_000,
      multiplier: 0,
    };
    assert.ok(isBelow(model, result.threshold));
    assert.ok(!isBelow({ ...model, count: model.count + 1 }, result.threshold));
    const inverse = calculateFirstWarningCapacities(
      append(zeroMultiplier, result.additionalItems, 0),
    ).find((row) => row.threshold === result.threshold);
    assert.equal(inverse.availableContext, 1);
    const count = 2 + result.additionalItems;
    assert.ok(
      isBelow(
        { count, tokens: 200, capacity: 1, multiplier: 0 },
        result.threshold,
      ),
    );
    assert.equal(
      tenths({ count, tokens: 200, capacity: 0, multiplier: 0 }),
      null,
    );
  }

  const unknown = calculateRepeatedItemCapacities({ items: tools(2, 0) }, 0);
  assert.ok(
    unknown.every(
      ({ status, additionalItems }) =>
        status === "unknown" && additionalItems === null,
    ),
  );
  const countReached = calculateRepeatedItemCapacities(
    { items: tools(150, 0) },
    0,
  );
  assert.deepEqual(
    countReached.map(({ status }) => status),
    ["impossible", "impossible", "impossible"],
  );
  const inverseImpossible = calculateFirstWarningCapacities({
    items: tools(150, 0),
    totalContext: 10_000,
  });
  assert.deepEqual(
    inverseImpossible.map(({ status }) => status),
    ["impossible", "impossible", "impossible"],
  );
  assert.ok(
    calculateFirstWarningCapacities({ items: tools(2, 0) }).every(
      ({ status }) => status === "unknown",
    ),
  );
});
