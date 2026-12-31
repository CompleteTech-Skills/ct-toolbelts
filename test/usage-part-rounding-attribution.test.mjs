import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";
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

test("replays extrema from per-item delivery histories for every summary residue", () => {
  const parts = [
    { name: "same-a", text: "😀x" },
    { name: "same-b", text: "😀x" },
    { name: "empty", text: "" },
    { name: "unicode", text: "🛰️ab" },
  ];
  const otherText = "second item 🧭";

  for (let residue = 0; residue < 4; residue += 1) {
    const summary = "s".repeat(residue);
    const attribution = usagePartRoundingAttribution({ summary, parts });
    const observed = new Map(parts.map(({ name }) => [name, []]));

    for (const order of allOrders(parts)) {
      const events = [
        {
          kind: "skill",
          name: "fixture",
          event: "instructions-read",
          part: "summary",
          text: summary,
        },
        {
          kind: "skill",
          name: "other",
          event: "instructions-read",
          part: "other-summary",
          text: otherText,
        },
      ];
      let previous = contextUsage({ events }).items.find(
        ({ name }) => name === "fixture",
      ).tokens;

      for (const part of order) {
        events.push({
          kind: "skill",
          name: "fixture",
          event: "instructions-read",
          part: part.name,
          text: part.text,
        });
        // Keep the other item interleaved in the history; its estimate must not
        // change the fixture item's marginal increase.
        events.push({
          kind: "skill",
          name: "other",
          event: "instructions-read",
          part: "other-summary",
          text: otherText,
        });
        let usage = contextUsage({ events });
        let current = usage.items.find(({ name }) => name === "fixture").tokens;
        observed.get(part.name).push(current - previous);
        previous = current;

        // Re-reading the same named file is not a new delivery.
        events.push({
          kind: "skill",
          name: "fixture",
          event: "instructions-read",
          part: part.name,
          text: part.text,
        });
        usage = contextUsage({ events });
        current = usage.items.find(({ name }) => name === "fixture").tokens;
        assert.equal(current - previous, 0, `repeat ${part.name}`);
        previous = current;
      }

      const finalUsage = contextUsage({ events });
      const expectedTotal = estimateItemsSize([
        {
          id: "fixture",
          context: summary + order.map(({ text }) => text).join(""),
        },
        { id: "other", context: otherText },
      ]);
      assert.equal(
        finalUsage.items.reduce((total, item) => total + item.tokens, 0),
        expectedTotal,
      );
      assert.equal(
        finalUsage.items.find(({ name }) => name === "fixture").tokens,
        tokens(summary + order.map(({ text }) => text).join("")),
      );
    }

    for (const part of attribution.parts) {
      const increases = observed.get(part.name);
      assert.equal(
        part.minimumMarginalEstimatedTokens,
        Math.min(...increases),
        `${part.name} minimum at summary residue ${residue}`,
      );
      assert.equal(
        part.maximumMarginalEstimatedTokens,
        Math.max(...increases),
        `${part.name} maximum at summary residue ${residue}`,
      );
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
