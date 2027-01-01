import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function isHighSurrogate(codeUnit) {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit) {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function findItem(usage, predicate) {
  const item = usage.items.find(predicate);
  assert.ok(item, "expected item to be present in usage estimate");
  return item;
}

test("resident snapshot and final estimate match at every UTF-16 boundary around supplementary characters", () => {
  const samples = [
    { label: "pair-ending-on-4", text: "abc😀def" },
    { label: "pair-starting-after-4", text: "abcd😀efg" },
    { label: "adjacent-pairs-across-4", text: "ab😀🚀efgh" },
    { label: "non-emoji-supplementary-near-4", text: "123𐐷4567" },
  ];

  let splitSurrogatePairsChecked = 0;

  for (const sample of samples) {
    const full = sample.text;
    const expectedFull = estimateItemSize(full);

    for (let split = 1; split < full.length; split += 1) {
      const prefix = full.slice(0, split);
      const suffix = full.slice(split);
      const expectedPrefix = estimateItemSize(prefix);
      const cutsPair =
        isHighSurrogate(full.charCodeAt(split - 1)) &&
        isLowSurrogate(full.charCodeAt(split));
      if (cutsPair) splitSurrogatePairsChecked += 1;

      const interleavedText = "zz😀ww";
      const expectedInterleaved = estimateItemSize(interleavedText);

      const events = [
        {
          kind: "skill",
          name: "primary",
          event: "instructions-read",
          part: "part-a",
          text: prefix,
          textMode: "additional",
          resident: true,
        },
      ];

      // Check resident snapshot before interleaving or appending the remainder.
      const atResident = contextUsage({ events });
      assert.equal(atResident.basis, "estimated", `${sample.label}@${split}`);
      const primaryAtResident = findItem(
        atResident,
        (item) => item.kind === "skill" && item.name === "primary",
      );
      assert.equal(
        primaryAtResident.tokens,
        expectedPrefix,
        `${sample.label}@${split} prefix tokens`,
      );
      assert.equal(primaryAtResident.resident, true);
      assert.equal(
        primaryAtResident.residentTokens,
        expectedPrefix,
        `${sample.label}@${split} prefix residentTokens`,
      );

      // Interleave another item carrying its own supplementary character.
      events.push({
        kind: "skill",
        name: "other",
        event: "instructions-read",
        part: "part-a",
        text: interleavedText,
        textMode: "additional",
        resident: true,
      });

      // Repeat the first portion observation without changing resident status.
      events.push({
        kind: "skill",
        name: "primary",
        event: "instructions-read",
        part: "part-a",
        text: prefix,
        textMode: "additional",
      });

      // Append the remainder under a distinct part identity.
      events.push({
        kind: "skill",
        name: "primary",
        event: "instructions-read",
        part: "part-b",
        text: suffix,
        textMode: "additional",
      });

      const afterAppend = contextUsage({ events });
      assert.equal(afterAppend.basis, "estimated");
      const primaryAfterAppend = findItem(
        afterAppend,
        (item) => item.kind === "skill" && item.name === "primary",
      );
      assert.equal(
        primaryAfterAppend.tokens,
        expectedFull,
        `${sample.label}@${split} complete tokens (cutsPair=${cutsPair})`,
      );
      assert.equal(primaryAfterAppend.resident, true);
      assert.equal(
        primaryAfterAppend.residentTokens,
        expectedPrefix,
        `${sample.label}@${split} resident snapshot preserved`,
      );

      // Repeat the remainder observation to confirm idempotent accounting.
      events.push({
        kind: "skill",
        name: "primary",
        event: "instructions-read",
        part: "part-b",
        text: suffix,
        textMode: "additional",
      });

      const afterRepeat = contextUsage({ events });
      assert.equal(afterRepeat.basis, "estimated");
      const primaryAfterRepeat = findItem(
        afterRepeat,
        (item) => item.kind === "skill" && item.name === "primary",
      );
      assert.equal(primaryAfterRepeat.tokens, expectedFull);
      assert.equal(primaryAfterRepeat.residentTokens, expectedPrefix);

      // Clear the resident marker and confirm current size stays intact.
      events.push({
        kind: "skill",
        name: "primary",
        event: "instructions-read",
        resident: false,
      });

      const afterClear = contextUsage({ events });
      assert.equal(afterClear.basis, "estimated");
      const primaryAfterClear = findItem(
        afterClear,
        (item) => item.kind === "skill" && item.name === "primary",
      );
      assert.equal(primaryAfterClear.resident, false);
      assert.equal("residentTokens" in primaryAfterClear, false);
      assert.equal(primaryAfterClear.tokens, expectedFull);

      const otherAfterClear = findItem(
        afterClear,
        (item) => item.kind === "skill" && item.name === "other",
      );
      assert.equal(otherAfterClear.tokens, expectedInterleaved);
      assert.equal(otherAfterClear.resident, true);
      assert.equal(otherAfterClear.residentTokens, expectedInterleaved);
    }
  }

  assert.ok(
    splitSurrogatePairsChecked >= 5,
    "expected multiple UTF-16 boundaries strictly inside surrogate pairs",
  );
});

test("replacement snapshot resets resident and current estimates after a split character", () => {
  const firstFragment = "abc\ud83d";
  const secondFragment = "\ude00def";
  const combined = firstFragment + secondFragment;
  const replacement = "xy😀zw";

  const events = [
    {
      kind: "skill",
      name: "replaceable",
      event: "instructions-read",
      part: "head",
      text: firstFragment,
      textMode: "additional",
      resident: true,
    },
    {
      kind: "skill",
      name: "bystander",
      event: "loaded",
      text: "m🚀n",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "replaceable",
      event: "instructions-read",
      part: "tail",
      text: secondFragment,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "replaceable",
      event: "instructions-read",
      part: "head",
      text: firstFragment,
      textMode: "additional",
    },
  ];

  const beforeReplacement = contextUsage({ events });
  assert.equal(beforeReplacement.basis, "estimated");
  const itemBefore = findItem(
    beforeReplacement,
    (item) => item.kind === "skill" && item.name === "replaceable",
  );
  assert.equal(itemBefore.tokens, estimateItemSize(combined));
  assert.equal(itemBefore.residentTokens, estimateItemSize(firstFragment));

  events.push({
    kind: "skill",
    name: "replaceable",
    event: "instructions-read",
    text: replacement,
    textMode: "current",
    resident: true,
  });

  const afterReplacement = contextUsage({ events });
  assert.equal(afterReplacement.basis, "estimated");
  const itemAfter = findItem(
    afterReplacement,
    (item) => item.kind === "skill" && item.name === "replaceable",
  );
  assert.equal(itemAfter.tokens, estimateItemSize(replacement));
  assert.equal(itemAfter.resident, true);
  assert.equal(itemAfter.residentTokens, estimateItemSize(replacement));
  assert.equal(itemAfter.inContext, true);

  events.push({
    kind: "skill",
    name: "replaceable",
    event: "instructions-read",
    resident: false,
  });

  const afterClear = contextUsage({ events });
  assert.equal(afterClear.basis, "estimated");
  const itemCleared = findItem(
    afterClear,
    (item) => item.kind === "skill" && item.name === "replaceable",
  );
  assert.equal(itemCleared.resident, false);
  assert.equal("residentTokens" in itemCleared, false);
  assert.equal(itemCleared.tokens, estimateItemSize(replacement));
});

test("code-mode tool definition arriving late across a split character preserves estimates", () => {
  const firstFragment = "abc\ud83d";
  const secondFragment = "\ude00def";
  const combined = firstFragment + secondFragment;
  const replacementDef = "qrs😀tuv";

  const events = [
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "called",
      codeMode: true,
      part: "lookup-part",
      text: firstFragment,
      textMode: "additional",
      resident: true,
    },
  ];

  const atFirstSnapshot = contextUsage({ events });
  assert.equal(atFirstSnapshot.basis, "estimated");
  const toolInitial = findItem(
    atFirstSnapshot,
    (item) => item.kind === "tool" && item.name === "lookup",
  );
  assert.equal(toolInitial.definitionInContext, false);
  assert.equal(toolInitial.resident, true);
  assert.equal(toolInitial.tokens, estimateItemSize(firstFragment));
  assert.equal(toolInitial.residentTokens, estimateItemSize(firstFragment));

  // Interleave another item and repeat the initial fragment observation.
  events.push(
    {
      kind: "skill",
      name: "interleaved",
      event: "instructions-read",
      part: "notes",
      text: "p😀q",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "called",
      part: "lookup-part",
      text: firstFragment,
      textMode: "additional",
    },
  );

  // Late tool definition completes the split supplementary character.
  events.push({
    kind: "tool",
    serverId: "srv",
    name: "lookup",
    event: "definition-shown",
    part: "definition-part",
    text: secondFragment,
    textMode: "additional",
  });

  const afterLateDef = contextUsage({ events });
  assert.equal(afterLateDef.basis, "estimated");
  const toolAfterDef = findItem(
    afterLateDef,
    (item) => item.kind === "tool" && item.name === "lookup",
  );
  assert.equal(toolAfterDef.definitionInContext, true);
  assert.equal(toolAfterDef.inContext, true);
  assert.equal(toolAfterDef.resident, true);
  assert.equal(toolAfterDef.residentTokens, estimateItemSize(firstFragment));
  assert.equal(toolAfterDef.tokens, estimateItemSize(combined));

  // Repeating the definition fragment does not inflate the estimate.
  events.push({
    kind: "tool",
    serverId: "srv",
    name: "lookup",
    event: "definition-shown",
    part: "definition-part",
    text: secondFragment,
    textMode: "additional",
  });

  const afterRepeatDef = contextUsage({ events });
  const toolAfterRepeat = findItem(
    afterRepeatDef,
    (item) => item.kind === "tool" && item.name === "lookup",
  );
  assert.equal(toolAfterRepeat.tokens, estimateItemSize(combined));
  assert.equal(toolAfterRepeat.residentTokens, estimateItemSize(firstFragment));

  // Replacement snapshot updates both current and resident estimates.
  events.push({
    kind: "tool",
    serverId: "srv",
    name: "lookup",
    event: "definition-shown",
    text: replacementDef,
    textMode: "current",
    resident: true,
  });

  const afterReplacement = contextUsage({ events });
  assert.equal(afterReplacement.basis, "estimated");
  const toolReplaced = findItem(
    afterReplacement,
    (item) => item.kind === "tool" && item.name === "lookup",
  );
  assert.equal(toolReplaced.definitionInContext, true);
  assert.equal(toolReplaced.tokens, estimateItemSize(replacementDef));
  assert.equal(toolReplaced.resident, true);
  assert.equal(toolReplaced.residentTokens, estimateItemSize(replacementDef));

  // Clearing the resident marker keeps current size and definition state intact.
  events.push({
    kind: "tool",
    serverId: "srv",
    name: "lookup",
    event: "definition-shown",
    resident: false,
  });

  const afterClear = contextUsage({ events });
  assert.equal(afterClear.basis, "estimated");
  const toolCleared = findItem(
    afterClear,
    (item) => item.kind === "tool" && item.name === "lookup",
  );
  assert.equal(toolCleared.resident, false);
  assert.equal("residentTokens" in toolCleared, false);
  assert.equal(toolCleared.tokens, estimateItemSize(replacementDef));
  assert.equal(toolCleared.definitionInContext, true);
});
