import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";

// Compound emoji primitives with explicit code point and UTF-16 counts.
const ZWJ_TECH = "\u{1F469}\u200D\u{1F4BB}"; // 3 code points, 5 UTF-16 units, 1 glyph
const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // 7 code points, 11 UTF-16 units, 1 glyph
const SKIN_WAVE = "\u{1F44B}\u{1F3FD}"; // 2 code points, 4 UTF-16 units, 1 glyph
const SKIN_TECH = "\u{1F469}\u{1F3FE}\u200D\u{1F4BB}"; // 4 code points, 7 UTF-16 units, 1 glyph
const FLAG_JP = "\u{1F1EF}\u{1F1F5}"; // 2 code points, 4 UTF-16 units, 1 glyph
const HEART_VS16 = "\u2764\uFE0F"; // 2 code points, 2 UTF-16 units, 1 glyph
const ZWJ_PILOT_VS16 = "\u{1F469}\u200D\u2708\uFE0F"; // 4 code points, 5 UTF-16 units, 1 glyph

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function codePointCount(text) {
  return [...text].length;
}

function graphemeCount(text) {
  return [...graphemeSegmenter.segment(text)].length;
}

function expectedTokens(points) {
  return Math.ceil(points / 4);
}

function itemKey({ kind, serverId, name }) {
  return `${kind}:${serverId ?? ""}:${name}`;
}

test("explicit code point, UTF-16, and grapheme counts for compound emoji primitives", () => {
  const cases = [
    { label: "zwj-tech", text: ZWJ_TECH, points: 3, utf16: 5, glyphs: 1 },
    { label: "family-zwj", text: FAMILY, points: 7, utf16: 11, glyphs: 1 },
    { label: "skin-wave", text: SKIN_WAVE, points: 2, utf16: 4, glyphs: 1 },
    { label: "skin-tech", text: SKIN_TECH, points: 4, utf16: 7, glyphs: 1 },
    { label: "flag-jp", text: FLAG_JP, points: 2, utf16: 4, glyphs: 1 },
    { label: "heart-vs16", text: HEART_VS16, points: 2, utf16: 2, glyphs: 1 },
    {
      label: "zwj-pilot-vs16",
      text: ZWJ_PILOT_VS16,
      points: 4,
      utf16: 5,
      glyphs: 1,
    },
    { label: "ordinary-letters", text: "abc", points: 3, utf16: 3, glyphs: 3 },
  ];

  for (const entry of cases) {
    assert.equal(codePointCount(entry.text), entry.points, entry.label);
    assert.equal(entry.text.length, entry.utf16, entry.label);
    assert.equal(graphemeCount(entry.text), entry.glyphs, entry.label);
    assert.equal(
      estimateItemSize(entry.text),
      expectedTokens(entry.points),
      entry.label,
    );
  }
});

test("four-character rounding boundaries separate code points from glyphs and UTF-16 units", () => {
  const boundaryCases = [
    {
      name: "skill-summary-zwj-flag",
      text: ZWJ_TECH + FLAG_JP, // 5 cp -> 2, 9 utf16 -> 3, 2 glyphs -> 1
      points: 5,
      utf16: 9,
      glyphs: 2,
    },
    {
      name: "instruction-read-family-vs16",
      text: FAMILY + HEART_VS16, // 9 cp -> 3, 13 utf16 -> 4, 2 glyphs -> 1
      points: 9,
      utf16: 13,
      glyphs: 2,
    },
    {
      name: "tool-definition-skin-pilot-letter",
      text: SKIN_TECH + ZWJ_PILOT_VS16 + "a", // 9 cp -> 3, 13 utf16 -> 4, 3 glyphs -> 1
      points: 9,
      utf16: 13,
      glyphs: 3,
    },
    {
      name: "mixed-compound-and-letters",
      text: ZWJ_TECH + SKIN_WAVE + FLAG_JP + HEART_VS16 + "ab", // 11 cp -> 3, 17 utf16 -> 5, 6 glyphs -> 2
      points: 11,
      utf16: 17,
      glyphs: 6,
    },
    {
      name: "exact-multiple-eight-to-nine-before",
      text: SKIN_WAVE + FLAG_JP + HEART_VS16 + "ab", // 8 cp -> 2, 12 utf16 -> 3, 5 glyphs -> 2
      points: 8,
      utf16: 12,
      glyphs: 5,
    },
    {
      name: "exact-multiple-eight-to-nine-after",
      text: SKIN_WAVE + FLAG_JP + HEART_VS16 + "abc", // 9 cp -> 3, 13 utf16 -> 4, 6 glyphs -> 2
      points: 9,
      utf16: 13,
      glyphs: 6,
    },
  ];

  for (const entry of boundaryCases) {
    assert.equal(codePointCount(entry.text), entry.points, entry.name);
    assert.equal(entry.text.length, entry.utf16, entry.name);
    assert.equal(graphemeCount(entry.text), entry.glyphs, entry.name);

    const byCodePoints = expectedTokens(entry.points);
    const byUtf16 = expectedTokens(entry.utf16);
    const byGlyphs = expectedTokens(entry.glyphs);

    assert.notEqual(
      byCodePoints,
      byUtf16,
      `${entry.name} should differ from UTF-16 estimate`,
    );
    if (entry.name !== "exact-multiple-eight-to-nine-before") {
      assert.notEqual(
        byCodePoints,
        byGlyphs,
        `${entry.name} should differ from glyph estimate`,
      );
    }

    assert.equal(estimateItemSize(entry.text), byCodePoints, entry.name);
  }
});

test("whole strings, successive distinct parts, and current replacements match across estimators", () => {
  const skillSummary = ZWJ_TECH + "aa"; // 5 cp (2 tokens alone)
  const instructionPartOne = SKIN_WAVE + FLAG_JP + "b"; // 5 cp (2 tokens alone)
  const instructionPartTwo = HEART_VS16 + "c"; // 3 cp (1 token alone)
  const combinedSkill = skillSummary + instructionPartOne + instructionPartTwo; // 13 cp (4 tokens)

  const replacement = FAMILY + HEART_VS16; // 9 cp (3 tokens)
  const replacementExtension = ZWJ_PILOT_VS16 + "z"; // 5 cp (2 tokens)
  const finalSkill = replacement + replacementExtension; // 14 cp (4 tokens)

  const toolDefinition = SKIN_TECH + FLAG_JP + HEART_VS16 + "x"; // 9 cp (3 tokens)

  assert.equal(codePointCount(skillSummary), 5);
  assert.equal(codePointCount(instructionPartOne), 5);
  assert.equal(codePointCount(instructionPartTwo), 3);
  assert.equal(codePointCount(combinedSkill), 13);
  assert.equal(codePointCount(replacement), 9);
  assert.equal(codePointCount(replacementExtension), 5);
  assert.equal(codePointCount(finalSkill), 14);
  assert.equal(codePointCount(toolDefinition), 9);

  // Before replacement: whole string vs incremental distinct parts
  const beforeWhole = contextUsage({
    events: [
      {
        kind: "skill",
        name: "emoji-guide",
        event: "loaded",
        text: combinedSkill,
        textMode: "current",
      },
      {
        kind: "tool",
        serverId: "srv-a",
        name: "inspect",
        event: "definition-shown",
        text: toolDefinition,
        textMode: "current",
      },
    ],
  });

  const beforeParts = contextUsage({
    events: [
      {
        kind: "skill",
        name: "emoji-guide",
        event: "loaded",
        text: skillSummary,
        textMode: "additional",
        part: "summary",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: instructionPartOne,
        textMode: "additional",
        part: "section-1.md",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: instructionPartTwo,
        textMode: "additional",
        part: "section-2.md",
      },
      {
        kind: "tool",
        serverId: "srv-a",
        name: "inspect",
        event: "definition-shown",
        text: toolDefinition,
        textMode: "additional",
        part: "definition",
      },
    ],
  });

  assert.equal(beforeWhole.basis, "estimated");
  assert.equal(beforeParts.basis, "estimated");

  const expectedBefore = [
    { id: "skill::emoji-guide", context: combinedSkill },
    { id: "tool:srv-a:inspect", context: toolDefinition },
  ];

  assert.equal(
    beforeWhole.items.find((i) => i.name === "emoji-guide").tokens,
    expectedTokens(13),
  );
  assert.equal(
    beforeParts.items.find((i) => i.name === "emoji-guide").tokens,
    expectedTokens(13),
  );
  assert.equal(
    beforeWhole.items.reduce((sum, item) => sum + item.tokens, 0),
    estimateItemsSize(expectedBefore),
  );
  assert.equal(
    beforeParts.items.reduce((sum, item) => sum + item.tokens, 0),
    estimateItemsSize(expectedBefore),
  );
  assert.deepEqual(
    beforeWhole.items.map((item) => [itemKey(item), item.tokens]),
    beforeParts.items.map((item) => [itemKey(item), item.tokens]),
  );

  // Rounding per part separately would overcount (2 + 2 + 1 = 5 vs 4).
  assert.equal(
    estimateItemSize(skillSummary) +
      estimateItemSize(instructionPartOne) +
      estimateItemSize(instructionPartTwo),
    5,
  );
  assert.equal(estimateItemSize(combinedSkill), expectedTokens(13));

  // After current replacement and extension
  const afterWhole = contextUsage({
    events: [
      {
        kind: "skill",
        name: "emoji-guide",
        event: "loaded",
        text: combinedSkill,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: replacement,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: finalSkill,
        textMode: "current",
      },
      {
        kind: "tool",
        serverId: "srv-a",
        name: "inspect",
        event: "definition-shown",
        text: toolDefinition,
        textMode: "current",
      },
    ],
  });

  const afterParts = contextUsage({
    events: [
      {
        kind: "skill",
        name: "emoji-guide",
        event: "loaded",
        text: skillSummary,
        textMode: "additional",
        part: "summary",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: instructionPartOne,
        textMode: "additional",
        part: "section-1.md",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: replacement,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "emoji-guide",
        event: "instructions-read",
        text: replacementExtension,
        textMode: "additional",
        part: "appendix.md",
      },
      {
        kind: "tool",
        serverId: "srv-a",
        name: "inspect",
        event: "definition-shown",
        text: toolDefinition,
        textMode: "additional",
        part: "definition",
      },
    ],
  });

  const expectedAfter = [
    { id: "skill::emoji-guide", context: finalSkill },
    { id: "tool:srv-a:inspect", context: toolDefinition },
  ];

  // estimateItemsSize keeps only the last supplied context per id.
  assert.equal(
    estimateItemsSize([
      { id: "skill::emoji-guide", context: combinedSkill },
      { id: "skill::emoji-guide", context: replacement },
      { id: "skill::emoji-guide", context: finalSkill },
      { id: "tool:srv-a:inspect", context: toolDefinition },
    ]),
    estimateItemsSize(expectedAfter),
  );
  assert.equal(
    afterWhole.items.find((i) => i.name === "emoji-guide").tokens,
    expectedTokens(14),
  );
  assert.equal(
    afterParts.items.find((i) => i.name === "emoji-guide").tokens,
    expectedTokens(14),
  );
  assert.equal(
    afterWhole.items.reduce((sum, item) => sum + item.tokens, 0),
    estimateItemsSize(expectedAfter),
  );
  assert.equal(
    afterParts.items.reduce((sum, item) => sum + item.tokens, 0),
    estimateItemsSize(expectedAfter),
  );
});

test("repeated instruction read contributes nothing extra", () => {
  const summary = ZWJ_TECH + "x"; // 4 cp (1 token)
  const instructions = FAMILY + FLAG_JP; // 9 cp (3 tokens)
  const totalPoints = 4 + 9; // 13 cp -> 4 tokens

  const usageWithParts = contextUsage({
    trace: true,
    events: [
      {
        kind: "skill",
        name: "repeat-skill",
        event: "loaded",
        text: summary,
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "repeat-skill",
        event: "instructions-read",
        text: instructions,
        textMode: "additional",
        part: "instructions.md",
      },
      {
        kind: "skill",
        name: "repeat-skill",
        event: "instructions-read",
        text: instructions,
        textMode: "additional",
        part: "instructions.md",
      },
    ],
  });

  const usageWithoutParts = contextUsage({
    trace: true,
    events: [
      {
        kind: "skill",
        name: "repeat-skill",
        event: "loaded",
        text: summary,
      },
      {
        kind: "skill",
        name: "repeat-skill",
        event: "instructions-read",
        text: instructions,
      },
      {
        kind: "skill",
        name: "repeat-skill",
        event: "instructions-read",
        text: instructions,
      },
    ],
  });

  for (const usage of [usageWithParts, usageWithoutParts]) {
    assert.equal(usage.basis, "estimated");
    assert.equal(usage.items.length, 1);
    assert.equal(usage.items[0].tokens, expectedTokens(totalPoints));
    assert.equal(usage.eventTrace.length, 3);
    assert.equal(usage.eventTrace[2].contentEffect, "repeated");
    assert.equal(usage.eventTrace[2].tokenDelta, 0);
    assert.equal(
      usage.eventTrace[2].afterTokens,
      usage.eventTrace[1].afterTokens,
    );
  }
});

test("identical compound emoji text on separate tools is counted separately", () => {
  const sharedDefinition = ZWJ_TECH + SKIN_WAVE + FLAG_JP + HEART_VS16; // 9 cp -> 3 tokens
  assert.equal(codePointCount(sharedDefinition), 9);
  assert.equal(sharedDefinition.length, 15);
  assert.equal(graphemeCount(sharedDefinition), 4);
  assert.equal(estimateItemSize(sharedDefinition), expectedTokens(9));

  const usage = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "server-one",
        name: "lookup",
        event: "definition-shown",
        text: sharedDefinition,
      },
      {
        kind: "tool",
        serverId: "server-two",
        name: "lookup",
        event: "definition-shown",
        text: sharedDefinition,
      },
      {
        kind: "tool",
        serverId: "server-one",
        name: "lookup-copy",
        event: "definition-shown",
        text: sharedDefinition,
      },
    ],
  });

  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items.length, 3);
  for (const item of usage.items) {
    assert.equal(item.tokens, expectedTokens(9));
  }

  const totalFromUsage = usage.items.reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  const totalFromItems = estimateItemsSize([
    { id: "tool:server-one:lookup", context: sharedDefinition },
    { id: "tool:server-two:lookup", context: sharedDefinition },
    { id: "tool:server-one:lookup-copy", context: sharedDefinition },
  ]);

  assert.equal(totalFromUsage, expectedTokens(9) * 3);
  assert.equal(totalFromItems, expectedTokens(9) * 3);
});
