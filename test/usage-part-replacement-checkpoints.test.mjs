import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function codePointCount(text) {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function estimateTokens(codePoints) {
  return Math.ceil(codePoints / 4);
}

function charactersUntilNextToken(codePoints) {
  const current = estimateTokens(codePoints);
  let delta = 1;
  while (estimateTokens(codePoints + delta) <= current) {
    delta += 1;
  }
  return delta;
}

function itemKey(item) {
  return item.kind === "tool"
    ? `tool:${item.serverId}:${item.name}`
    : `skill:${item.name}`;
}

/**
 * Independent small ledger tracking the actual text represented per item,
 * its retained fragment/part sets, resident snapshot, and per-event effect.
 */
function replayLedger(events) {
  const items = new Map();
  const entries = [];

  for (const [position, event] of events.entries()) {
    const key = itemKey(event);
    let item = items.get(key);
    if (item === undefined) {
      item = {
        text: "",
        represented: new Set(),
        parts: new Map(),
        residentCodePoints: undefined,
      };
      items.set(key, item);
    }

    const beforeCodePoints = codePointCount(item.text);
    const beforeTokens = estimateTokens(beforeCodePoints);
    let contentEffect = "none";

    if (event.text !== undefined) {
      if (event.textMode === "current") {
        contentEffect = "replaced";
        item.text = event.text;
        item.represented = new Set(
          [...item.represented].filter((fragment) =>
            event.text.includes(fragment),
          ),
        );
        for (const [part, fragments] of item.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => event.text.includes(fragment)),
          );
          if (retained.size === 0) item.parts.delete(part);
          else item.parts.set(part, retained);
        }
        item.represented.add(event.text);
      } else if (event.part !== undefined) {
        let fragments = item.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          item.parts.set(event.part, fragments);
        }
        if (!fragments.has(event.text)) {
          contentEffect = "added";
          item.text += event.text;
          fragments.add(event.text);
          item.represented.add(event.text);
        } else {
          contentEffect = "repeated";
        }
      } else if (!item.represented.has(event.text)) {
        contentEffect = "added";
        item.text += event.text;
        item.represented.add(event.text);
      } else {
        contentEffect = "repeated";
      }
    }

    const codePoints = codePointCount(item.text);
    const tokens = estimateTokens(codePoints);
    if (event.resident === true) item.residentCodePoints = codePoints;
    else if (event.resident === false) item.residentCodePoints = undefined;

    entries.push({
      position,
      key,
      kind: event.kind,
      ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
      name: event.name,
      event: event.event,
      text: item.text,
      codePoints,
      tokens,
      charactersUntilNextToken: charactersUntilNextToken(codePoints),
      beforeTokens,
      afterTokens: tokens,
      tokenDelta: tokens - beforeTokens,
      contentEffect,
      residentCodePoints: item.residentCodePoints,
      residentTokens:
        item.residentCodePoints === undefined
          ? undefined
          : estimateTokens(item.residentCodePoints),
    });
  }

  return entries;
}

function assertPrefixesAgree(events, label) {
  const snapshot = structuredClone(events);
  const fullLedger = replayLedger(events);

  for (let end = 1; end <= events.length; end += 1) {
    const prefix = events.slice(0, end);
    const accounting = accountUsageText(prefix);
    const usage = contextUsage({ events: prefix, trace: true });

    assert.equal(accounting.basis, "estimated", `${label} prefix ${end} basis`);
    assert.equal(
      usage.basis,
      "estimated",
      `${label} prefix ${end} usage basis`,
    );
    assert.equal(accounting.checkpoints.length, end);
    assert.equal(usage.eventTrace.length, end);

    const lastByKey = new Map();
    for (let i = 0; i < end; i += 1) {
      const expected = fullLedger[i];
      const checkpoint = accounting.checkpoints[i];
      const trace = usage.eventTrace[i];
      const ctx = `${label} prefix ${end} step ${i} (${expected.key})`;

      assert.equal(checkpoint.position, expected.position, ctx);
      assert.equal(checkpoint.kind, expected.kind, ctx);
      assert.equal(checkpoint.serverId, expected.serverId, ctx);
      assert.equal(checkpoint.name, expected.name, ctx);
      assert.equal(checkpoint.event, expected.event, ctx);
      assert.equal(checkpoint.estimatedCodePoints, expected.codePoints, ctx);
      assert.equal(checkpoint.estimatedTokens, expected.tokens, ctx);
      assert.equal(
        checkpoint.estimatedCharactersUntilNextToken,
        expected.charactersUntilNextToken,
        ctx,
      );
      assert.equal(
        checkpoint.residentEstimatedCodePoints,
        expected.residentCodePoints,
        ctx,
      );
      assert.equal(
        checkpoint.residentEstimatedTokens,
        expected.residentTokens,
        ctx,
      );

      assert.equal(trace.position, expected.position, ctx);
      assert.equal(trace.kind, expected.kind, ctx);
      assert.equal(trace.serverId, expected.serverId, ctx);
      assert.equal(trace.name, expected.name, ctx);
      assert.equal(trace.event, expected.event, ctx);
      assert.equal(trace.beforeTokens, expected.beforeTokens, ctx);
      assert.equal(trace.afterTokens, expected.afterTokens, ctx);
      assert.equal(trace.tokenDelta, expected.tokenDelta, ctx);
      assert.equal(trace.contentEffect, expected.contentEffect, ctx);

      assert.equal(trace.afterTokens, checkpoint.estimatedTokens, ctx);
      lastByKey.set(expected.key, expected);
    }

    assert.equal(usage.items.length, lastByKey.size, `${label} prefix ${end}`);
    for (const item of usage.items) {
      const expected = lastByKey.get(itemKey(item));
      assert.ok(expected !== undefined);
      assert.equal(item.tokens, expected.tokens);
      assert.equal(item.residentTokens, expected.residentTokens);
    }
  }

  assert.deepEqual(events, snapshot, `${label} input must not be mutated`);
  return fullLedger;
}

test("agrees across prefixes for a skill and two same-named tools with part replacement, label reuse, repeat, and new resident snapshot", () => {
  const name = "lookup";
  const skillIntro = "Intro."; // 6 cp
  const skillRulesV1 = "Rule-A1"; // 7 cp
  const skillRulesV2 = "Rule-A2!!"; // 9 cp
  const skillCurrent = "SUM:Rule-A1"; // 11 cp; retains Rule-A1, drops Intro.

  const toolAPart1 = "schema-a1"; // 9 cp
  const toolAPart2 = "examples-a"; // 10 cp
  const toolACurrent = "SNAP-A"; // 6 cp; drops both prior parts
  const toolAPart1V2 = "schema-a2-new"; // 13 cp; reuses part label "schema"

  const toolBPart1 = "schema-b1"; // 9 cp
  const toolBCurrent = "SNAP-B:schema-b1"; // 16 cp; retains schema-b1
  const toolBExtra = "notes-b"; // 7 cp

  const events = [
    // Initial named parts across skill and two same-named tools on separate servers.
    {
      kind: "skill",
      name,
      event: "loaded",
      part: "intro",
      text: skillIntro,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "definition-shown",
      part: "schema",
      text: toolAPart1,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "loaded",
      part: "schema",
      text: toolBPart1,
      resident: true,
    },
    {
      kind: "skill",
      name,
      event: "instructions-read",
      part: "rules",
      text: skillRulesV1,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "definition-shown",
      part: "examples",
      text: toolAPart2,
    },

    // Full current observations replace the named-part sequences.
    {
      kind: "skill",
      name,
      event: "instructions-read",
      text: skillCurrent,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "definition-shown",
      text: toolACurrent,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "definition-shown",
      text: toolBCurrent,
      textMode: "current",
    },

    // Re-delivering a fragment retained by replacement is deduplicated.
    {
      kind: "skill",
      name,
      event: "instructions-read",
      part: "rules",
      text: skillRulesV1,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "definition-shown",
      part: "schema",
      text: toolBPart1,
    },

    // Reuse old part labels with changed content after replacement, then repeat each delivery.
    {
      kind: "skill",
      name,
      event: "instructions-read",
      part: "rules",
      text: skillRulesV2,
    },
    {
      kind: "skill",
      name,
      event: "instructions-read",
      part: "rules",
      text: skillRulesV2,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "definition-shown",
      part: "schema",
      text: toolAPart1V2,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "definition-shown",
      part: "schema",
      text: toolAPart1V2,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "definition-shown",
      part: "notes",
      text: toolBExtra,
    },

    // Mark new resident snapshots after the changed parts and repeats.
    {
      kind: "skill",
      name,
      event: "instructions-read",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "called",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "called",
      resident: false,
    },
  ];

  const ledger = assertPrefixesAgree(events, "interleaved replacement replay");

  // Verify the represented text ledger for the key moments.
  assert.equal(ledger[5].text, skillCurrent);
  assert.equal(ledger[5].contentEffect, "replaced");
  assert.equal(ledger[5].residentCodePoints, codePointCount(skillIntro));

  // Retained fragment stays deduplicated.
  assert.equal(ledger[8].contentEffect, "repeated");
  assert.equal(ledger[8].tokenDelta, 0);
  assert.equal(ledger[9].contentEffect, "repeated");
  assert.equal(ledger[9].tokenDelta, 0);

  // Reused part label with changed content appends; immediate repeat is deduplicated.
  assert.equal(ledger[10].text, skillCurrent + skillRulesV2);
  assert.equal(ledger[10].contentEffect, "added");
  assert.equal(ledger[11].text, skillCurrent + skillRulesV2);
  assert.equal(ledger[11].contentEffect, "repeated");
  assert.equal(ledger[11].tokenDelta, 0);

  assert.equal(ledger[12].text, toolACurrent + toolAPart1V2);
  assert.equal(ledger[12].contentEffect, "added");
  assert.equal(ledger[13].text, toolACurrent + toolAPart1V2);
  assert.equal(ledger[13].contentEffect, "repeated");
  assert.equal(ledger[13].tokenDelta, 0);

  // New resident snapshots reflect the updated text without crossing item identities.
  assert.equal(
    ledger[15].residentCodePoints,
    codePointCount(skillCurrent + skillRulesV2),
  );
  assert.equal(
    ledger[16].residentCodePoints,
    codePointCount(toolACurrent + toolAPart1V2),
  );
  assert.equal(ledger[17].residentCodePoints, undefined);
  assert.equal(ledger[17].residentTokens, undefined);
  assert.equal(ledger[17].text, toolBCurrent + toolBExtra);
});

test("equal-token replacement with different distance to next token diverges on minimal append", () => {
  const initialPartA = "abcd"; // 4 cp
  const initialPartB = "efg"; // 3 cp -> total 7 cp, 2 tokens, 2 chars until next token
  const replacement = "12345"; // 5 cp -> still 2 tokens, 4 chars until next token
  const firstAppend = "xy"; // 2 cp -> crosses 2->3 tokens only for the 7-cp history
  const secondAppend = "zw"; // 2 cp -> now crosses 2->3 tokens for the 5-cp history

  const replacedEvents = [
    {
      kind: "skill",
      name: "bucket",
      event: "loaded",
      part: "a",
      text: initialPartA,
    },
    {
      kind: "skill",
      name: "bucket",
      event: "instructions-read",
      part: "b",
      text: initialPartB,
    },
    {
      kind: "skill",
      name: "bucket",
      event: "instructions-read",
      text: replacement,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "bucket",
      event: "instructions-read",
      part: "tail-1",
      text: firstAppend,
    },
    {
      kind: "skill",
      name: "bucket",
      event: "instructions-read",
      part: "tail-2",
      text: secondAppend,
    },
  ];

  const unreplacedControl = [
    {
      kind: "skill",
      name: "bucket",
      event: "loaded",
      part: "a",
      text: initialPartA,
    },
    {
      kind: "skill",
      name: "bucket",
      event: "instructions-read",
      part: "b",
      text: initialPartB,
    },
    {
      kind: "skill",
      name: "bucket",
      event: "instructions-read",
      part: "tail-1",
      text: firstAppend,
    },
  ];

  const replacedLedger = assertPrefixesAgree(
    replacedEvents,
    "equal-token replacement",
  );
  const controlLedger = assertPrefixesAgree(
    unreplacedControl,
    "unreplaced control",
  );

  // Same token count (2) before and after replacement, different distance to next token.
  assert.equal(replacedLedger[1].codePoints, 7);
  assert.equal(replacedLedger[1].tokens, 2);
  assert.equal(replacedLedger[1].charactersUntilNextToken, 2);

  assert.equal(replacedLedger[2].codePoints, 5);
  assert.equal(replacedLedger[2].tokens, 2);
  assert.equal(replacedLedger[2].charactersUntilNextToken, 4);
  assert.equal(replacedLedger[2].tokenDelta, 0);
  assert.equal(replacedLedger[2].contentEffect, "replaced");

  // Appending 2 chars exposes the hidden headroom difference.
  assert.equal(controlLedger[2].codePoints, 9);
  assert.equal(controlLedger[2].tokens, 3);
  assert.equal(controlLedger[2].tokenDelta, 1);

  assert.equal(replacedLedger[3].codePoints, 7);
  assert.equal(replacedLedger[3].tokens, 2);
  assert.equal(replacedLedger[3].tokenDelta, 0);
  assert.equal(replacedLedger[3].charactersUntilNextToken, 2);

  // Appending 2 more chars crosses the next token boundary for the replaced history.
  assert.equal(replacedLedger[4].codePoints, 9);
  assert.equal(replacedLedger[4].tokens, 3);
  assert.equal(replacedLedger[4].tokenDelta, 1);
  assert.equal(replacedLedger[4].charactersUntilNextToken, 4);
});

test("replaces surrogate-split part history cleanly and exposes shorter headroom immediately", () => {
  const high = "\ud83d";
  const low = "\ude00";
  const shortBase = "a" + high; // 2 cp -> after joining low, "a😀" = 2 cp (1 token, distance 3)
  const longerSameToken = "1234"; // 4 cp -> still 1 token, distance 1
  const oneChar = "x"; // 1 cp -> pushes 4->5 (1->2 tokens), whereas 2->3 stays 1 token

  const events = [
    {
      kind: "tool",
      serverId: "srv",
      name: "emoji",
      event: "loaded",
      part: "p",
      text: shortBase,
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "emoji",
      event: "definition-shown",
      part: "p",
      text: low,
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "emoji",
      event: "definition-shown",
      text: longerSameToken,
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "emoji",
      event: "definition-shown",
      part: "p",
      text: oneChar,
    },
  ];

  const ledger = assertPrefixesAgree(events, "surrogate replacement");
  assert.equal(ledger[1].codePoints, 2);
  assert.equal(ledger[1].tokens, 1);
  assert.equal(ledger[1].charactersUntilNextToken, 3);

  assert.equal(ledger[2].codePoints, 4);
  assert.equal(ledger[2].tokens, 1);
  assert.equal(ledger[2].charactersUntilNextToken, 1);

  assert.equal(ledger[3].codePoints, 5);
  assert.equal(ledger[3].tokens, 2);
  assert.equal(ledger[3].tokenDelta, 1);
  assert.equal(ledger[3].residentCodePoints, 4);
  assert.equal(ledger[3].residentTokens, 1);
});
