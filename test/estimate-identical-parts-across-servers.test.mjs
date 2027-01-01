import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function itemKey(item) {
  return item.kind === "tool"
    ? `tool:${item.serverId}:${item.name}`
    : `skill:${item.name}`;
}

test("traces identical tool parts across two servers and a same-named skill with independent histories", () => {
  const sharedName = "lookup";
  const sharedPart = "schema";
  const notesPart = "notes";

  // Short texts with supplementary characters (each emoji/letter is 1 code point, 2 UTF-16 units).
  const defText = "😀a"; // 2 code points, 3 UTF-16 units -> 1 token
  const replacedDef = "🚀b𐐷cd"; // 5 code points, 7 UTF-16 units -> 2 tokens
  const extraFrag = "𐍈z"; // 2 code points, 3 UTF-16 units -> 1 token alone; combined with defText = 4 cp (1 token, not 2)
  const skillSummary = "🧭s"; // 2 code points, 3 UTF-16 units -> 1 token
  const skillInstructions = "🧭s: 🎯g"; // 6 code points, 8 UTF-16 units -> 2 tokens

  assert.equal(countCodePoints(defText), 2);
  assert.equal(defText.length, 3);
  assert.equal(countCodePoints(replacedDef), 5);
  assert.equal(replacedDef.length, 7);
  assert.equal(countCodePoints(extraFrag), 2);
  assert.equal(extraFrag.length, 3);
  assert.equal(countCodePoints(skillSummary), 2);
  assert.equal(skillSummary.length, 3);
  assert.equal(countCodePoints(skillInstructions), 6);
  assert.equal(skillInstructions.length, 8);

  // Confirm synthetic rounding across items differs visibly from summing per-item estimates.
  const initialCombinedCp =
    countCodePoints(defText) +
    countCodePoints(defText) +
    countCodePoints(skillSummary);
  assert.equal(
    estimateItemSize(defText) +
      estimateItemSize(defText) +
      estimateItemSize(skillSummary),
    3,
  );
  assert.equal(Math.ceil(initialCombinedCp / 4), 2);

  // Confirm combining server-b's fragments before rounding differs from UTF-16 length and separate rounding.
  const serverBCombined = defText + extraFrag;
  assert.equal(countCodePoints(serverBCombined), 4);
  assert.equal(serverBCombined.length, 6);
  assert.equal(estimateItemSize(serverBCombined), 1);
  assert.equal(estimateItemSize(defText) + estimateItemSize(extraFrag), 2);

  const events = [
    {
      kind: "tool",
      serverId: "server-a",
      name: sharedName,
      event: "loaded",
      part: sharedPart,
      text: defText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: sharedName,
      event: "loaded",
      part: sharedPart,
      text: defText,
    },
    {
      kind: "skill",
      name: sharedName,
      event: "loaded",
      text: skillSummary,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: sharedName,
      event: "definition-shown",
      part: sharedPart,
      text: defText,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: sharedName,
      event: "definition-shown",
      part: sharedPart,
      text: replacedDef,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: sharedName,
      event: "definition-shown",
      part: sharedPart,
      text: defText,
    },
    {
      kind: "skill",
      name: sharedName,
      event: "instructions-read",
      text: skillInstructions,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: sharedName,
      event: "definition-shown",
      part: notesPart,
      text: extraFrag,
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: sharedName,
      event: "definition-shown",
      part: sharedPart,
      text: defText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: sharedName,
      event: "called",
      part: notesPart,
      text: extraFrag,
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: sharedName,
      event: "unloaded",
    },
  ];

  // Expected per-item state after each prefix (synthetic estimates only, not tokenizer counts).
  const expectedPrefixes = [
    {
      items: { "tool:server-a:lookup": [defText, true] },
      trace: {
        kind: "tool",
        serverId: "server-a",
        name: sharedName,
        event: "loaded",
        beforeTokens: 0,
        afterTokens: 1,
        tokenDelta: 1,
        contentEffect: "added",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [defText, true],
        "tool:server-b:lookup": [defText, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-b",
        name: sharedName,
        event: "loaded",
        beforeTokens: 0,
        afterTokens: 1,
        tokenDelta: 1,
        contentEffect: "added",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [defText, true],
        "tool:server-b:lookup": [defText, true],
        "skill:lookup": [skillSummary, true],
      },
      trace: {
        kind: "skill",
        name: sharedName,
        event: "loaded",
        beforeTokens: 0,
        afterTokens: 1,
        tokenDelta: 1,
        contentEffect: "added",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [defText, true],
        "tool:server-b:lookup": [defText, true],
        "skill:lookup": [skillSummary, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-a",
        name: sharedName,
        event: "definition-shown",
        beforeTokens: 1,
        afterTokens: 1,
        tokenDelta: 0,
        contentEffect: "repeated",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef, true],
        "tool:server-b:lookup": [defText, true],
        "skill:lookup": [skillSummary, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-a",
        name: sharedName,
        event: "definition-shown",
        beforeTokens: 1,
        afterTokens: 2,
        tokenDelta: 1,
        contentEffect: "replaced",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef, true],
        "tool:server-b:lookup": [defText, true],
        "skill:lookup": [skillSummary, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-b",
        name: sharedName,
        event: "definition-shown",
        beforeTokens: 1,
        afterTokens: 1,
        tokenDelta: 0,
        contentEffect: "repeated",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef, true],
        "tool:server-b:lookup": [defText, true],
        "skill:lookup": [skillInstructions, true],
      },
      trace: {
        kind: "skill",
        name: sharedName,
        event: "instructions-read",
        beforeTokens: 1,
        afterTokens: 2,
        tokenDelta: 1,
        contentEffect: "replaced",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef, true],
        "tool:server-b:lookup": [defText + extraFrag, true],
        "skill:lookup": [skillInstructions, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-b",
        name: sharedName,
        event: "definition-shown",
        beforeTokens: 1,
        afterTokens: 1,
        tokenDelta: 0,
        contentEffect: "added",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef + defText, true],
        "tool:server-b:lookup": [defText + extraFrag, true],
        "skill:lookup": [skillInstructions, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-a",
        name: sharedName,
        event: "definition-shown",
        beforeTokens: 2,
        afterTokens: 2,
        tokenDelta: 0,
        contentEffect: "added",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef + defText, true],
        "tool:server-b:lookup": [defText + extraFrag, true],
        "skill:lookup": [skillInstructions, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-b",
        name: sharedName,
        event: "called",
        beforeTokens: 1,
        afterTokens: 1,
        tokenDelta: 0,
        contentEffect: "repeated",
      },
    },
    {
      items: {
        "tool:server-a:lookup": [replacedDef + defText, false],
        "tool:server-b:lookup": [defText + extraFrag, true],
        "skill:lookup": [skillInstructions, true],
      },
      trace: {
        kind: "tool",
        serverId: "server-a",
        name: sharedName,
        event: "unloaded",
        beforeTokens: 2,
        afterTokens: 2,
        tokenDelta: 0,
        contentEffect: "none",
      },
    },
  ];

  const fullUsage = contextUsage({ events, trace: true });
  assert.equal(fullUsage.basis, "estimated");
  assert.equal(fullUsage.eventTrace?.length, events.length);

  for (let i = 0; i < events.length; i += 1) {
    const prefixUsage = contextUsage({
      events: events.slice(0, i + 1),
      trace: true,
    });
    assert.equal(prefixUsage.basis, "estimated");

    const expected = expectedPrefixes[i];
    const expectedTrace = { position: i, ...expected.trace };

    // Both prefix trace and full trace agree at each position.
    assert.deepEqual(prefixUsage.eventTrace?.[i], expectedTrace);
    assert.deepEqual(fullUsage.eventTrace?.[i], expectedTrace);

    // Compare each item's estimated tokens and loaded state against direct per-item estimateItemSize.
    const actualByKey = Object.fromEntries(
      prefixUsage.items.map((item) => [
        itemKey(item),
        [item.tokens, item.loaded],
      ]),
    );
    const expectedByKey = Object.fromEntries(
      Object.entries(expected.items).map(([key, [text, loaded]]) => [
        key,
        [estimateItemSize(text), loaded],
      ]),
    );
    assert.deepEqual(actualByKey, expectedByKey);

    // The active trace step matches the direct per-item estimate for that item.
    const activeKey = itemKey(expected.trace);
    assert.equal(
      fullUsage.eventTrace?.[i].afterTokens,
      estimateItemSize(expected.items[activeKey][0]),
    );
  }

  // Final rounding check across all three items: 2 + 1 + 2 = 5 vs Math.ceil((7 + 4 + 6) / 4) = 5;
  // check at prefix 6 (after skill expansion, before server-b additive fragment): 2 + 1 + 2 = 5 vs Math.ceil(13 / 4) = 4.
  const prefix6 = contextUsage({ events: events.slice(0, 7) });
  const prefix6Sum = prefix6.items.reduce((sum, item) => sum + item.tokens, 0);
  const prefix6Pooled = Math.ceil(
    (countCodePoints(replacedDef) +
      countCodePoints(defText) +
      countCodePoints(skillInstructions)) /
      4,
  );
  assert.equal(prefix6Sum, 5);
  assert.equal(prefix6Pooled, 4);

  // Confirm only server-a was unloaded; server-b and the skill remain loaded and retained.
  const finalByKey = new Map(
    fullUsage.items.map((item) => [itemKey(item), item]),
  );
  assert.equal(finalByKey.get("tool:server-a:lookup")?.loaded, false);
  assert.equal(finalByKey.get("tool:server-a:lookup")?.inContext, true);
  assert.equal(
    finalByKey.get("tool:server-a:lookup")?.definitionInContext,
    true,
  );
  assert.equal(finalByKey.get("tool:server-b:lookup")?.loaded, true);
  assert.equal(finalByKey.get("tool:server-b:lookup")?.inContext, true);
  assert.equal(
    finalByKey.get("tool:server-b:lookup")?.definitionInContext,
    true,
  );
  assert.equal(finalByKey.get("skill:lookup")?.loaded, true);
  assert.equal(finalByKey.get("skill:lookup")?.inContext, true);

  // Verify the original events array was not mutated.
  assert.equal(events.length, expectedPrefixes.length);
});
