import test from "node:test";
import assert from "node:assert/strict";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";

function permutations(values) {
  if (values.length === 0) return [[]];
  return values.flatMap((value, index) =>
    permutations(values.filter((_, other) => other !== index)).map((tail) => [
      value,
      ...tail,
    ]),
  );
}

function reference(summaryRemainder, parts) {
  const marginalByName = new Map(parts.map(({ name }) => [name, []]));
  for (const order of permutations(parts)) {
    let characters = summaryRemainder;
    let tokens = Math.ceil(characters / 4);
    for (const part of order) {
      characters += part.characters;
      const nextTokens = Math.ceil(characters / 4);
      marginalByName.get(part.name).push(nextTokens - tokens);
      tokens = nextTokens;
    }
  }
  return [...marginalByName].map(([name, marginals]) => ({
    name,
    minimumMarginalEstimatedTokens: Math.min(...marginals),
    maximumMarginalEstimatedTokens: Math.max(...marginals),
  }));
}

test("matches exhaustive order reference for all summary remainders", () => {
  for (let summaryRemainder = 0; summaryRemainder < 4; summaryRemainder += 1) {
    for (let count = 0; count <= 5; count += 1) {
      const cases = Array.from({ length: 4 ** count }, (_, encoded) => {
        let value = encoded;
        return Array.from({ length: count }, (_, index) => {
          const characters = value % 4;
          value = Math.floor(value / 4);
          return {
            name: `part-${index}`,
            characters,
            text: "😀".repeat(characters),
          };
        });
      });
      for (const parts of cases) {
        const summary = "🧪".repeat(summaryRemainder);
        const actual = usagePartRoundingAttribution({ summary, parts });
        assert.equal(
          actual.summaryEstimatedTokens,
          Math.ceil(summaryRemainder / 4),
        );
        assert.deepEqual(
          actual.parts,
          reference(summaryRemainder, parts),
          `summary remainder ${summaryRemainder}, part remainders ${parts.map(({ characters }) => characters)}`,
        );
      }
    }
  }
});

test("preserves unique part order, empty text, and duplicate validation", () => {
  const result = usagePartRoundingAttribution({
    summary: "😀",
    parts: [
      { name: "empty", text: "" },
      { name: "first", text: "😀😀" },
      { name: "empty", text: "" },
      { name: "second", text: "😀" },
    ],
  });
  assert.deepEqual(
    result.parts.map(({ name }) => name),
    ["empty", "first", "second"],
  );
  assert.equal(result.summaryEstimatedTokens, 1);
  assert.throws(
    () =>
      usagePartRoundingAttribution({
        summary: "",
        parts: [
          { name: "duplicate", text: "a" },
          { name: "duplicate", text: "b" },
        ],
      }),
    TypeError,
  );
});

test("handles a large mixed input with linear prefix and suffix passes", () => {
  const parts = Array.from({ length: 20_000 }, (_, index) => {
    const characters = index % 4;
    return {
      name: `part-${index}`,
      text: "😀".repeat(characters),
    };
  });
  const result = usagePartRoundingAttribution({ summary: "abc", parts });
  assert.equal(result.summaryEstimatedTokens, 1);
  assert.equal(result.parts.length, parts.length);
  assert.deepEqual(
    result.parts
      .slice(0, 4)
      .map(
        ({
          name,
          minimumMarginalEstimatedTokens,
          maximumMarginalEstimatedTokens,
        }) => [
          name,
          minimumMarginalEstimatedTokens,
          maximumMarginalEstimatedTokens,
        ],
      ),
    [
      ["part-0", 0, 0],
      ["part-1", 0, 1],
      ["part-2", 0, 1],
      ["part-3", 0, 1],
    ],
  );
  assert.equal(result.parts.at(-1).name, "part-19999");
});
