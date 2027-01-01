import test from "node:test";
import assert from "node:assert/strict";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";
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
  const events = [
    {
      kind: "skill",
      name: "fixture",
      event: "instructions-read",
      part: "summary",
      text: summary,
    },
  ];
  let previous = accountUsageText(events).checkpoints.at(-1).estimatedTokens;
  const observed = new Map();

  for (const part of order) {
    events.push({
      kind: "skill",
      name: "fixture",
      event: "instructions-read",
      part: part.name,
      text: part.text,
    });
    const current = accountUsageText(events).checkpoints.at(-1).estimatedTokens;
    const increases = observed.get(part.name) ?? [];
    increases.push(current - previous);
    observed.set(part.name, increases);
    previous = current;
  }
  return observed;
}

test("rejects malformed UTF-16 in the complete summary and named parts", () => {
  for (const summary of ["\uD800", "\uDC00", "a\uD800b", "a\uDC00b"]) {
    assert.throws(
      () => usagePartRoundingAttribution({ summary, parts: [] }),
      TypeError,
      `summary ${JSON.stringify(summary)}`,
    );
  }

  for (const text of ["\uD800", "\uDC00", "a\uD800b", "a\uDC00b"]) {
    assert.throws(
      () =>
        usagePartRoundingAttribution({
          summary: "abc",
          parts: [{ name: "malformed", text }],
        }),
      TypeError,
      `part ${JSON.stringify(text)}`,
    );
  }
});

test("valid complete parts match checkpoint deltas in every delivery order", () => {
  const fixtures = [
    {
      summary: "abc",
      parts: [
        { name: "supplementary", text: "😀" },
        { name: "combining", text: "e\u0301" },
        { name: "empty", text: "" },
        { name: "four-code-points", text: "wxyz" },
      ],
    },
    {
      summary: "😀a",
      parts: [
        { name: "marks", text: "o\u0308\u0323" },
        { name: "pair", text: "🛰️" },
        { name: "empty", text: "" },
      ],
    },
    { summary: "", parts: [] },
  ];

  for (const fixture of fixtures) {
    const attribution = usagePartRoundingAttribution(fixture);
    const observed = new Map(fixture.parts.map(({ name }) => [name, []]));
    for (const order of allOrders(fixture.parts)) {
      for (const [name, increases] of observedMarginals(
        fixture.summary,
        order,
      )) {
        observed.get(name).push(...increases);
      }
    }

    assert.equal(attribution.summaryEstimatedTokens, tokens(fixture.summary));
    for (const part of attribution.parts) {
      const increases = observed.get(part.name);
      assert.equal(
        part.minimumMarginalEstimatedTokens,
        Math.min(...increases),
        `${part.name} minimum`,
      );
      assert.equal(
        part.maximumMarginalEstimatedTokens,
        Math.max(...increases),
        `${part.name} maximum`,
      );
    }
  }
});

test("four-character boundary disagreement requires rejecting split surrogates", () => {
  const summary = "abc";
  const parts = [
    { name: "high", text: "\uD83D" },
    { name: "low", text: "\uDE00" },
  ];
  const joined = summary + parts.map(({ text }) => text).join("");
  assert.equal(tokens(joined), 1);
  assert.equal(
    tokens(summary) + parts.reduce((sum, part) => sum + tokens(part.text), 0),
    3,
  );
  assert.throws(
    () => usagePartRoundingAttribution({ summary, parts }),
    TypeError,
  );
});
