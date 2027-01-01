import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  otherItemsSizeRankRangeSection,
  rankOtherItemSizes,
} from "../packages/picker/src/other-items-size-rank-range.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";

function rankLabel(rank) {
  const mod100 = rank % 100;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : rank % 10 === 1
        ? "st"
        : rank % 10 === 2
          ? "nd"
          : rank % 10 === 3
            ? "rd"
            : "th";
  return `${rank}${suffix}`;
}

function rangeLabel([first, last]) {
  return first === last
    ? rankLabel(first)
    : `${rankLabel(first)}–${rankLabel(last)}`;
}

/**
 * Straightforward reference implementation for small inputs.
 * Computes ranks and tie flags directly by scanning all known entries per row.
 */
function referenceSection(report) {
  if (!report.supported) {
    return el(
      "section",
      {},
      el("h2", {}, "Size rank among items outside Tool Belts"),
      el(
        "p",
        {},
        `Ranks unavailable because this agent does not report external items: ${report.reason}`,
      ),
    );
  }

  const positioned = report.items.map((item, index) => ({
    ...item,
    position: index + 1,
  }));
  const known = positioned
    .filter((item) => item.tokens !== null)
    .sort((a, b) => b.tokens - a.tokens || a.position - b.position);
  const unknown = positioned.filter((item) => item.tokens === null);

  const children = [
    el("h2", {}, "Size rank among items outside Tool Belts"),
    el(
      "p",
      {},
      unknown.length === 0
        ? "Ranks use all reported sizes. These items do not change the load score and cannot be unloaded by Tool Belts."
        : `Ranks use known sizes only. Each known item's possible rank range allows for ${unknown.length} item${unknown.length === 1 ? "" : "s"} with missing size; these items do not change the load score and cannot be unloaded by Tool Belts.`,
    ),
  ];

  if (known.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...known.map((item) => {
          const strictlyLarger = known.filter(
            (other) => other.tokens > item.tokens,
          ).length;
          const equalCount = known.filter(
            (other) => other.tokens === item.tokens,
          ).length;
          const knownRank = strictlyLarger + 1;
          const tieNote = equalCount > 1 ? " (tied)" : "";
          const possibleRange = [knownRank, knownRank + unknown.length];
          return el(
            "li",
            {},
            `${item.kind} ${item.name} [report position ${item.position}]: about ${item.tokens} tokens; rank ${rankLabel(knownRank)}${tieNote} among known sizes; possible rank ${rangeLabel(possibleRange)} with missing sizes supplied.`,
          );
        }),
      ),
    );
  }

  if (unknown.length > 0) {
    children.push(
      el("p", {}, "Items with missing size:"),
      el(
        "ul",
        {},
        ...unknown.map((item) =>
          el(
            "li",
            {},
            `${item.kind} ${item.name} [report position ${item.position}]: size not known.`,
          ),
        ),
      ),
    );
  }

  if (known.length === 0 && unknown.length === 0) {
    children.push(el("p", {}, "No external items are reported."));
  }

  return el("section", {}, ...children);
}

function collectTags(node, tags = []) {
  if (typeof node === "string") return tags;
  tags.push(node.tag);
  for (const child of node.children) collectTags(child, tags);
  return tags;
}

function listLines(section) {
  return section.children
    .filter((child) => typeof child !== "string" && child.tag === "ul")
    .map((ul) => ul.children.map((li) => li.children.join("")));
}

function assertNoControls(section) {
  const interactive = collectTags(section).filter((tag) =>
    ["button", "form", "input", "select", "a"].includes(tag),
  );
  assert.deepEqual(interactive, []);
  const html = renderNodes([section]);
  assert.doesNotMatch(html, /<(button|form|input|select|a)\b/i);
}

test("matches a straightforward reference across small tie and boundary cases", () => {
  const cases = [
    { name: "empty", report: { supported: true, items: [] } },
    {
      name: "unsupported",
      report: { supported: false, reason: "agent <v1> & no API" },
    },
    {
      name: "single known",
      report: {
        supported: true,
        items: [{ kind: "tool", name: "solo", tokens: 420 }],
      },
    },
    {
      name: "single zero",
      report: {
        supported: true,
        items: [{ kind: "skill", name: "zero-only", tokens: 0 }],
      },
    },
    {
      name: "all zero tied",
      report: {
        supported: true,
        items: [
          { kind: "tool", name: "z", tokens: 0 },
          { kind: "skill", name: "z", tokens: 0 },
          { kind: "tool", name: "z", tokens: 0 },
        ],
      },
    },
    {
      name: "all unknown",
      report: {
        supported: true,
        items: [
          { kind: "skill", name: "mystery", tokens: null },
          { kind: "tool", name: "mystery", tokens: null },
        ],
      },
    },
    {
      name: "tie at beginning",
      report: {
        supported: true,
        items: [
          { kind: "tool", name: "mid", tokens: 300 },
          { kind: "skill", name: "top-a", tokens: 900 },
          { kind: "tool", name: "low", tokens: 100 },
          { kind: "skill", name: "top-b", tokens: 900 },
        ],
      },
    },
    {
      name: "tie in middle",
      report: {
        supported: true,
        items: [
          { kind: "tool", name: "mid-1", tokens: 400 },
          { kind: "tool", name: "high", tokens: 800 },
          { kind: "skill", name: "mid-2", tokens: 400 },
          { kind: "tool", name: "low", tokens: 50 },
          { kind: "tool", name: "mid-3", tokens: 400 },
        ],
      },
    },
    {
      name: "tie at end",
      report: {
        supported: true,
        items: [
          { kind: "skill", name: "end-a", tokens: 100 },
          { kind: "tool", name: "first", tokens: 700 },
          { kind: "tool", name: "second", tokens: 400 },
          { kind: "skill", name: "end-b", tokens: 100 },
        ],
      },
    },
    {
      name: "adjacent tie groups with missing sizes and repeated names",
      report: {
        supported: true,
        items: [
          { kind: "skill", name: "dup", tokens: 200 },
          { kind: "tool", name: "gap", tokens: null },
          { kind: "skill", name: "dup", tokens: 500 },
          { kind: "tool", name: "dup", tokens: 500 },
          { kind: "skill", name: "dup", tokens: 200 },
          { kind: "skill", name: "dup", tokens: null },
          { kind: "tool", name: "zero", tokens: 0 },
        ],
      },
    },
    {
      name: "ordinal suffixes across 11th to 13th and 21st to 23rd",
      report: {
        supported: true,
        items: Array.from({ length: 24 }, (_, idx) => ({
          kind: idx % 2 === 0 ? "tool" : "skill",
          name: `item-${idx + 1}`,
          tokens: idx === 10 || idx === 11 ? 500 : 1000 - idx * 20,
        })),
      },
    },
  ];

  for (const { name, report } of cases) {
    const original = structuredClone(report);
    const actual = otherItemsSizeRankRangeSection(report);
    const expected = referenceSection(report);
    assert.deepEqual(actual, expected, `ViewElement mismatch for ${name}`);
    assert.equal(
      renderNodes([actual]),
      renderNodes([expected]),
      `HTML mismatch for ${name}`,
    );
    assertNoControls(actual);
    assert.deepEqual(report, original, `input mutated for ${name}`);
  }
});

test("renders tie notes accurately for groups at beginning, middle, and end with repeats and unknowns", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "shared", tokens: 300 }, // pos 1 -> middle tie (rank 4)
      { kind: "skill", name: "shared", tokens: 900 }, // pos 2 -> start tie (rank 1)
      { kind: "skill", name: "shared", tokens: null }, // pos 3 -> unknown
      { kind: "tool", name: "solo-upper", tokens: 600 }, // pos 4 -> unique (rank 3)
      { kind: "tool", name: "shared", tokens: 900 }, // pos 5 -> start tie (rank 1)
      { kind: "skill", name: "end-item", tokens: 50 }, // pos 6 -> end tie (rank 7)
      { kind: "tool", name: "shared", tokens: 300 }, // pos 7 -> middle tie (rank 4)
      { kind: "tool", name: "solo-lower", tokens: 150 }, // pos 8 -> unique (rank 6)
      { kind: "skill", name: "end-item", tokens: 50 }, // pos 9 -> end tie (rank 7)
      { kind: "tool", name: "gap-two", tokens: null }, // pos 10 -> unknown
    ],
  };

  const ranked = rankOtherItemSizes(report);
  assert.equal(ranked.supported, true);
  assert.equal(ranked.unknownCount, 2);
  assert.deepEqual(
    ranked.knownItems.map(
      ({ kind, name, position, tokens, knownRank, possibleRankRange }) => ({
        kind,
        name,
        position,
        tokens,
        knownRank,
        possibleRankRange,
      }),
    ),
    [
      {
        kind: "skill",
        name: "shared",
        position: 2,
        tokens: 900,
        knownRank: 1,
        possibleRankRange: [1, 3],
      },
      {
        kind: "tool",
        name: "shared",
        position: 5,
        tokens: 900,
        knownRank: 1,
        possibleRankRange: [1, 3],
      },
      {
        kind: "tool",
        name: "solo-upper",
        position: 4,
        tokens: 600,
        knownRank: 3,
        possibleRankRange: [3, 5],
      },
      {
        kind: "tool",
        name: "shared",
        position: 1,
        tokens: 300,
        knownRank: 4,
        possibleRankRange: [4, 6],
      },
      {
        kind: "tool",
        name: "shared",
        position: 7,
        tokens: 300,
        knownRank: 4,
        possibleRankRange: [4, 6],
      },
      {
        kind: "tool",
        name: "solo-lower",
        position: 8,
        tokens: 150,
        knownRank: 6,
        possibleRankRange: [6, 8],
      },
      {
        kind: "skill",
        name: "end-item",
        position: 6,
        tokens: 50,
        knownRank: 7,
        possibleRankRange: [7, 9],
      },
      {
        kind: "skill",
        name: "end-item",
        position: 9,
        tokens: 50,
        knownRank: 7,
        possibleRankRange: [7, 9],
      },
    ],
  );

  const section = otherItemsSizeRankRangeSection(report);
  assertNoControls(section);
  const [knownLines, unknownLines] = listLines(section);

  assert.deepEqual(knownLines, [
    "skill shared [report position 2]: about 900 tokens; rank 1st (tied) among known sizes; possible rank 1st–3rd with missing sizes supplied.",
    "tool shared [report position 5]: about 900 tokens; rank 1st (tied) among known sizes; possible rank 1st–3rd with missing sizes supplied.",
    "tool solo-upper [report position 4]: about 600 tokens; rank 3rd among known sizes; possible rank 3rd–5th with missing sizes supplied.",
    "tool shared [report position 1]: about 300 tokens; rank 4th (tied) among known sizes; possible rank 4th–6th with missing sizes supplied.",
    "tool shared [report position 7]: about 300 tokens; rank 4th (tied) among known sizes; possible rank 4th–6th with missing sizes supplied.",
    "tool solo-lower [report position 8]: about 150 tokens; rank 6th among known sizes; possible rank 6th–8th with missing sizes supplied.",
    "skill end-item [report position 6]: about 50 tokens; rank 7th (tied) among known sizes; possible rank 7th–9th with missing sizes supplied.",
    "skill end-item [report position 9]: about 50 tokens; rank 7th (tied) among known sizes; possible rank 7th–9th with missing sizes supplied.",
  ]);
  assert.deepEqual(unknownLines, [
    "skill shared [report position 3]: size not known.",
    "tool gap-two [report position 10]: size not known.",
  ]);
});

test("handles all-zero sizes, all-unknown items, and unsupported reporting", () => {
  const allZero = {
    supported: true,
    items: [
      { kind: "tool", name: "empty-a", tokens: 0 },
      { kind: "skill", name: "empty-a", tokens: 0 },
      { kind: "tool", name: "empty-b", tokens: 0 },
    ],
  };
  const zeroSection = otherItemsSizeRankRangeSection(allZero);
  assertNoControls(zeroSection);
  const [zeroLines] = listLines(zeroSection);
  assert.deepEqual(zeroLines, [
    "tool empty-a [report position 1]: about 0 tokens; rank 1st (tied) among known sizes; possible rank 1st with missing sizes supplied.",
    "skill empty-a [report position 2]: about 0 tokens; rank 1st (tied) among known sizes; possible rank 1st with missing sizes supplied.",
    "tool empty-b [report position 3]: about 0 tokens; rank 1st (tied) among known sizes; possible rank 1st with missing sizes supplied.",
  ]);

  const allUnknown = {
    supported: true,
    items: [
      { kind: "skill", name: "opaque", tokens: null },
      { kind: "skill", name: "opaque", tokens: null },
      { kind: "tool", name: "hidden", tokens: null },
    ],
  };
  const unknownSection = otherItemsSizeRankRangeSection(allUnknown);
  assertNoControls(unknownSection);
  const unknownLists = listLines(unknownSection);
  assert.equal(unknownLists.length, 1);
  assert.deepEqual(unknownLists[0], [
    "skill opaque [report position 1]: size not known.",
    "skill opaque [report position 2]: size not known.",
    "tool hidden [report position 3]: size not known.",
  ]);
  const unknownHtml = renderNodes([unknownSection]);
  assert.doesNotMatch(unknownHtml, /\(tied\)|about 0 tokens|rank 1st/);

  const unsupported = {
    supported: false,
    reason: "runtime does not expose external tools",
  };
  const unsupportedSection = otherItemsSizeRankRangeSection(unsupported);
  assertNoControls(unsupportedSection);
  assert.equal(listLines(unsupportedSection).length, 0);
  const unsupportedHtml = renderNodes([unsupportedSection]);
  assert.match(
    unsupportedHtml,
    /Ranks unavailable because this agent does not report external items: runtime does not expose external tools/,
  );
  assert.doesNotMatch(unsupportedHtml, /\(tied\)|rank 1st/);
});

test("renders a large mixed report without scanning all known sizes per row", () => {
  // Build 6,000 items containing:
  // - a 3-way tie at the very top (tokens = 500_000)
  // - unique items and periodic middle tie pairs
  // - a 4-way all-zero tie at the very end (tokens = 0)
  // - repeated names and 200 unknown-size items interleaved throughout
  const items = [];
  items.push({ kind: "tool", name: "top-tie", tokens: 500_000 });
  items.push({ kind: "skill", name: "top-tie", tokens: 500_000 });
  items.push({ kind: "tool", name: "top-tie", tokens: 500_000 });

  for (let i = 0; i < 5_793; i += 1) {
    if (i % 100 === 50 || i % 100 === 51) {
      // Paired middle ties at distinct tiers
      const tier = 200_000 - Math.floor(i / 100) * 1_000;
      items.push({
        kind: i % 2 === 0 ? "tool" : "skill",
        name: "mid-tie",
        tokens: tier,
      });
    } else if (i % 30 === 0 && i / 30 < 200) {
      items.push({
        kind: i % 2 === 0 ? "skill" : "tool",
        name: "repeat-unknown",
        tokens: null,
      });
    } else {
      items.push({
        kind: i % 2 === 0 ? "tool" : "skill",
        name: `unique-${i}`,
        tokens: 10_000 + i,
      });
    }
  }

  // Add remaining unknowns to reach exactly 200 unknowns
  const currentUnknowns = items.filter((item) => item.tokens === null).length;
  for (let u = currentUnknowns; u < 200; u += 1) {
    items.push({ kind: "skill", name: "tail-unknown", tokens: null });
  }

  // Four zero-token items tied at the very end
  items.push({ kind: "tool", name: "zero-tail", tokens: 0 });
  items.push({ kind: "skill", name: "zero-tail", tokens: 0 });
  items.push({ kind: "tool", name: "zero-tail", tokens: 0 });
  items.push({ kind: "skill", name: "zero-tail", tokens: 0 });

  const report = { supported: true, items };
  const expectedKnownCount = items.length - 200;

  let filterCalls = 0;
  let filterElementsScanned = 0;
  const originalFilter = Array.prototype.filter;
  Array.prototype.filter = function (...args) {
    filterCalls += 1;
    filterElementsScanned += this.length;
    return originalFilter.apply(this, args);
  };

  let section;
  try {
    section = otherItemsSizeRankRangeSection(report);
  } finally {
    Array.prototype.filter = originalFilter;
  }

  assert.equal(
    filterCalls,
    0,
    `expected no Array.prototype.filter scans while rendering, saw ${filterCalls} calls scanning ${filterElementsScanned} elements`,
  );

  const [knownLines, unknownLines] = listLines(section);
  assert.equal(knownLines.length, expectedKnownCount);
  assert.equal(unknownLines.length, 200);

  // Beginning tie group (3 items at 500,000 tokens, rank 1st (tied), range 1st–201st)
  assert.equal(
    knownLines[0],
    "tool top-tie [report position 1]: about 500000 tokens; rank 1st (tied) among known sizes; possible rank 1st–201st with missing sizes supplied.",
  );
  assert.equal(
    knownLines[1],
    "skill top-tie [report position 2]: about 500000 tokens; rank 1st (tied) among known sizes; possible rank 1st–201st with missing sizes supplied.",
  );
  assert.equal(
    knownLines[2],
    "tool top-tie [report position 3]: about 500000 tokens; rank 1st (tied) among known sizes; possible rank 1st–201st with missing sizes supplied.",
  );

  // First middle tie pair right after top-tie (tokens = 200,000, rank 4th (tied), range 4th–204th)
  assert.match(
    knownLines[3],
    /mid-tie \[report position \d+\]: about 200000 tokens; rank 4th \(tied\) among known sizes; possible rank 4th–204th with missing sizes supplied\./,
  );
  assert.match(
    knownLines[4],
    /mid-tie \[report position \d+\]: about 200000 tokens; rank 4th \(tied\) among known sizes; possible rank 4th–204th with missing sizes supplied\./,
  );

  // A unique item in the middle must not carry "(tied)"
  const uniqueLine = knownLines.find((line) => line.includes("unique-100 "));
  assert.ok(uniqueLine, "expected unique-100 to be rendered");
  assert.doesNotMatch(uniqueLine, /\(tied\)/);

  // End tie group (4 items at 0 tokens, rank = expectedKnownCount - 3)
  const endRank = expectedKnownCount - 3;
  const endRankText = rankLabel(endRank);
  const endRangeText = rangeLabel([endRank, endRank + 200]);
  for (let offset = 0; offset < 4; offset += 1) {
    const line = knownLines[expectedKnownCount - 4 + offset];
    assert.match(
      line,
      new RegExp(
        `zero-tail \\[report position \\d+\\]: about 0 tokens; rank ${endRankText} \\(tied\\) among known sizes; possible rank ${endRangeText} with missing sizes supplied\\.`,
      ),
    );
  }

  assertNoControls(section);
});

test("keeps external items separate from load scoring and rejects invalid token sizes without side effects", () => {
  const loadedInput = {
    items: [
      { kind: "tool", name: "belt-tool", tokens: 900, loaded: true },
      { kind: "skill", name: "belt-skill", tokens: 300, loaded: true },
    ],
    totalContext: 200_000,
  };
  const scoreBefore = calculateLoadScore(loadedInput);

  const hugeExternal = {
    supported: true,
    items: [
      { kind: "tool", name: "external-huge-a", tokens: 150_000 },
      { kind: "tool", name: "external-huge-b", tokens: 150_000 },
      { kind: "skill", name: "external-unknown", tokens: null },
    ],
  };
  const section = otherItemsSizeRankRangeSection(hugeExternal);
  assertNoControls(section);
  assert.match(
    renderNodes([section]),
    /do not change the load score and cannot be unloaded by Tool Belts/,
  );

  const scoreAfter = calculateLoadScore(loadedInput);
  assert.deepEqual(scoreAfter, scoreBefore);

  for (const invalidTokens of [
    -1,
    -0.5,
    Number.NaN,
    Infinity,
    -Infinity,
    "50",
  ]) {
    const badReport = {
      supported: true,
      items: [
        { kind: "tool", name: "valid", tokens: 100 },
        { kind: "tool", name: "invalid", tokens: invalidTokens },
      ],
    };
    const snapshot = structuredClone(badReport);
    assert.throws(() => rankOtherItemSizes(badReport), RangeError);
    assert.throws(() => otherItemsSizeRankRangeSection(badReport), RangeError);
    assert.deepEqual(badReport, snapshot);
  }
});
