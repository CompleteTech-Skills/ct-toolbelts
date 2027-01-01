import test from "node:test";
import assert from "node:assert/strict";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

const estimatedTokens = (text) => Math.ceil([...text].length / 4);

function permutations(parts) {
  if (parts.length === 0) return [[]];
  return parts.flatMap((part, index) =>
    permutations(parts.filter((_, other) => other !== index)).map((tail) => [
      part,
      ...tail,
    ]),
  );
}

test("attributed ranges match per-item usage checkpoints across part orders", () => {
  const parts = [
    { name: "empty", text: "" },
    { name: "combining", text: "e\u0301x" },
    { name: "supplementary", text: "🪴" },
    { name: "mixed", text: "a😀" },
  ];
  const otherItemText = "other item 🧭";

  for (let summaryRemainder = 0; summaryRemainder < 4; summaryRemainder += 1) {
    const summary = "s".repeat(summaryRemainder);
    const attributedEstimate = usagePartRoundingAttribution({ summary, parts });
    const observedIncrements = new Map(parts.map(({ name }) => [name, []]));

    for (const order of permutations(parts)) {
      const events = [
        {
          kind: "skill",
          name: "fixture",
          event: "instructions-read",
          part: "summary",
          text: summary,
        },
      ];
      let previousFixtureTokens = estimatedTokens(summary);

      for (const part of order) {
        // Give a separate item the same part identity immediately before the
        // fixture event. Its text must not pool into the fixture's checkpoint.
        events.push({
          kind: "skill",
          name: part.name,
          event: "instructions-read",
          part: part.name,
          text: otherItemText,
        });
        events.push({
          kind: "skill",
          name: "fixture",
          event: "instructions-read",
          part: part.name,
          text: part.text,
        });

        const accounting = accountUsageText(events);
        assert.equal(accounting.basis, "estimated");
        const fixtureCheckpoint = accounting.checkpoints.at(-1);
        assert.equal(fixtureCheckpoint.name, "fixture");
        const increase =
          fixtureCheckpoint.estimatedTokens - previousFixtureTokens;
        observedIncrements.get(part.name).push(increase);
        previousFixtureTokens = fixtureCheckpoint.estimatedTokens;

        const otherCheckpoint = accounting.checkpoints.at(-2);
        assert.equal(otherCheckpoint.name, part.name);
        assert.equal(
          otherCheckpoint.estimatedTokens,
          estimatedTokens(otherItemText),
        );
      }

      const finalAccounting = accountUsageText(events);
      const fixtureText = summary + order.map(({ text }) => text).join("");
      const distinctItems = [
        { id: "fixture", context: fixtureText },
        ...parts.map(({ name }) => ({ id: name, context: otherItemText })),
      ];
      const finalTokensByItem = new Map();
      for (const checkpoint of finalAccounting.checkpoints) {
        finalTokensByItem.set(checkpoint.name, checkpoint.estimatedTokens);
      }
      assert.equal(
        finalTokensByItem.get("fixture"),
        estimatedTokens(fixtureText),
      );
      for (const { name } of parts) {
        assert.equal(
          finalTokensByItem.get(name),
          estimatedTokens(otherItemText),
        );
      }
      assert.equal(
        [...finalTokensByItem.values()].reduce(
          (sum, tokens) => sum + tokens,
          0,
        ),
        estimateItemsSize(distinctItems),
      );
    }

    for (const partRange of attributedEstimate.parts) {
      const checkpointIncrements = observedIncrements.get(partRange.name);
      assert.ok(checkpointIncrements.length > 0);
      assert.equal(
        partRange.minimumMarginalEstimatedTokens,
        Math.min(...checkpointIncrements),
        `${partRange.name} minimum, summary remainder ${summaryRemainder}`,
      );
      assert.equal(
        partRange.maximumMarginalEstimatedTokens,
        Math.max(...checkpointIncrements),
        `${partRange.name} maximum, summary remainder ${summaryRemainder}`,
      );
    }
  }
});
