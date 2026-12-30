import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function totalUsageTokens(usage) {
  return usage.items.reduce((sum, item) => sum + item.tokens, 0);
}

function buildBaselineEvents(inventory) {
  return inventory.map(({ id, summary }) => ({
    kind: "skill",
    name: id,
    event: "loaded",
    text: summary,
    textMode: "current",
  }));
}

function buildBaselineItems(inventory) {
  return inventory.map(({ id, summary }) => ({
    id,
    context: summary,
  }));
}

function buildExpansionEvents(inventory) {
  const events = buildBaselineEvents(inventory);
  for (const skill of inventory) {
    for (const currentText of skill.reads) {
      events.push({
        kind: "skill",
        name: skill.id,
        event: "instructions-read",
        text: currentText,
        textMode: "current",
      });
    }
  }
  return events;
}

function buildExpansionItems(inventory) {
  const items = buildBaselineItems(inventory);
  for (const skill of inventory) {
    for (const currentText of skill.reads) {
      items.push({
        id: skill.id,
        context: currentText,
      });
    }
  }
  return items;
}

test("selective expansion net increase equals sum of individual rounded differences", () => {
  const inventory = [
    {
      id: "fits-short",
      summary: "s", // 1 -> 1 token
      reads: ["s123"], // 4 -> 1 token (delta 0, fills interval)
    },
    {
      id: "fits-medium",
      summary: "summa", // 5 -> 2 tokens
      reads: ["summa+12"], // 8 -> 2 tokens (delta 0, fills interval)
    },
    {
      id: "fits-unicode",
      summary: "a🧭b", // 3 code points -> 1 token
      reads: ["a🧭bc"], // 4 code points -> 1 token (delta 0, fills interval)
    },
    {
      id: "crosses-one",
      summary: "abcd", // 4 -> 1 token
      reads: ["abcde"], // 5 -> 2 tokens (delta +1, crosses boundary)
    },
    {
      id: "crosses-two",
      summary: "12345678", // 8 -> 2 tokens
      reads: ["1234567890123"], // 13 -> 4 tokens (delta +2, crosses two boundaries)
    },
    {
      id: "untouched",
      summary: "note-a", // 6 -> 2 tokens
      reads: [], // stays at summary (delta 0)
    },
  ];

  const baselineItems = buildBaselineItems(inventory);
  const baselineEvents = buildBaselineEvents(inventory);
  const baselineSize = estimateItemsSize(baselineItems);
  const baselineUsage = contextUsage({ events: baselineEvents });

  assert.equal(baselineUsage.basis, "estimated");
  assert.equal(totalUsageTokens(baselineUsage), baselineSize);
  assert.deepEqual(
    baselineUsage.items.map((item) => [item.name, item.tokens, item.inContext]),
    inventory.map(({ id, summary }) => [id, estimateItemSize(summary), true]),
  );

  const expandedItems = buildExpansionItems(inventory);
  const expandedEvents = buildExpansionEvents(inventory);
  const expandedSize = estimateItemsSize(expandedItems);
  const expandedUsage = contextUsage({ events: expandedEvents });

  assert.equal(expandedUsage.basis, "estimated");
  assert.equal(totalUsageTokens(expandedUsage), expandedSize);

  const expectedIndividualDeltas = inventory.map(({ summary, reads }) => {
    const finalText = reads.length > 0 ? reads[reads.length - 1] : summary;
    return estimateItemSize(finalText) - estimateItemSize(summary);
  });
  assert.deepEqual(expectedIndividualDeltas, [0, 0, 0, 1, 2, 0]);

  const expectedNetDelta = expectedIndividualDeltas.reduce(
    (sum, delta) => sum + delta,
    0,
  );
  assert.equal(expectedNetDelta, 3);
  assert.equal(expandedSize - baselineSize, expectedNetDelta);
  assert.equal(
    totalUsageTokens(expandedUsage) - totalUsageTokens(baselineUsage),
    expectedNetDelta,
  );

  // Confirm per-item rounding differs from pooling the raw growth across items
  // (3 + 3 + 1 = 7 raw code points gained inside existing intervals).
  const rawGrowthOnly =
    estimateItemSize("1234567890123") -
    estimateItemSize("12345678") +
    (estimateItemSize("abcde") - estimateItemSize("abcd"));
  assert.equal(expectedNetDelta, rawGrowthOnly);
  assert.deepEqual(
    expandedUsage.items.map((item) => item.tokens),
    [1, 2, 1, 2, 4, 2],
  );
});

test("shared summaries keep per-item costs separate when only one item expands", () => {
  const sharedSummary = "12345"; // 5 -> 2 tokens
  const inventory = [
    {
      id: "shared-a",
      summary: sharedSummary,
      reads: [], // stays at 2 tokens
    },
    {
      id: "shared-b",
      summary: sharedSummary,
      reads: ["123456789"], // 9 -> 3 tokens (delta +1)
    },
    {
      id: "shared-c",
      summary: sharedSummary,
      reads: [], // stays at 2 tokens
    },
  ];

  const baselineSize = estimateItemsSize(buildBaselineItems(inventory));
  const baselineUsage = contextUsage({
    events: buildBaselineEvents(inventory),
  });

  assert.equal(baselineUsage.basis, "estimated");
  assert.equal(baselineSize, 6);
  assert.equal(totalUsageTokens(baselineUsage), 6);

  const expandedSize = estimateItemsSize(buildExpansionItems(inventory));
  const expandedUsage = contextUsage({
    events: buildExpansionEvents(inventory),
  });

  assert.equal(expandedUsage.basis, "estimated");
  assert.equal(expandedSize, 7);
  assert.equal(totalUsageTokens(expandedUsage), 7);
  assert.equal(expandedSize - baselineSize, 1);
  assert.equal(
    totalUsageTokens(expandedUsage) - totalUsageTokens(baselineUsage),
    1,
  );
  assert.deepEqual(
    expandedUsage.items.map((item) => [item.name, item.tokens]),
    [
      ["shared-a", 2],
      ["shared-b", 3],
      ["shared-c", 2],
    ],
  );

  // Expanding one shared-summary item within its rounding interval adds zero.
  const withinIntervalInventory = [
    { id: "shared-x", summary: sharedSummary, reads: [] },
    { id: "shared-y", summary: sharedSummary, reads: ["12345678"] }, // 8 -> 2 tokens
    { id: "shared-z", summary: sharedSummary, reads: [] },
  ];
  assert.equal(
    estimateItemsSize(buildExpansionItems(withinIntervalInventory)) -
      estimateItemsSize(buildBaselineItems(withinIntervalInventory)),
    0,
  );
  assert.equal(
    totalUsageTokens(
      contextUsage({ events: buildExpansionEvents(withinIntervalInventory) }),
    ) -
      totalUsageTokens(
        contextUsage({ events: buildBaselineEvents(withinIntervalInventory) }),
      ),
    0,
  );
});

test("repeated reads and empty instructions represented by an unchanged summary do not inflate cost", () => {
  const emptyInstructions = "";
  const unchangedSummary = "alpha1"; // 6 -> 2 tokens
  const expandedText = "beta-summary + full instructions body"; // 37 -> 10 tokens

  const inventory = [
    {
      id: "empty-body",
      summary: unchangedSummary,
      // Empty instructions leave the complete current string equal to the summary.
      reads: [
        unchangedSummary + emptyInstructions,
        unchangedSummary + emptyInstructions,
      ],
    },
    {
      id: "repeated-reader",
      summary: "beta-summary", // 12 -> 3 tokens
      reads: [expandedText, expandedText, expandedText],
    },
    {
      id: "within-after-repeat",
      summary: "gamma", // 5 -> 2 tokens
      reads: ["gamma!", "gamma!"], // 6 -> 2 tokens (delta 0)
    },
  ];

  const baselineItems = buildBaselineItems(inventory);
  const baselineEvents = buildBaselineEvents(inventory);
  const baselineSize = estimateItemsSize(baselineItems);
  const baselineUsage = contextUsage({ events: baselineEvents });

  const expandedItems = buildExpansionItems(inventory);
  const expandedEvents = buildExpansionEvents(inventory);
  const expandedSize = estimateItemsSize(expandedItems);
  const expandedUsage = contextUsage({ events: expandedEvents });

  assert.equal(baselineUsage.basis, "estimated");
  assert.equal(expandedUsage.basis, "estimated");
  assert.equal(totalUsageTokens(baselineUsage), baselineSize);
  assert.equal(totalUsageTokens(expandedUsage), expandedSize);

  const expectedIndividualDeltas = [
    estimateItemSize(unchangedSummary) - estimateItemSize(unchangedSummary),
    estimateItemSize(expandedText) - estimateItemSize("beta-summary"),
    estimateItemSize("gamma!") - estimateItemSize("gamma"),
  ];
  assert.deepEqual(expectedIndividualDeltas, [0, 7, 0]);

  const expectedNetDelta = 7;
  assert.equal(expandedSize - baselineSize, expectedNetDelta);
  assert.equal(
    totalUsageTokens(expandedUsage) - totalUsageTokens(baselineUsage),
    expectedNetDelta,
  );
  assert.deepEqual(
    expandedUsage.items.map((item) => [item.name, item.tokens, item.inContext]),
    [
      ["empty-body", 2, true],
      ["repeated-reader", 10, true],
      ["within-after-repeat", 2, true],
    ],
  );
});
