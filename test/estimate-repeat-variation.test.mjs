import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateRepeatVariation } from "../packages/core/src/estimate-repeat-variation.ts";

test("empty observations return zero counts and no groups", () => {
  const result = summarizeEstimateRepeatVariation([]);

  assert.deepEqual(result, {
    observationCount: 0,
    knownCount: 0,
    missingCount: 0,
    groupCount: 0,
    varyingGroupCount: 0,
    unmeasuredGroupCount: 0,
    groups: [],
  });
});

test("classifies estimate below, inside, and above repeated measured ranges", () => {
  const result = summarizeEstimateRepeatVariation([
    // estimate = 2 ("abcdefgh" = 8 code points); measured range [3, 5] -> below
    {
      id: "synthetic-below",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: 3,
    },
    {
      id: "synthetic-below",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: 5,
    },
    {
      id: "synthetic-below",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: null,
    },
    // estimate = 2; measured range [1, 4] -> inside
    {
      id: "synthetic-inside",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: 1,
    },
    {
      id: "synthetic-inside",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: 4,
    },
    // estimate = 2; measured range [2, 2] -> inside (exact boundary, no spread)
    {
      id: "synthetic-exact",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: 2,
    },
    {
      id: "synthetic-exact",
      source: "synthetic:a",
      context: "abcdefgh",
      measuredTokens: 2,
    },
    // estimate = 5 (20 code points); measured range [1, 3] -> above
    {
      id: "synthetic-above",
      source: "synthetic:a",
      context: "a".repeat(20),
      measuredTokens: 1,
    },
    {
      id: "synthetic-above",
      source: "synthetic:a",
      context: "a".repeat(20),
      measuredTokens: 3,
    },
  ]);

  assert.equal(result.observationCount, 9);
  assert.equal(result.knownCount, 8);
  assert.equal(result.missingCount, 1);
  assert.equal(result.groupCount, 4);
  assert.equal(result.varyingGroupCount, 3);
  assert.equal(result.unmeasuredGroupCount, 0);

  const byId = new Map(result.groups.map((group) => [group.id, group]));

  assert.deepEqual(
    {
      knownCount: byId.get("synthetic-below").knownCount,
      missingCount: byId.get("synthetic-below").missingCount,
      estimatedTokens: byId.get("synthetic-below").estimatedTokens,
      measuredRange: byId.get("synthetic-below").measuredRange,
      estimatePosition: byId.get("synthetic-below").estimatePosition,
    },
    {
      knownCount: 2,
      missingCount: 1,
      estimatedTokens: 2,
      measuredRange: { min: 3, max: 5, spread: 2 },
      estimatePosition: "below",
    },
  );

  assert.equal(byId.get("synthetic-inside").estimatePosition, "inside");
  assert.deepEqual(byId.get("synthetic-inside").measuredRange, {
    min: 1,
    max: 4,
    spread: 3,
  });

  assert.equal(byId.get("synthetic-exact").estimatePosition, "inside");
  assert.deepEqual(byId.get("synthetic-exact").measuredRange, {
    min: 2,
    max: 2,
    spread: 0,
  });

  assert.equal(byId.get("synthetic-above").estimatePosition, "above");
  assert.deepEqual(byId.get("synthetic-above").measuredRange, {
    min: 1,
    max: 3,
    spread: 2,
  });
});

test("reordered repeats produce identical summaries without mutating input", () => {
  const ordered = [
    {
      id: "synthetic-item-1",
      source: "synthetic:alpha",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      id: "synthetic-item-1",
      source: "synthetic:alpha",
      context: "abcd",
      measuredTokens: 4,
    },
    {
      id: "synthetic-item-1",
      source: "synthetic:alpha",
      context: "abcd",
      measuredTokens: undefined,
    },
    {
      id: "synthetic-item-2",
      source: "synthetic:beta",
      context: "efghijkl",
      measuredTokens: 2,
    },
  ];
  const reordered = [ordered[3], ordered[2], ordered[1], ordered[0]];
  const snapshot = structuredClone(reordered);

  const first = summarizeEstimateRepeatVariation(ordered);
  const second = summarizeEstimateRepeatVariation(reordered);

  assert.deepEqual(first, second);
  assert.deepEqual(reordered, snapshot);
});

test("keeps changed skill instructions and whitespace differences in separate groups", () => {
  const summary = "skill: check links";
  const expanded = "skill: check links\nfull instructions: walk every anchor";
  const expandedCrlf =
    "skill: check links\r\nfull instructions: walk every anchor";

  const result = summarizeEstimateRepeatVariation([
    {
      id: "skill-link-check",
      source: "synthetic:runner",
      context: summary,
      measuredTokens: 5,
    },
    {
      id: "skill-link-check",
      source: "synthetic:runner",
      context: expanded,
      measuredTokens: 14,
    },
    {
      id: "skill-link-check",
      source: "synthetic:runner",
      context: expandedCrlf,
      measuredTokens: 16,
    },
    // Same estimated token count (1) as "abcd", different text content.
    {
      id: "tool-same-estimate",
      source: "synthetic:runner",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      id: "tool-same-estimate",
      source: "synthetic:runner",
      context: "efgh",
      measuredTokens: 3,
    },
  ]);

  assert.equal(result.groupCount, 5);
  assert.equal(result.varyingGroupCount, 0);

  const skillGroups = result.groups.filter((g) => g.id === "skill-link-check");
  assert.equal(skillGroups.length, 3);
  const digests = new Set(skillGroups.map((g) => g.textDigest));
  assert.equal(digests.size, 3);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(summary), false);
  assert.equal(serialized.includes(expanded), false);
  assert.equal(serialized.includes(expandedCrlf), false);
});

test("handles Unicode code points and separates NFC from NFD text", () => {
  // 4 emoji = 4 code points (8 UTF-16 code units) -> estimateItemSize = 1
  const emoji = "😀😃😄😁";
  // "é" in NFC (1 code point) vs NFD ("e" + U+0301, 2 code points)
  const nfc = "\u00e9";
  const nfd = "e\u0301";

  const result = summarizeEstimateRepeatVariation([
    {
      id: "unicode-emoji",
      source: "synthetic:unicode",
      context: emoji,
      measuredTokens: 2,
    },
    {
      id: "unicode-emoji",
      source: "synthetic:unicode",
      context: emoji,
      measuredTokens: 5,
    },
    {
      id: "unicode-norm",
      source: "synthetic:unicode",
      context: nfc,
      measuredTokens: 1,
    },
    {
      id: "unicode-norm",
      source: "synthetic:unicode",
      context: nfd,
      measuredTokens: 2,
    },
  ]);

  assert.equal(result.groupCount, 3);
  const emojiGroup = result.groups.find((g) => g.id === "unicode-emoji");
  assert.equal(emojiGroup.estimatedTokens, 1);
  assert.deepEqual(emojiGroup.measuredRange, { min: 2, max: 5, spread: 3 });
  assert.equal(emojiGroup.estimatePosition, "below");

  const normGroups = result.groups.filter((g) => g.id === "unicode-norm");
  assert.equal(normGroups.length, 2);
  assert.notEqual(normGroups[0].textDigest, normGroups[1].textDigest);
});

test("isolates identical item and text across different sources", () => {
  const sharedText = "abcdefghijkl"; // 12 code points -> estimate 3
  const result = summarizeEstimateRepeatVariation([
    {
      id: "shared-tool",
      source: "synthetic:source-a",
      context: sharedText,
      measuredTokens: 3,
    },
    {
      id: "shared-tool",
      source: "synthetic:source-a",
      context: sharedText,
      measuredTokens: 3,
    },
    {
      id: "shared-tool",
      source: "synthetic:source-b",
      context: sharedText,
      measuredTokens: 7,
    },
    {
      id: "shared-tool",
      source: "synthetic:source-b",
      context: sharedText,
      measuredTokens: 11,
    },
  ]);

  assert.equal(result.groupCount, 2);
  assert.equal(result.varyingGroupCount, 1);

  const sourceA = result.groups.find((g) => g.source === "synthetic:source-a");
  const sourceB = result.groups.find((g) => g.source === "synthetic:source-b");

  assert.deepEqual(sourceA.measuredRange, { min: 3, max: 3, spread: 0 });
  assert.equal(sourceA.estimatePosition, "inside");

  assert.deepEqual(sourceB.measuredRange, { min: 7, max: 11, spread: 4 });
  assert.equal(sourceB.estimatePosition, "below");
  assert.equal(sourceA.textDigest, sourceB.textDigest);
});

test("keeps unmeasured groups and unknown ranges separate from measured zero", () => {
  const result = summarizeEstimateRepeatVariation([
    // Only missing measurements -> measuredRange: null, estimatePosition: "unknown"
    {
      id: "unmeasured",
      source: "synthetic:zero-vs-missing",
      context: "abcdefgh",
      measuredTokens: null,
    },
    {
      id: "unmeasured",
      source: "synthetic:zero-vs-missing",
      context: "abcdefgh",
      measuredTokens: undefined,
    },
    // Empty text with measured zero -> measuredRange {0, 0, 0}, estimate 0 -> inside
    {
      id: "measured-zero-empty",
      source: "synthetic:zero-vs-missing",
      context: "",
      measuredTokens: -0,
    },
    // Non-empty text with measured zero and one missing -> range {0, 0, 0}, estimate 1 -> above
    {
      id: "measured-zero-nonempty",
      source: "synthetic:zero-vs-missing",
      context: "abcd",
      measuredTokens: 0,
    },
    {
      id: "measured-zero-nonempty",
      source: "synthetic:zero-vs-missing",
      context: "abcd",
      measuredTokens: null,
    },
  ]);

  assert.equal(result.groupCount, 3);
  assert.equal(result.unmeasuredGroupCount, 1);
  assert.equal(result.varyingGroupCount, 0);

  const byId = new Map(result.groups.map((g) => [g.id, g]));

  const unmeasured = byId.get("unmeasured");
  assert.equal(unmeasured.knownCount, 0);
  assert.equal(unmeasured.missingCount, 2);
  assert.equal(unmeasured.measuredRange, null);
  assert.equal(unmeasured.estimatePosition, "unknown");

  const zeroEmpty = byId.get("measured-zero-empty");
  assert.equal(zeroEmpty.knownCount, 1);
  assert.equal(zeroEmpty.missingCount, 0);
  assert.equal(zeroEmpty.estimatedTokens, 0);
  assert.deepEqual(zeroEmpty.measuredRange, { min: 0, max: 0, spread: 0 });
  assert.equal(Object.is(zeroEmpty.measuredRange.min, 0), true);
  assert.equal(Object.is(zeroEmpty.measuredRange.max, 0), true);
  assert.equal(Object.is(zeroEmpty.measuredRange.spread, 0), true);
  assert.equal(zeroEmpty.estimatePosition, "inside");

  const zeroNonEmpty = byId.get("measured-zero-nonempty");
  assert.equal(zeroNonEmpty.knownCount, 1);
  assert.equal(zeroNonEmpty.missingCount, 1);
  assert.equal(zeroNonEmpty.estimatedTokens, 1);
  assert.deepEqual(zeroNonEmpty.measuredRange, { min: 0, max: 0, spread: 0 });
  assert.equal(zeroNonEmpty.estimatePosition, "above");
});

test("omits delivered text from serialized output and error messages", () => {
  const sentinel = "SENTINEL_DELIVERED_TEXT_SHOULD_NOT_APPEAR";

  const ok = summarizeEstimateRepeatVariation([
    {
      id: "privacy-check",
      source: "synthetic:privacy",
      context: sentinel,
      measuredTokens: 10,
    },
  ]);

  assert.equal(JSON.stringify(ok).includes(sentinel), false);
  assert.equal(
    "context" in ok.groups[0],
    false,
    "group must not expose context",
  );

  assert.throws(
    () =>
      summarizeEstimateRepeatVariation([
        {
          id: "invalid-measurement",
          source: "synthetic:privacy",
          context: sentinel,
          measuredTokens: -1,
        },
      ]),
    (error) => {
      assert.equal(error instanceof RangeError, true);
      assert.equal(error.message.includes(sentinel), false);
      return true;
    },
  );

  assert.throws(() => summarizeEstimateRepeatVariation(null), TypeError);
});
