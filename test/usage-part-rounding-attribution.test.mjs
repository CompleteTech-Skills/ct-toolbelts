import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";

const tokens = (text) => Math.ceil([...text].length / 4);

function allOrders(parts) {
  if (parts.length === 0) return [[]];
  return parts.flatMap((part, index) =>
    allOrders(parts.filter((_, other) => other !== index)).map((tail) => [
      part,
      ...tail,
    ]),
  );
}

function observedMarginals(summary, order) {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "fixture",
        event: "instructions-read",
        part: "summary",
        text: summary,
      },
      ...order.map(({ name, text }) => ({
        kind: "skill",
        name: "fixture",
        event: "instructions-read",
        part: name,
        text,
      })),
    ],
  });
  const cumulative = [summary, ...order.map(({ text }) => text)];
  const observed = new Map();
  let previous = tokens(cumulative[0]);
  for (let index = 0; index < order.length; index += 1) {
    const current = tokens(cumulative.slice(0, index + 2).join(""));
    const list = observed.get(order[index].name) ?? [];
    list.push(current - previous);
    observed.set(order[index].name, list);
    previous = current;
  }
  assert.equal(usage.items[0].tokens, tokens(cumulative.join("")));
  return observed;
}

test("attributes marginal estimates across every reading order against contextUsage", () => {
  const fixtures = [
    { summary: "", parts: [] },
    { summary: "a", parts: [{ name: "empty", text: "" }] },
    {
      summary: "😀",
      parts: [
        { name: "same-a", text: "xy" },
        { name: "same-b", text: "xy" },
      ],
    },
    {
      summary: "ab",
      parts: [
        { name: "one", text: "a" },
        { name: "two", text: "bc" },
        { name: "three", text: "😀😀" },
      ],
    },
    {
      summary: "abc",
      parts: [
        { name: "x", text: "a" },
        { name: "y", text: "bb" },
        { name: "z", text: "ccc" },
      ],
    },
  ];

  for (const fixture of fixtures) {
    const attribution = usagePartRoundingAttribution(fixture);
    assert.equal(attribution.summaryEstimatedTokens, tokens(fixture.summary));
    const observed = new Map(fixture.parts.map(({ name }) => [name, []]));
    for (const order of allOrders(fixture.parts)) {
      for (const [name, increases] of observedMarginals(
        fixture.summary,
        order,
      )) {
        observed.get(name).push(...increases);
      }
    }
    for (const part of attribution.parts) {
      const increases = observed.get(part.name);
      assert.equal(part.minimumMarginalEstimatedTokens, Math.min(...increases));
      assert.equal(part.maximumMarginalEstimatedTokens, Math.max(...increases));
    }
  }
});

test("repeated observations deduplicate by identity while equal text stays distinct", () => {
  const result = usagePartRoundingAttribution({
    summary: "a",
    parts: [
      { name: "one", text: "bc" },
      { name: "one", text: "bc" },
      { name: "two", text: "bc" },
    ],
  });
  assert.deepEqual(
    result.parts.map(({ name }) => name),
    ["one", "two"],
  );
  assert.equal(result.parts[0].minimumMarginalEstimatedTokens, 0);
  assert.equal(result.parts[1].maximumMarginalEstimatedTokens, 1);
  assert.equal(JSON.stringify(result).includes("bc"), false);
});

test("rejects incomplete parts and conflicting observations", () => {
  assert.throws(
    () => usagePartRoundingAttribution({ summary: "", parts: [{ name: "x" }] }),
    TypeError,
  );
  assert.throws(
    () =>
      usagePartRoundingAttribution({
        summary: "",
        parts: [
          { name: "x", text: "a" },
          { name: "x", text: "b" },
        ],
      }),
    TypeError,
  );
});
