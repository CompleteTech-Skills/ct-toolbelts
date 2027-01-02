import test from "node:test";
import assert from "node:assert/strict";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";
import { estimateRepeatedTextOwnership } from "../packages/core/src/estimate-repeated-text-ownership.ts";

test("two servers exposing the same description are grouped without deduplicating charged cost", () => {
  const description = "Search repository files."; // 24 code points -> 6 tokens
  const items = [
    { id: "server-a:search", context: description },
    { id: "server-b:search", context: description },
  ];

  const report = estimateRepeatedTextOwnership(items);

  assert.equal(report.basis, "estimated");
  assert.equal(report.snapshotCount, 2);
  assert.equal(report.itemCount, 2);
  assert.equal(report.replacedSnapshotCount, 0);
  assert.equal(report.replacedItemCount, 0);
  assert.deepEqual(report.replacedItemIds, []);
  assert.equal(report.uniqueBodyCount, 1);
  assert.equal(report.repeatedGroupCount, 1);
  assert.equal(report.repeatedItemCount, 2);
  assert.equal(report.estimatedTokens, estimateItemsSize(items));
  assert.equal(report.estimatedTokens, 12);
  assert.equal(report.singleCopyEstimatedTokens, 6);
  assert.equal(report.repeatedDeliveryDifferenceTokens, 6);
  assert.equal(report.roundingDifferenceTokens, 0);
  assert.deepEqual(report.repeatedGroups, [
    {
      groupId: "repeated-1",
      itemIds: ["server-a:search", "server-b:search"],
      itemCount: 2,
      codePointsPerItem: 24,
      remainder: 0,
      perItemEstimatedTokens: 6,
      actualCombinedTokens: 12,
      singleCopyEstimatedTokens: 6,
      combinedOnceRoundedTokens: 12,
      repetitionOverheadTokens: 6,
      roundingOverheadTokens: 0,
    },
  ]);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(description), false);
});

test("distinguishes replacement of a prior snapshot for one identity from delivery to another", () => {
  const shared = "abcde"; // 5 code points -> 2 tokens
  const items = [
    { id: "skill:a", context: shared },
    { id: "skill:a", context: shared },
  ];

  const report = estimateRepeatedTextOwnership(items);

  assert.equal(report.snapshotCount, 2);
  assert.equal(report.itemCount, 1);
  assert.equal(report.replacedSnapshotCount, 1);
  assert.equal(report.replacedItemCount, 1);
  assert.deepEqual(report.replacedItemIds, ["skill:a"]);
  assert.equal(report.repeatedGroupCount, 0);
  assert.equal(report.repeatedItemCount, 0);
  assert.deepEqual(report.repeatedGroups, []);
  assert.equal(report.estimatedTokens, estimateItemsSize(items));
  assert.equal(report.estimatedTokens, 2);
  assert.equal(report.singleCopyEstimatedTokens, 2);
  assert.equal(report.repeatedDeliveryDifferenceTokens, 0);
  assert.equal(report.items[0].snapshotCount, 2);
  assert.equal(report.items[0].replacedSnapshotCount, 1);
  assert.equal(report.items[0].sharedGroupId, null);
});

test("reconciles cleanly after a skill expands away from a previously shared summary", () => {
  const summary = "Check links."; // 12 code points -> 3 tokens
  const expanded = "Check links. Then inspect every broken route and report."; // 56 code points -> 14 tokens
  const items = [
    { id: "skill:alpha", context: summary },
    { id: "skill:beta", context: summary },
    { id: "skill:alpha", context: expanded },
  ];

  const report = estimateRepeatedTextOwnership(items);

  assert.equal(report.snapshotCount, 3);
  assert.equal(report.itemCount, 2);
  assert.equal(report.replacedSnapshotCount, 1);
  assert.equal(report.replacedItemCount, 1);
  assert.deepEqual(report.replacedItemIds, ["skill:alpha"]);
  assert.equal(report.uniqueBodyCount, 2);
  assert.equal(report.repeatedGroupCount, 0);
  assert.equal(report.repeatedItemCount, 0);
  assert.equal(report.estimatedTokens, estimateItemsSize(items));
  assert.equal(report.estimatedTokens, 17);
  assert.equal(report.singleCopyEstimatedTokens, 17);
  assert.equal(report.repeatedDeliveryDifferenceTokens, 0);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(summary), false);
  assert.equal(serialized.includes(expanded), false);
});

test("reconciles cleanly when one item changes away and later changes back", () => {
  const bodyA = "alpha beta"; // 10 code points -> 3 tokens
  const bodyB = "different text"; // 14 code points -> 4 tokens
  const items = [
    { id: "item:1", context: bodyA },
    { id: "item:2", context: bodyA },
    { id: "item:1", context: bodyB },
    { id: "item:1", context: bodyA },
  ];

  const report = estimateRepeatedTextOwnership(items);

  assert.equal(report.snapshotCount, 4);
  assert.equal(report.itemCount, 2);
  assert.equal(report.replacedSnapshotCount, 2);
  assert.equal(report.replacedItemCount, 1);
  assert.deepEqual(report.replacedItemIds, ["item:1"]);
  assert.equal(report.uniqueBodyCount, 1);
  assert.equal(report.repeatedGroupCount, 1);
  assert.equal(report.repeatedItemCount, 2);
  assert.equal(report.estimatedTokens, estimateItemsSize(items));
  assert.equal(report.estimatedTokens, 6);
  assert.equal(report.repeatedGroups[0].itemIds.length, 2);
  assert.equal(report.repeatedGroups[0].perItemEstimatedTokens, 3);
  assert.equal(report.repeatedGroups[0].actualCombinedTokens, 6);
  assert.equal(report.repeatedGroups[0].combinedOnceRoundedTokens, 5);
  assert.equal(report.repeatedGroups[0].roundingOverheadTokens, 1);
  assert.equal(report.items[0].snapshotCount, 3);
  assert.equal(report.items[0].replacedSnapshotCount, 2);
  assert.equal(report.items[1].snapshotCount, 1);
  assert.equal(report.items[1].replacedSnapshotCount, 0);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(bodyA), false);
  assert.equal(serialized.includes(bodyB), false);
});

test("keeps equal-looking Unicode strings with different code points separate", () => {
  // NFC "é" (1 code point) vs NFD "e" + combining acute (2 code points)
  const nfc = "aaa\u00e9"; // 4 code points -> 1 token
  const nfd = "aaae\u0301"; // 5 code points -> 2 tokens
  // ASCII space vs non-breaking space
  const asciiSpace = "a b"; // 3 code points -> 1 token
  const nbsp = "a\u00a0b"; // 3 code points -> 1 token

  const items = [
    { id: "u:nfc", context: nfc },
    { id: "u:nfd", context: nfd },
    { id: "u:space", context: asciiSpace },
    { id: "u:nbsp", context: nbsp },
  ];

  const report = estimateRepeatedTextOwnership(items);

  assert.equal(report.uniqueBodyCount, 4);
  assert.equal(report.repeatedGroupCount, 0);
  assert.equal(report.repeatedItemCount, 0);
  assert.equal(report.estimatedTokens, estimateItemsSize(items));
  assert.equal(report.estimatedTokens, 5);
  assert.equal(report.items[0].codePoints, 4);
  assert.equal(report.items[0].estimatedTokens, 1);
  assert.equal(report.items[1].codePoints, 5);
  assert.equal(report.items[1].estimatedTokens, 2);
  assert.equal(report.items[2].codePoints, 3);
  assert.equal(report.items[3].codePoints, 3);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(nfc), false);
  assert.equal(serialized.includes(nfd), false);
  assert.equal(serialized.includes(asciiSpace), false);
  assert.equal(serialized.includes(nbsp), false);
});

test("covers one-character remainders and supplementary Unicode code points", () => {
  // 1 code point each (remainder 1): 4 copies -> 4 individual tokens vs 1 combined token
  const oneChar = "x";
  const fourOnes = [
    { id: "one:1", context: oneChar },
    { id: "one:2", context: oneChar },
    { id: "one:3", context: oneChar },
    { id: "one:4", context: oneChar },
  ];

  const oneReport = estimateRepeatedTextOwnership(fourOnes);
  assert.equal(oneReport.estimatedTokens, estimateItemsSize(fourOnes));
  assert.equal(oneReport.estimatedTokens, 4);
  assert.equal(oneReport.combinedOnceRoundedTokens, 1);
  assert.equal(oneReport.roundingDifferenceTokens, 3);
  assert.deepEqual(oneReport.repeatedGroups[0], {
    groupId: "repeated-1",
    itemIds: ["one:1", "one:2", "one:3", "one:4"],
    itemCount: 4,
    codePointsPerItem: 1,
    remainder: 1,
    perItemEstimatedTokens: 1,
    actualCombinedTokens: 4,
    singleCopyEstimatedTokens: 1,
    combinedOnceRoundedTokens: 1,
    repetitionOverheadTokens: 3,
    roundingOverheadTokens: 3,
  });

  // 5 code points (4 + 1 remainder) using a supplementary emoji (2 UTF-16 units, 1 code point)
  const fiveCodePoints = "abcd\u{1f9ed}";
  const fourFives = [
    { id: "five:1", context: fiveCodePoints },
    { id: "five:2", context: fiveCodePoints },
    { id: "five:3", context: fiveCodePoints },
    { id: "five:4", context: fiveCodePoints },
  ];

  const fiveReport = estimateRepeatedTextOwnership(fourFives);
  assert.equal(fiveReport.estimatedTokens, estimateItemsSize(fourFives));
  assert.equal(fiveReport.estimatedTokens, 8);
  assert.equal(fiveReport.combinedOnceRoundedTokens, 5);
  assert.equal(fiveReport.roundingDifferenceTokens, 3);
  assert.equal(fiveReport.repeatedGroups[0].codePointsPerItem, 5);
  assert.equal(fiveReport.repeatedGroups[0].remainder, 1);
  assert.equal(fiveReport.repeatedGroups[0].perItemEstimatedTokens, 2);
  assert.equal(fiveReport.repeatedGroups[0].actualCombinedTokens, 8);
  assert.equal(fiveReport.repeatedGroups[0].combinedOnceRoundedTokens, 5);
  assert.equal(fiveReport.repeatedGroups[0].repetitionOverheadTokens, 6);
  assert.equal(fiveReport.repeatedGroups[0].roundingOverheadTokens, 3);

  const serialized = JSON.stringify(fiveReport);
  assert.equal(serialized.includes(fiveCodePoints), false);
});

test("covers empty input and multiple empty-text identities", () => {
  const emptyReport = estimateRepeatedTextOwnership([]);
  assert.deepEqual(emptyReport, {
    basis: "estimated",
    snapshotCount: 0,
    itemCount: 0,
    replacedSnapshotCount: 0,
    replacedItemCount: 0,
    replacedItemIds: [],
    uniqueBodyCount: 0,
    repeatedGroupCount: 0,
    repeatedItemCount: 0,
    totalCodePoints: 0,
    estimatedTokens: 0,
    combinedOnceRoundedTokens: 0,
    roundingDifferenceTokens: 0,
    singleCopyEstimatedTokens: 0,
    repeatedDeliveryDifferenceTokens: 0,
    items: [],
    repeatedGroups: [],
  });

  const twoEmpty = [
    { id: "empty:1", context: "" },
    { id: "empty:2", context: "" },
  ];
  const twoEmptyReport = estimateRepeatedTextOwnership(twoEmpty);
  assert.equal(twoEmptyReport.estimatedTokens, estimateItemsSize(twoEmpty));
  assert.equal(twoEmptyReport.estimatedTokens, 0);
  assert.equal(twoEmptyReport.repeatedGroupCount, 1);
  assert.equal(twoEmptyReport.repeatedGroups[0].codePointsPerItem, 0);
  assert.equal(twoEmptyReport.repeatedGroups[0].remainder, 0);
  assert.equal(twoEmptyReport.repeatedGroups[0].actualCombinedTokens, 0);
  assert.equal(twoEmptyReport.repeatedGroups[0].repetitionOverheadTokens, 0);
  assert.equal(twoEmptyReport.repeatedGroups[0].roundingOverheadTokens, 0);
});

test("rejects malformed inputs with TypeError without mutating callers data", () => {
  assert.throws(() => estimateRepeatedTextOwnership(null), TypeError);
  assert.throws(() => estimateRepeatedTextOwnership([null]), TypeError);
  assert.throws(
    () => estimateRepeatedTextOwnership([{ id: "   ", context: "abc" }]),
    TypeError,
  );
  assert.throws(
    () => estimateRepeatedTextOwnership([{ id: "ok", context: 123 }]),
    TypeError,
  );

  const items = [
    { id: "a", context: "hello" },
    { id: "b", context: "hello" },
  ];
  const before = JSON.stringify(items);
  estimateRepeatedTextOwnership(items);
  assert.equal(JSON.stringify(items), before);
});
