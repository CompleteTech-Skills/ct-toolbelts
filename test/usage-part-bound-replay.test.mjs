import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";

// These fixtures exercise estimates only (characters divided by 4, rounded up
// per item). They do not measure or claim real tokenizer accuracy.
const independentCeiling = (text) => Math.ceil([...text].length / 4);

function permutations(items) {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    permutations(items.filter((_, other) => other !== index)).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

function assertAttributionBounds(attribution, observedByPart, label) {
  for (const part of attribution.parts) {
    const deltas = observedByPart.get(part.name);
    assert.ok(deltas && deltas.length > 0, `${label}: missing ${part.name}`);
    assert.equal(
      Math.min(...deltas),
      part.minimumMarginalEstimatedTokens,
      `${label}: minimum marginal delta for ${part.name}`,
    );
    assert.equal(
      Math.max(...deltas),
      part.maximumMarginalEstimatedTokens,
      `${label}: maximum marginal delta for ${part.name}`,
    );
  }
}

test("marginal estimates match contextUsage and reset boundaries across all four remainders", () => {
  const summaries = [
    "", // remainder 0
    "😀", // remainder 1 (non-BMP, 2 UTF-16 code units)
    "s🧭", // remainder 2 (ASCII + non-BMP)
    "abc", // remainder 3
  ];
  const parts = [
    { name: "same-a.md", text: "😀x" }, // 2 code points, equal text to same-b.md
    { name: "same-b.md", text: "😀x" }, // distinct identity, equal text
    { name: "empty.md", text: "" }, // 0 code points
    { name: "unicode.md", text: "🧭🚀a" }, // 3 code points, non-BMP
  ];

  for (const summary of summaries) {
    const remainder = [...summary].length % 4;
    const attribution = usagePartRoundingAttribution({ summary, parts });
    const withDuplicate = usagePartRoundingAttribution({
      summary,
      parts: [...parts, parts[0]],
    });
    assert.deepEqual(withDuplicate, attribution);
    assert.equal(
      attribution.summaryEstimatedTokens,
      independentCeiling(summary),
    );

    const observed = new Map(parts.map(({ name }) => [name, []]));

    for (const order of permutations(parts)) {
      const events = [
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          part: "summary",
          text: summary,
        },
      ];
      const deliveryIndices = [];

      for (const part of order) {
        const deliveryIndex = events.length;
        events.push({
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          part: part.name,
          text: part.text,
        });
        deliveryIndices.push({ name: part.name, deliveryIndex });

        // Re-observing the same named part with identical text adds nothing.
        events.push({
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          part: part.name,
          text: part.text,
        });
      }

      const usage = contextUsage({ events, trace: true });
      const [reset] = usagePartResetBoundaries(events);
      assert.equal(usage.basis, "estimated");
      assert.ok(reset);
      assert.equal(reset.name, "guide");
      assert.equal(reset.beforeReplacementTokens, 0);
      assert.equal(reset.lastReset, undefined);
      assert.deepEqual(reset.subsequentParts, {});
      assert.equal(reset.subsequentUnattributedTokens, 0);

      for (const step of reset.steps) {
        const traceEntry = usage.eventTrace[step.eventIndex];
        assert.equal(step.totalTokens, traceEntry.afterTokens);
        assert.equal(step.deltaTokens, traceEntry.tokenDelta);
      }

      for (const { name, deliveryIndex } of deliveryIndices) {
        const deliveryTrace = usage.eventTrace[deliveryIndex];
        const repeatTrace = usage.eventTrace[deliveryIndex + 1];
        const deliveryStep = reset.steps[deliveryIndex];
        const repeatStep = reset.steps[deliveryIndex + 1];

        assert.equal(deliveryStep.deltaTokens, deliveryTrace.tokenDelta);
        assert.equal(repeatTrace.contentEffect, "repeated");
        assert.equal(repeatTrace.tokenDelta, 0);
        assert.equal(repeatStep.deltaTokens, 0);
        observed.get(name).push(deliveryStep.deltaTokens);
      }

      const combined = summary + order.map(({ text }) => text).join("");
      const independentTotal = independentCeiling(combined);
      assert.equal(usage.items[0].tokens, independentTotal);
      assert.equal(reset.totalTokens, independentTotal);
      assert.equal(estimateItemSize(combined), independentTotal);
    }

    assertAttributionBounds(attribution, observed, `summary rem=${remainder}`);
  }
});

test("restarts marginal comparison after current replacement and clears earlier increments", () => {
  const initialSummary = "init";
  const oldParts = [
    { name: "old-a.md", text: "OLD-ALPHA" },
    { name: "old-b.md", text: "OLD-BETA" },
  ];
  const prefixEvents = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: initialSummary,
      textMode: "additional",
      part: "initial-summary",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: oldParts[0].name,
      text: oldParts[0].text,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: oldParts[0].name,
      text: oldParts[0].text,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: oldParts[1].name,
      text: oldParts[1].text,
      textMode: "additional",
    },
  ];
  const beforeTokens = independentCeiling(
    initialSummary + oldParts.map(({ text }) => text).join(""),
  );

  // Replacement summaries cover all four remainders and share no substrings
  // with oldParts, so earlier increments disappear after the reset.
  const replacements = [
    "", // remainder 0, empty replacement
    "𝄞", // remainder 1 (non-BMP musical symbol)
    "r😀", // remainder 2 (ASCII + non-BMP)
    "new", // remainder 3
  ];
  const postParts = [
    { name: "twin-1.md", text: "🚀y" }, // 2 code points, equal text to twin-2.md
    { name: "twin-2.md", text: "🚀y" }, // distinct identity, equal text
    { name: "tail.md", text: "🧭z1" }, // 3 code points, non-BMP
  ];

  for (const replacement of replacements) {
    const remainder = [...replacement].length % 4;
    const attribution = usagePartRoundingAttribution({
      summary: replacement,
      parts: postParts,
    });
    assert.equal(
      attribution.summaryEstimatedTokens,
      independentCeiling(replacement),
    );

    const observed = new Map(postParts.map(({ name }) => [name, []]));

    for (const order of permutations(postParts)) {
      const resetIndex = prefixEvents.length;
      const events = [
        ...prefixEvents,
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: replacement,
          textMode: "current",
        },
      ];
      const deliveryIndices = [];

      for (const part of order) {
        const deliveryIndex = events.length;
        events.push({
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          part: part.name,
          text: part.text,
          textMode: "additional",
        });
        deliveryIndices.push({ name: part.name, deliveryIndex });

        // Repeated observation after the reset produces zero delta.
        events.push({
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          part: part.name,
          text: part.text,
          textMode: "additional",
        });
      }

      const usage = contextUsage({ events, trace: true });
      const [reset] = usagePartResetBoundaries(events);
      const replacementTokens = independentCeiling(replacement);

      assert.equal(usage.basis, "estimated");
      assert.ok(reset);
      assert.equal(reset.beforeReplacementTokens, beforeTokens);
      assert.deepEqual(reset.lastReset, {
        eventIndex: resetIndex,
        empty: replacement.length === 0,
        deltaTokens: replacementTokens - beforeTokens,
        totalTokens: replacementTokens,
      });

      // Earlier increments must disappear after the replacement.
      for (const oldPart of oldParts) {
        assert.equal(
          Object.hasOwn(reset.subsequentParts, oldPart.name),
          false,
          `old part ${oldPart.name} must not remain after reset`,
        );
      }
      assert.equal(reset.subsequentUnattributedTokens, 0);
      assert.deepEqual(
        Object.keys(reset.subsequentParts).sort(),
        postParts.map(({ name }) => name).sort(),
      );

      let postDeltaSum = 0;
      for (const { name, deliveryIndex } of deliveryIndices) {
        const deliveryTrace = usage.eventTrace[deliveryIndex];
        const repeatTrace = usage.eventTrace[deliveryIndex + 1];
        const deliveryStep = reset.steps[deliveryIndex];
        const repeatStep = reset.steps[deliveryIndex + 1];

        assert.equal(deliveryStep.deltaTokens, deliveryTrace.tokenDelta);
        assert.equal(reset.subsequentParts[name], deliveryStep.deltaTokens);
        assert.equal(repeatTrace.contentEffect, "repeated");
        assert.equal(repeatTrace.tokenDelta, 0);
        assert.equal(repeatStep.deltaTokens, 0);

        postDeltaSum += reset.subsequentParts[name];
        observed.get(name).push(reset.subsequentParts[name]);
      }

      const combined = replacement + order.map(({ text }) => text).join("");
      const independentTotal = independentCeiling(combined);
      assert.equal(
        reset.lastReset.totalTokens + postDeltaSum,
        reset.totalTokens,
      );
      assert.equal(usage.items[0].tokens, independentTotal);
      assert.equal(reset.totalTokens, independentTotal);
      assert.equal(estimateItemSize(combined), independentTotal);
    }

    assertAttributionBounds(
      attribution,
      observed,
      `replacement rem=${remainder}`,
    );
  }
});
