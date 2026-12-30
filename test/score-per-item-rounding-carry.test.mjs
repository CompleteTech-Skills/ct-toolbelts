import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Make deterministic text with an exact number of Unicode code points.
 */
function textOfLength(codePoints, label) {
  const prefix = `${label}:`;
  assert.ok(
    prefix.length <= codePoints,
    `prefix "${prefix}" exceeds ${codePoints} code points`,
  );
  return prefix + "a".repeat(codePoints - prefix.length);
}

/**
 * Mixed 20-item distribution (8 skills, 12 tools) totaling exactly 24,000
 * Unicode code points:
 *
 * - Even:   20 items * 1,200 chars -> 20 * 300 = 6,000 tokens
 * - Skewed: 15 items * 1,201 chars (301 tokens each = 4,515)
 *          + 5 items * 1,197 chars (300 tokens each = 1,500)
 *          = 24,000 chars total, 6,015 tokens (+15 tokens from ceil(c / 4))
 */
const TOTAL_ITEMS = 20;
const TOTAL_CODE_POINTS = 24_000;
const EVEN_TOKENS = 6_000;
const SKEWED_TOKENS = 6_015;

// Boundary capacities where even stays below the half-up threshold (.94/.89/.82)
// and skewed crosses into the next displayed level while still < 25 / 50 / 75.
const BOUNDARY_CASES = [
  {
    threshold: 25,
    capacity: 100_400,
    even: {
      percentUsed: (6_000 / 100_400) * 100,
      rawScore: (20 + 5 * ((6_000 / 100_400) * 100)) / 2,
      display: "24.9",
      level: "good",
    },
    skewed: {
      percentUsed: (6_015 / 100_400) * 100,
      rawScore: (20 + 5 * ((6_015 / 100_400) * 100)) / 2,
      display: "25",
      level: "warning",
    },
  },
  {
    threshold: 50,
    capacity: 37_600,
    even: {
      percentUsed: (6_000 / 37_600) * 100,
      rawScore: (20 + 5 * ((6_000 / 37_600) * 100)) / 2,
      display: "49.9",
      level: "warning",
    },
    skewed: {
      percentUsed: (6_015 / 37_600) * 100,
      rawScore: (20 + 5 * ((6_015 / 37_600) * 100)) / 2,
      display: "50",
      level: "slow-down",
    },
  },
  {
    threshold: 75,
    capacity: 23_140,
    even: {
      percentUsed: (6_000 / 23_140) * 100,
      rawScore: (20 + 5 * ((6_000 / 23_140) * 100)) / 2,
      display: "74.8",
      level: "slow-down",
    },
    skewed: {
      percentUsed: (6_015 / 23_140) * 100,
      rawScore: (20 + 5 * ((6_015 / 23_140) * 100)) / 2,
      display: "75",
      level: "strong-warning",
    },
  },
];

function buildContextEntries(layout) {
  const entries = [];
  for (let i = 0; i < TOTAL_ITEMS; i += 1) {
    // 8 skills (indices 0..7) and 12 tools (indices 8..19)
    const kind = i < 8 ? "skill" : "tool";
    const id = `${kind}-${i + 1}`;
    let length = 1_200;
    if (layout === "skewed") {
      // First 15 items (8 skills + 7 tools) get +1 char -> 1,201 chars -> 301 tokens.
      // Last 5 items (5 tools) get -3 chars -> 1,197 chars -> 300 tokens.
      // Total chars: 15 * 1,201 + 5 * 1,197 = 18,015 + 5,985 = 24,000.
      length = i < 15 ? 1_201 : 1_197;
    }
    entries.push({
      id,
      kind,
      context: textOfLength(length, id),
    });
  }
  return entries;
}

function toLoadItems(entries, decorate = () => ({})) {
  return entries.map((entry, index) => ({
    kind: entry.kind,
    tokens: estimateItemSize(entry.context),
    loaded: true,
    ...decorate(entry, index),
  }));
}

function countCodePoints(entries) {
  let total = 0;
  for (const entry of entries) {
    for (const _ of entry.context) {
      total += 1;
    }
  }
  return total;
}

test("all five documented examples match through item-size into calculateLoadScore", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens, 1M at start",
      charsPerItem: 3_600,
      tokensPerItem: 900,
      totalTokens: 18_000,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      percentUsed: 1.8,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      label: "20 tools of 300 tokens, 200K at start",
      charsPerItem: 1_200,
      tokensPerItem: 300,
      totalTokens: 6_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      percentUsed: 3,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      label: "20 tools of 900 tokens, 200K at start",
      charsPerItem: 3_600,
      tokensPerItem: 900,
      totalTokens: 18_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      percentUsed: 9,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      label: "20 tools of 300 tokens, 32K at start (56.875 -> 56.9)",
      charsPerItem: 1_200,
      tokensPerItem: 300,
      totalTokens: 6_000,
      context: { totalContext: 32_000 },
      capacity: 32_000,
      percentUsed: 18.75,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      label: "20 tools of 900 tokens, 60K free later in session",
      charsPerItem: 3_600,
      tokensPerItem: 900,
      totalTokens: 18_000,
      context: { freeContext: 60_000 },
      capacity: 60_000,
      percentUsed: 30,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const entries = Array.from({ length: 20 }, (_, i) => ({
      id: `tool-${i + 1}`,
      kind: "tool",
      context: textOfLength(ex.charsPerItem, `t${i + 1}`),
    }));

    assert.equal(estimateItemSize(entries[0].context), ex.tokensPerItem);
    assert.equal(estimateItemsSize(entries), ex.totalTokens);

    const score = calculateLoadScore({
      items: toLoadItems(entries),
      ...ex.context,
    });

    assert.equal(score.itemCount, 20, ex.label);
    assert.equal(score.tokensUsed, ex.totalTokens, ex.label);
    assert.equal(score.contextCapacity, ex.capacity, ex.label);
    assert.ok(
      Math.abs(score.percentUsed - ex.percentUsed) < 1e-12,
      `${ex.label}: percentUsed`,
    );
    assert.ok(
      Math.abs(score.rawScore - ex.rawScore) < 1e-12,
      `${ex.label}: rawScore`,
    );
    assert.equal(score.display, ex.display, ex.label);
    assert.equal(score.level, ex.level, ex.label);
  }
});

test("equal total characters across 20 mixed items shift displayed level at 25, 50 and 75", () => {
  const evenEntries = buildContextEntries("even");
  const skewedEntries = buildContextEntries("skewed");

  // Same total code points, mixed 8 skills + 12 tools.
  assert.equal(countCodePoints(evenEntries), TOTAL_CODE_POINTS);
  assert.equal(countCodePoints(skewedEntries), TOTAL_CODE_POINTS);
  assert.equal(evenEntries.filter((e) => e.kind === "skill").length, 8);
  assert.equal(evenEntries.filter((e) => e.kind === "tool").length, 12);

  // Hand-computed totals:
  // - even:   20 * ceil(1200/4) = 20 * 300 = 6000
  // - skewed: 15 * ceil(1201/4) + 5 * ceil(1197/4) = 15 * 301 + 5 * 300 = 6015
  assert.equal(estimateItemsSize(evenEntries), EVEN_TOKENS);
  assert.equal(estimateItemsSize(skewedEntries), SKEWED_TOKENS);

  const evenCombined = evenEntries.map((e) => e.context).join("");
  assert.equal(estimateItemSize(evenCombined), EVEN_TOKENS);

  for (const c of BOUNDARY_CASES) {
    const evenScore = calculateLoadScore({
      items: toLoadItems(evenEntries),
      totalContext: c.capacity,
    });
    const skewedScore = calculateLoadScore({
      items: toLoadItems(skewedEntries),
      totalContext: c.capacity,
    });

    assert.equal(evenScore.itemCount, TOTAL_ITEMS, `even @ ${c.threshold}`);
    assert.equal(evenScore.tokensUsed, EVEN_TOKENS, `even @ ${c.threshold}`);
    assert.equal(
      evenScore.contextCapacity,
      c.capacity,
      `even @ ${c.threshold}`,
    );
    assert.ok(
      Math.abs(evenScore.percentUsed - c.even.percentUsed) < 1e-12,
      `even percent @ ${c.threshold}`,
    );
    assert.ok(
      Math.abs(evenScore.rawScore - c.even.rawScore) < 1e-12,
      `even rawScore @ ${c.threshold}`,
    );
    assert.equal(evenScore.display, c.even.display, `even @ ${c.threshold}`);
    assert.equal(evenScore.level, c.even.level, `even @ ${c.threshold}`);

    assert.equal(skewedScore.itemCount, TOTAL_ITEMS, `skewed @ ${c.threshold}`);
    assert.equal(
      skewedScore.tokensUsed,
      SKEWED_TOKENS,
      `skewed @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.contextCapacity,
      c.capacity,
      `skewed @ ${c.threshold}`,
    );
    assert.ok(
      Math.abs(skewedScore.percentUsed - c.skewed.percentUsed) < 1e-12,
      `skewed percent @ ${c.threshold}`,
    );
    assert.ok(
      Math.abs(skewedScore.rawScore - c.skewed.rawScore) < 1e-12,
      `skewed rawScore @ ${c.threshold}`,
    );
    assert.ok(
      skewedScore.rawScore < c.threshold,
      `skewed unrounded score should be below ${c.threshold}`,
    );
    assert.equal(
      skewedScore.display,
      c.skewed.display,
      `skewed @ ${c.threshold}`,
    );
    assert.equal(skewedScore.level, c.skewed.level, `skewed @ ${c.threshold}`);
  }
});

test("resident items with adjusted freeContext preserve exact boundary crossings at 25, 50 and 75", () => {
  const evenEntries = buildContextEntries("even");
  const skewedEntries = buildContextEntries("skewed");

  // Mark 6 items as residents: 3 skills (indices 0,1,2) and 3 tools (indices 14,15,16).
  // Even resident tokens:   6 * 300 = 1,800
  // Skewed resident tokens: 4 * 301 (indices 0,1,2,14) + 2 * 300 (indices 15,16) = 1,804
  const residentIndices = new Set([0, 1, 2, 14, 15, 16]);
  const evenResidentTokens = 1_800;
  const skewedResidentTokens = 1_804;

  const evenItems = toLoadItems(evenEntries, (_, i) => ({
    resident: residentIndices.has(i),
  }));
  const skewedItems = toLoadItems(skewedEntries, (_, i) => ({
    resident: residentIndices.has(i),
  }));

  for (const c of BOUNDARY_CASES) {
    const evenScore = calculateLoadScore({
      items: evenItems,
      freeContext: c.capacity - evenResidentTokens,
    });
    const skewedScore = calculateLoadScore({
      items: skewedItems,
      freeContext: c.capacity - skewedResidentTokens,
    });

    assert.equal(
      evenScore.itemCount,
      TOTAL_ITEMS,
      `even resident @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.tokensUsed,
      EVEN_TOKENS,
      `even resident @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.contextCapacity,
      c.capacity,
      `even resident cap @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.display,
      c.even.display,
      `even resident display @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.level,
      c.even.level,
      `even resident level @ ${c.threshold}`,
    );

    assert.equal(
      skewedScore.itemCount,
      TOTAL_ITEMS,
      `skewed resident @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.tokensUsed,
      SKEWED_TOKENS,
      `skewed resident @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.contextCapacity,
      c.capacity,
      `skewed resident cap @ ${c.threshold}`,
    );
    assert.ok(
      skewedScore.rawScore < c.threshold,
      `skewed resident unrounded score should be below ${c.threshold}`,
    );
    assert.equal(
      skewedScore.display,
      c.skewed.display,
      `skewed resident display @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.level,
      c.skewed.level,
      `skewed resident level @ ${c.threshold}`,
    );
  }
});

test("retained unloaded text counts and an unseen code-mode definition does not", () => {
  const evenEntries = buildContextEntries("even");
  const skewedEntries = buildContextEntries("skewed");

  // Unload index 1 (a skill, 300 even / 301 skewed) while keeping its text in context,
  // and unload index 15 (a tool, 300) as a resident with retained text.
  // Also add an extra code-mode tool whose definition is not yet in context (800 chars -> 200 tokens).
  const unseenDefText = textOfLength(800, "deferred");
  assert.equal(estimateItemSize(unseenDefText), 200);
  const unseenDefItem = {
    kind: "tool",
    tokens: estimateItemSize(unseenDefText),
    loaded: true,
    definitionInContext: false,
  };

  const residentIndices = new Set([0, 2, 14, 15, 16]);
  // Even residents:   5 * 300 = 1,500
  // Skewed residents: 3 * 301 (indices 0,2,14) + 2 * 300 (indices 15,16) = 1,503
  const evenResidentTokens = 1_500;
  const skewedResidentTokens = 1_503;

  const decorate = (_, i) => {
    const isResident = residentIndices.has(i);
    if (i === 1 || i === 15) {
      return { loaded: false, inContext: true, resident: isResident };
    }
    return { resident: isResident };
  };

  const evenItems = [...toLoadItems(evenEntries, decorate), unseenDefItem];
  const skewedItems = [...toLoadItems(skewedEntries, decorate), unseenDefItem];

  for (const c of BOUNDARY_CASES) {
    const evenScore = calculateLoadScore({
      items: evenItems,
      freeContext: c.capacity - evenResidentTokens,
    });
    const skewedScore = calculateLoadScore({
      items: skewedItems,
      freeContext: c.capacity - skewedResidentTokens,
    });

    assert.equal(
      evenScore.itemCount,
      TOTAL_ITEMS,
      `even retained @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.tokensUsed,
      EVEN_TOKENS,
      `even retained @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.contextCapacity,
      c.capacity,
      `even retained cap @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.display,
      c.even.display,
      `even retained @ ${c.threshold}`,
    );
    assert.equal(
      evenScore.level,
      c.even.level,
      `even retained @ ${c.threshold}`,
    );

    assert.equal(
      skewedScore.itemCount,
      TOTAL_ITEMS,
      `skewed retained @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.tokensUsed,
      SKEWED_TOKENS,
      `skewed retained @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.contextCapacity,
      c.capacity,
      `skewed retained cap @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.display,
      c.skewed.display,
      `skewed retained @ ${c.threshold}`,
    );
    assert.equal(
      skewedScore.level,
      c.skewed.level,
      `skewed retained @ ${c.threshold}`,
    );
  }

  // Contrast: clearing retained text removes the unloaded item from count and tokens,
  // and bringing the deferred definition into context adds 1 item and 200 tokens.
  const clearedAndSeen = calculateLoadScore({
    items: [
      ...toLoadItems(skewedEntries, (_, i) =>
        i === 1 ? { loaded: false, inContext: false } : {},
      ),
      { ...unseenDefItem, definitionInContext: true },
    ],
    totalContext: 37_600,
  });
  // 20 - 1 (cleared 301-token skill) + 1 (seen 200-token tool) = 20 items, 6015 - 301 + 200 = 5914 tokens.
  assert.equal(clearedAndSeen.itemCount, 20);
  assert.equal(clearedAndSeen.tokensUsed, 5_914);
  assert.equal(clearedAndSeen.contextCapacity, 37_600);
});

test("exact half-up tie and unrounded percentages govern display and level", () => {
  // With 20 items of 300 tokens (6,000 tokens), totalContext = 100,334 gives:
  // percentUsed = 5.9800267..., rawScore = 24.9500667... -> "25", "warning"
  // Exact 24.95: (20 + 5 * percent) / 2 = 24.95 => percent = 5.98
  // Using 5,980 tokens and totalContext = 100,000 gives exact percentUsed = 5.98, rawScore = 24.95.
  const entries = Array.from({ length: 20 }, (_, i) => ({
    id: `item-${i + 1}`,
    kind: i < 10 ? "skill" : "tool",
    // 19 * 1,196 chars (299 tokens) + 1 * 1,196 chars (299 tokens) = 5,980 tokens
    context: textOfLength(1_196, `i${i + 1}`),
  }));
  assert.equal(estimateItemsSize(entries), 5_980);

  const tie = calculateLoadScore({
    items: toLoadItems(entries),
    totalContext: 100_000,
  });
  assert.equal(tie.itemCount, 20);
  assert.equal(tie.tokensUsed, 5_980);
  assert.equal(tie.contextCapacity, 100_000);
  assert.ok(
    Math.abs(tie.percentUsed - 5.98) < 1e-12,
    `tie percentUsed: ${tie.percentUsed}`,
  );
  assert.ok(
    Math.abs(tie.rawScore - 24.95) < 1e-12,
    `tie rawScore: ${tie.rawScore}`,
  );
  assert.equal(tie.display, "25");
  assert.equal(tie.level, "warning");

  // Confirm percentages are not rounded to one decimal before scoring:
  // At 37,600 capacity with 6,000 tokens, percentUsed = 15.957446...
  // Rounding percentUsed to 16.0 would yield (20 + 5 * 16.0) / 2 = 50 ("slow-down"),
  // but unrounded gives 49.893617... -> "49.9" ("warning").
  const even50 = calculateLoadScore({
    items: toLoadItems(buildContextEntries("even")),
    totalContext: 37_600,
  });
  assert.ok(even50.percentUsed > 15.95 && even50.percentUsed < 15.96);
  assert.equal(even50.display, "49.9");
  assert.equal(even50.level, "warning");
});
