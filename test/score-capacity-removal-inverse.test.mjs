import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

const thresholds = [25, 50, 75];
const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});
const tools = (count, tokens) =>
  Array.from({ length: count }, () => tool(tokens));

// Independent exact integer arithmetic: compare the half-up displayed tenths.
function displayedTenths({ count, tokens, capacity, multiplier = 5 }) {
  if (capacity === 0) return null;
  const numerator =
    5n * BigInt(count) * BigInt(capacity) +
    500n * BigInt(multiplier) * BigInt(tokens);
  const denominator = BigInt(capacity);
  return Number((2n * numerator + denominator) / (2n * denominator));
}

function display(tenths) {
  return `${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ""}`;
}

function scoreModel({ count, tokens, capacity, multiplier = 5 }) {
  const result = displayedTenths({ count, tokens, capacity, multiplier });
  return result === null ? "unknown" : display(result);
}

function append(input, count, tokensEach) {
  const items = [...input.items, ...tools(count, tokensEach)];
  return {
    input: { ...input, items },
    indexes: items.map((_, i) => i).slice(-count),
  };
}

const documented = [
  {
    input: { items: tools(20, 900), totalContext: 1_000_000 },
    display: "14.5",
    count: 20,
    tokens: 18_000,
    capacity: 1_000_000,
  },
  {
    input: { items: tools(20, 300), totalContext: 200_000 },
    display: "17.5",
    count: 20,
    tokens: 6_000,
    capacity: 200_000,
  },
  {
    input: { items: tools(20, 900), totalContext: 200_000 },
    display: "32.5",
    count: 20,
    tokens: 18_000,
    capacity: 200_000,
  },
  {
    input: { items: tools(20, 300), freeContext: 32_000 },
    display: "56.9",
    count: 20,
    tokens: 6_000,
    capacity: 32_000,
  },
  {
    input: { items: tools(20, 900), freeContext: 60_000 },
    display: "85",
    count: 20,
    tokens: 18_000,
    capacity: 60_000,
  },
];

test("the five documented loads preserve their half-up displays", () => {
  for (const example of documented) {
    assert.equal(calculateLoadScore(example.input).display, example.display);
    assert.equal(
      calculateLoadScore(example.input).display,
      scoreModel(example),
    );
  }
});

test("repeated capacity and minimum removal counts are inverses at fixed capacity", () => {
  for (const example of documented) {
    const repeated = calculateRepeatedItemCapacities(example.input, 300);
    assert.deepEqual(
      repeated.map(({ threshold }) => threshold),
      thresholds,
    );

    for (const result of repeated) {
      const baseTenths = displayedTenths(example);
      if (result.status === "impossible") {
        assert.equal(result.additionalItems, null);
        assert.ok(baseTenths >= result.threshold * 10);
        continue;
      }

      assert.equal(result.status, "possible");
      const lastBelow = result.additionalItems;
      const lastModel = {
        ...example,
        count: example.count + lastBelow,
        tokens: example.tokens + 300 * lastBelow,
      };
      assert.ok(displayedTenths(lastModel) < result.threshold * 10);
      assert.ok(
        displayedTenths({
          ...lastModel,
          count: lastModel.count + 1,
          tokens: lastModel.tokens + 300,
        }) >=
          result.threshold * 10,
      );

      // Go several tools past the last safe count while keeping capacity fixed.
      const excess = 4;
      const { input: over, indexes } = append(
        example.input,
        lastBelow + excess,
        300,
      );
      const overModel = {
        ...example,
        count: example.count + lastBelow + excess,
        tokens: example.tokens + 300 * (lastBelow + excess),
      };
      assert.equal(calculateLoadScore(over).contextCapacity, example.capacity);
      assert.ok(displayedTenths(overModel) >= result.threshold * 10);

      const removal = calculateMinimumReleaseCount(
        over,
        result.threshold,
        indexes,
      );
      assert.deepEqual(removal, {
        status: "possible",
        count: excess,
        projectedScore: scoreModel(lastModel),
      });
      assert.ok(displayedTenths(lastModel) < result.threshold * 10);

      const oneFewerRemoved = {
        ...example,
        count: example.count + lastBelow + 1,
        tokens: example.tokens + 300 * (lastBelow + 1),
      };
      assert.ok(displayedTenths(oneFewerRemoved) >= result.threshold * 10);
      const retained = calculateLoadScore({
        ...over,
        items: over.items.map((item, index) =>
          indexes.slice(0, excess - 1).includes(index)
            ? { ...item, loaded: false }
            : item,
        ),
      });
      assert.equal(retained.display, scoreModel(oneFewerRemoved));
      assert.ok(Number(retained.display) >= result.threshold);
    }
  }
});

test("resident measured tokens and a custom multiplier share the fixed denominator", () => {
  const input = {
    items: [
      tool(240, { loaded: false, resident: true, residentTokens: 240 }),
      tool(300),
    ],
    freeContext: 900,
    residentTokens: 300,
    residentCount: 2,
    multiplier: 2,
  };
  // Two listed item entries plus two omitted residents; 900 free + 540 resident tokens.
  const model = { count: 4, tokens: 840, capacity: 1_440, multiplier: 2 };
  assert.equal(calculateLoadScore(input).display, scoreModel(model));

  for (const result of calculateRepeatedItemCapacities(input, 125)) {
    if (result.status !== "possible") continue;
    const { input: over, indexes } = append(
      input,
      result.additionalItems + 3,
      125,
    );
    const projected = calculateMinimumReleaseCount(
      over,
      result.threshold,
      indexes,
    );
    const last = {
      ...model,
      count: model.count + result.additionalItems,
      tokens: model.tokens + 125 * result.additionalItems,
    };
    assert.deepEqual(projected, {
      status: "possible",
      count: 3,
      projectedScore: scoreModel(last),
    });
    assert.ok(displayedTenths(last) < result.threshold * 10);
    assert.equal(calculateLoadScore(over).contextCapacity, model.capacity);
  }
});

test("unknown capacity stays unknown and an excessive baseline cannot be removed via additions", () => {
  const unknown = { items: tools(2, 100) };
  assert.ok(
    calculateRepeatedItemCapacities(unknown, 50).every(
      (result) =>
        result.status === "unknown" && result.additionalItems === null,
    ),
  );
  const { input: unknownWithAdditions, indexes: unknownIndexes } = append(
    unknown,
    5,
    50,
  );
  assert.deepEqual(
    calculateMinimumReleaseCount(unknownWithAdditions, 25, unknownIndexes),
    { status: "unknown", count: null, projectedScore: "unknown" },
  );

  const excessive = { items: tools(20, 900), totalContext: 200_000 };
  assert.equal(calculateLoadScore(excessive).display, "32.5");
  const { input: extended, indexes } = append(excessive, 4, 300);
  assert.deepEqual(calculateMinimumReleaseCount(extended, 25, indexes), {
    status: "impossible",
    count: null,
    projectedScore: "32.5",
  });
});
