import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function itemKey(item) {
  return item.kind === "skill"
    ? `skill:${item.name}`
    : `tool:${item.serverId}:${item.name}`;
}

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function estimateTokens(codePoints) {
  return Math.ceil(codePoints / 4);
}

function charactersUntilNextToken(codePoints) {
  return 4 * Math.ceil(codePoints / 4) - codePoints + 1;
}

function appendVisibleText(entry, text) {
  if (entry.visibleText.length > 0 && text.length > 0) {
    const last = entry.visibleText.charCodeAt(entry.visibleText.length - 1);
    const first = text.charCodeAt(0);
    if (
      last >= 0xd800 &&
      last <= 0xdbff &&
      first >= 0xdc00 &&
      first <= 0xdfff
    ) {
      entry.visibleText += text;
      return;
    }
  }
  entry.visibleText += text;
}

/**
 * Small independent ledger tracking each item's delivered visible text,
 * code points, represented fragments, named parts, and resident snapshot.
 */
function createLedger() {
  const entries = new Map();

  function apply(event) {
    const key = itemKey(event);
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = {
        key,
        kind: event.kind,
        ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
        name: event.name,
        visibleText: "",
        represented: new Set(),
        parts: new Map(),
        residentCodePoints: undefined,
        currentText: undefined,
        currentOnly: false,
      };
      entries.set(key, entry);
    }

    const beforeTokens = estimateTokens(countCodePoints(entry.visibleText));
    let contentEffect = "none";

    if (event.text !== undefined) {
      const text = event.text;
      if (event.textMode === "current") {
        contentEffect = "replaced";
        const previous = entry.currentText;
        if (
          entry.currentOnly &&
          previous !== undefined &&
          text.length >= previous.length &&
          text.startsWith(previous)
        ) {
          if (text.length > previous.length) {
            appendVisibleText(entry, text.slice(previous.length));
            entry.represented.add(text);
            entry.currentText = text;
          }
        } else {
          entry.visibleText = text;
          entry.represented = new Set(
            [...entry.represented].filter((fragment) =>
              text.includes(fragment),
            ),
          );
          for (const [part, fragments] of entry.parts) {
            const retained = new Set(
              [...fragments].filter((fragment) => text.includes(fragment)),
            );
            if (retained.size === 0) entry.parts.delete(part);
            else entry.parts.set(part, retained);
          }
          entry.represented.add(text);
          entry.currentText = text;
          entry.currentOnly = true;
        }
      } else if (event.part !== undefined) {
        let fragments = entry.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          entry.parts.set(event.part, fragments);
        }
        if (!fragments.has(text)) {
          contentEffect = "added";
          appendVisibleText(entry, text);
          fragments.add(text);
          entry.represented.add(text);
          entry.currentOnly = false;
        } else {
          contentEffect = "repeated";
        }
      } else if (!entry.represented.has(text)) {
        contentEffect = "added";
        appendVisibleText(entry, text);
        entry.represented.add(text);
        entry.currentOnly = false;
      } else {
        contentEffect = "repeated";
      }
    }

    const codePoints = countCodePoints(entry.visibleText);
    if (event.resident === true) entry.residentCodePoints = codePoints;
    else if (event.resident === false) entry.residentCodePoints = undefined;

    const afterTokens = estimateTokens(codePoints);
    return {
      key,
      beforeTokens,
      afterTokens,
      tokenDelta: afterTokens - beforeTokens,
      contentEffect,
      estimatedCodePoints: codePoints,
      estimatedTokens: afterTokens,
      estimatedCharactersUntilNextToken: charactersUntilNextToken(codePoints),
      residentEstimatedCodePoints: entry.residentCodePoints,
      residentEstimatedTokens:
        entry.residentCodePoints === undefined
          ? undefined
          : estimateTokens(entry.residentCodePoints),
    };
  }

  function contextItems() {
    return [...entries.values()].map((entry) => ({
      id: entry.key,
      context: entry.visibleText,
    }));
  }

  function get(key) {
    return entries.get(key);
  }

  return { apply, contextItems, get };
}

test("two skill parts matching a single part of another skill align across interleaved traces, checkpoints, and an independent ledger", () => {
  // Two parts of skill "guide" concatenate to the exact text of one part of
  // skill "guide-single". Each part rounds up to 1 token on its own (1 + 1 = 2),
  // whereas the combined 4 code points round to 1 token (ceil(4/4) = 1).
  // UTF-16 code-unit length (6) would also disagree (ceil(6/4) = 2).
  const partHead = "A😀"; // 2 code points, 3 UTF-16 units
  const partTail = "B🚀"; // 2 code points, 3 UTF-16 units
  const combined = partHead + partTail; // 4 code points, 6 UTF-16 units

  // Replacement values that share the same estimated token count (2) while
  // changing the rounding remainder (4 -> 1 characters until next token).
  const fiveCodePoints = combined + "!"; // 5 code points -> ceil(5/4) = 2
  const eightCodePoints = combined + "!X𐐷Y"; // 8 code points -> ceil(8/4) = 2
  const finalVisibleText = eightCodePoints + "Z"; // 9 code points -> ceil(9/4) = 3

  // Tool sharing the display name "guide"; its definition arrives later.
  const toolDefinition = "def:fn(😀)"; // 10 code points -> ceil(10/4) = 3

  assert.equal(countCodePoints(combined), 4);
  assert.equal(estimateTokens(countCodePoints(combined)), 1);
  assert.equal(
    estimateTokens(countCodePoints(partHead)) +
      estimateTokens(countCodePoints(partTail)),
    2,
  );
  assert.notEqual(
    Math.ceil(combined.length / 4),
    estimateTokens(countCodePoints(combined)),
  );
  assert.equal(estimateTokens(countCodePoints(fiveCodePoints)), 2);
  assert.equal(estimateTokens(countCodePoints(eightCodePoints)), 2);
  assert.notEqual(
    charactersUntilNextToken(countCodePoints(fiveCodePoints)),
    charactersUntilNextToken(countCodePoints(eightCodePoints)),
  );

  const events = [
    // 0: skill "guide" reads first half.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "head.md",
      text: partHead,
      textMode: "additional",
    },
    // 1: tool "guide" (same display name) called in code mode without definition.
    {
      kind: "tool",
      serverId: "docs",
      name: "guide",
      event: "called",
      codeMode: true,
    },
    // 2: skill "guide" reads an empty part.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "empty.md",
      text: "",
      textMode: "additional",
    },
    // 3: skill "guide-single" reads the combined text in a single part.
    {
      kind: "skill",
      name: "guide-single",
      event: "instructions-read",
      part: "body.md",
      text: combined,
      textMode: "additional",
      resident: true,
    },
    // 4: skill "guide" rereads first half (repeated, no token change).
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "head.md",
      text: partHead,
      textMode: "additional",
    },
    // 5: skill "guide" reads second half -> matches "guide-single" visible text.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "tail.md",
      text: partTail,
      textMode: "additional",
      resident: true,
    },
    // 6: skill "guide" rereads the empty part.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "empty.md",
      text: "",
      textMode: "additional",
    },
    // 7: skill "guide" grows to 5 code points (2 tokens, 4 chars until next).
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "note.md",
      text: "!",
      textMode: "additional",
    },
    // 8: current replacement changes remainder (5 -> 8 code points) without
    //    changing the current token estimate (2 -> 2).
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: eightCodePoints,
      textMode: "current",
    },
    // 9: tool "guide" definition arrives later; stays isolated from skill "guide".
    {
      kind: "tool",
      serverId: "docs",
      name: "guide",
      event: "definition-shown",
      text: toolDefinition,
      resident: true,
    },
    // 10: skill "guide-single" gets a current replacement to 5 code points
    //     while "guide" is already at 8 code points (same token estimate,
    //     different rounding remainders).
    {
      kind: "skill",
      name: "guide-single",
      event: "instructions-read",
      text: fiveCodePoints,
      textMode: "current",
    },
    // 11: skill "guide" grows by 1 code point (8 -> 9), crossing into 3 tokens.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "suffix.md",
      text: "Z",
      textMode: "additional",
      resident: true,
    },
    // 12: skill "guide-single" replaces with finalVisibleText (9 code points)
    //     so both skills end with identical visible text.
    {
      kind: "skill",
      name: "guide-single",
      event: "instructions-read",
      text: finalVisibleText,
      textMode: "current",
      resident: true,
    },
    // 13: reread of empty part on "guide" after current replacement stays repeated.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "empty.md",
      text: "",
      textMode: "additional",
    },
  ];

  const ledger = createLedger();
  let sawMatchingMidpoint = false;
  let sawRemainderOnlyReplacement = false;
  let sawSameTokenDifferentRemainder = false;

  for (let step = 0; step < events.length; step += 1) {
    const prefix = events.slice(0, step + 1);
    const event = events[step];
    const expected = ledger.apply(event);

    const usage = contextUsage({ events: prefix, trace: true });
    const accounting = accountUsageText(prefix);

    assert.equal(usage.basis, "estimated");
    assert.equal(accounting.basis, "estimated");
    assert.equal(usage.eventTrace.length, step + 1);
    assert.equal(accounting.checkpoints.length, step + 1);

    const trace = usage.eventTrace[step];
    const checkpoint = accounting.checkpoints[step];

    assert.equal(trace.position, step);
    assert.equal(trace.kind, event.kind);
    assert.equal(trace.name, event.name);
    assert.equal(trace.event, event.event);
    assert.equal(trace.beforeTokens, expected.beforeTokens);
    assert.equal(trace.afterTokens, expected.afterTokens);
    assert.equal(trace.tokenDelta, expected.tokenDelta);
    assert.equal(trace.contentEffect, expected.contentEffect);
    if (event.kind === "tool") {
      assert.equal(trace.serverId, event.serverId);
      assert.equal(checkpoint.serverId, event.serverId);
    }

    assert.equal(checkpoint.position, step);
    assert.equal(checkpoint.kind, event.kind);
    assert.equal(checkpoint.name, event.name);
    assert.equal(checkpoint.event, event.event);
    assert.equal(checkpoint.estimatedCodePoints, expected.estimatedCodePoints);
    assert.equal(checkpoint.estimatedTokens, expected.estimatedTokens);
    assert.equal(
      checkpoint.estimatedCharactersUntilNextToken,
      expected.estimatedCharactersUntilNextToken,
    );
    assert.equal(
      checkpoint.residentEstimatedCodePoints,
      expected.residentEstimatedCodePoints,
    );
    assert.equal(
      checkpoint.residentEstimatedTokens,
      expected.residentEstimatedTokens,
    );

    const usageTotal = usage.items.reduce((sum, item) => sum + item.tokens, 0);
    assert.equal(
      usageTotal,
      estimateItemsSize(ledger.contextItems()),
      `step ${step}: estimateItemsSize matches contextUsage total`,
    );

    // Check key behavioral milestones along the interleaved trace.
    if (step === 1) {
      const tool = usage.items.find(
        (item) => itemKey(item) === "tool:docs:guide",
      );
      assert.equal(tool.definitionInContext, false);
      assert.equal(tool.inContext, false);
      assert.equal(tool.tokens, 0);
    }
    if (step === 5) {
      assert.equal(
        ledger.get("skill:guide").visibleText,
        ledger.get("skill:guide-single").visibleText,
      );
      assert.equal(trace.afterTokens, 1);
      sawMatchingMidpoint = true;
    }
    if (step === 8) {
      assert.equal(trace.contentEffect, "replaced");
      assert.equal(trace.beforeTokens, 2);
      assert.equal(trace.afterTokens, 2);
      assert.equal(trace.tokenDelta, 0);
      assert.equal(checkpoint.estimatedCodePoints, 8);
      assert.equal(checkpoint.estimatedCharactersUntilNextToken, 1);
      sawRemainderOnlyReplacement = true;
    }
    if (step === 10) {
      const guideCheckpoints = accounting.checkpoints.filter(
        (cp) => cp.kind === "skill" && cp.name === "guide",
      );
      const lastGuide = guideCheckpoints[guideCheckpoints.length - 1];
      assert.equal(lastGuide.estimatedTokens, checkpoint.estimatedTokens);
      assert.notEqual(
        lastGuide.estimatedCharactersUntilNextToken,
        checkpoint.estimatedCharactersUntilNextToken,
      );
      sawSameTokenDifferentRemainder = true;
    }
    if (step === 13) {
      assert.equal(trace.contentEffect, "repeated");
      assert.equal(trace.tokenDelta, 0);
    }
  }

  assert.equal(sawMatchingMidpoint, true);
  assert.equal(sawRemainderOnlyReplacement, true);
  assert.equal(sawSameTokenDifferentRemainder, true);

  // Final state: both skills hold identical visible text, and the tool with the
  // same display name holds its own definition separately.
  assert.equal(ledger.get("skill:guide").visibleText, finalVisibleText);
  assert.equal(ledger.get("skill:guide-single").visibleText, finalVisibleText);
  assert.equal(ledger.get("tool:docs:guide").visibleText, toolDefinition);

  const finalUsage = contextUsage({ events, trace: true });
  const finalByKey = new Map(
    finalUsage.items.map((item) => [itemKey(item), item]),
  );
  assert.equal(finalByKey.get("skill:guide").tokens, 3);
  assert.equal(finalByKey.get("skill:guide").residentTokens, 3);
  assert.equal(finalByKey.get("skill:guide-single").tokens, 3);
  assert.equal(finalByKey.get("skill:guide-single").residentTokens, 3);
  assert.equal(finalByKey.get("tool:docs:guide").tokens, 3);
  assert.equal(finalByKey.get("tool:docs:guide").residentTokens, 3);
  assert.equal(finalByKey.get("tool:docs:guide").definitionInContext, true);
  assert.equal(finalByKey.get("tool:docs:guide").inContext, true);
  assert.equal(estimateItemsSize(ledger.contextItems()), 9);
});

test("empty current replacement clears tool definition presence and resets rounding remainder", () => {
  const events = [
    {
      kind: "tool",
      serverId: "docs",
      name: "guide",
      event: "definition-shown",
      text: "abcdef", // 6 code points -> 2 tokens, 3 chars until next
      resident: true,
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "guide",
      event: "definition-shown",
      text: "",
      textMode: "current",
      resident: false,
    },
  ];

  const ledger = createLedger();
  for (const event of events) ledger.apply(event);

  const usage = contextUsage({ events, trace: true });
  const accounting = accountUsageText(events);

  assert.equal(usage.items[0].tokens, 0);
  assert.equal(usage.items[0].inContext, false);
  assert.equal(usage.items[0].definitionInContext, false);
  assert.equal("residentTokens" in usage.items[0], false);

  assert.equal(usage.eventTrace[1].contentEffect, "replaced");
  assert.equal(usage.eventTrace[1].beforeTokens, 2);
  assert.equal(usage.eventTrace[1].afterTokens, 0);
  assert.equal(usage.eventTrace[1].tokenDelta, -2);

  assert.equal(accounting.checkpoints[1].estimatedCodePoints, 0);
  assert.equal(accounting.checkpoints[1].estimatedTokens, 0);
  assert.equal(accounting.checkpoints[1].estimatedCharactersUntilNextToken, 1);
  assert.equal(
    accounting.checkpoints[1].residentEstimatedCodePoints,
    undefined,
  );
  assert.equal(accounting.checkpoints[1].residentEstimatedTokens, undefined);
  assert.equal(estimateItemsSize(ledger.contextItems()), 0);
});

test("reported usage stays unchanged by interleaved fragment events and emits an empty trace", () => {
  const reported = [
    {
      kind: "skill",
      name: "guide",
      tokens: 7,
      loaded: true,
      resident: true,
      residentTokens: 5,
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "guide",
      tokens: 2,
      loaded: false,
      resident: false,
      inContext: false,
      definitionInContext: false,
    },
  ];
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "head.md",
      text: "A😀",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "tail.md",
      text: "B🚀",
    },
  ];

  const result = contextUsage({ reported, events, trace: true });
  assert.equal(result.basis, "reported");
  assert.deepEqual(result.items, reported);
  assert.deepEqual(result.eventTrace, []);

  result.items[0].tokens = 999;
  assert.equal(reported[0].tokens, 7);
});
