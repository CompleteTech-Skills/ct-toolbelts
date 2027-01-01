import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

// Synthetic test helpers only; every count below is a character-based estimate,
// not a real model token measurement or live agent observation.

function codePointCount(text) {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function itemKey(event) {
  return JSON.stringify([
    event.kind,
    event.kind === "tool" ? event.serverId : "",
    event.name,
  ]);
}

function replayAccumulated(events) {
  const state = new Map();
  const checkpoints = [];

  for (const [position, event] of events.entries()) {
    const key = itemKey(event);
    let item = state.get(key);
    if (item === undefined) {
      item = {
        kind: event.kind,
        ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
        name: event.name,
        text: "",
        represented: new Set(),
        parts: new Map(),
        loaded: false,
        inContext: false,
        codeMode: event.codeMode ?? false,
        definitionInContext: event.kind === "tool" ? false : undefined,
        resident: event.resident ?? false,
        residentCodePoints: undefined,
      };
      state.set(key, item);
    }

    const beforeTokens = Math.ceil(codePointCount(item.text) / 4);
    let contentEffect = "none";

    if (event.codeMode !== undefined) item.codeMode = event.codeMode;
    if (event.resident !== undefined) item.resident = event.resident;
    if (event.event === "loaded") {
      item.loaded = true;
      item.inContext = true;
    }
    if (event.kind === "tool") {
      if (
        event.event === "definition-shown" ||
        (event.event === "loaded" &&
          (!item.codeMode || event.text !== undefined))
      ) {
        item.definitionInContext = true;
      }
    }
    if (
      event.event === "instructions-read" ||
      event.event === "definition-shown"
    ) {
      item.inContext = true;
    }
    if (event.event === "unloaded") {
      item.loaded = false;
    }

    if (event.text !== undefined) {
      const text = event.text;
      if (event.textMode === "current") {
        contentEffect = "replaced";
        item.text = text;
        item.represented = new Set(
          [...item.represented].filter((fragment) => text.includes(fragment)),
        );
        for (const [part, fragments] of item.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) item.parts.delete(part);
          else item.parts.set(part, retained);
        }
        item.represented.add(text);
        item.inContext = text.length > 0;
        if (event.kind === "tool" && text.length === 0) {
          item.definitionInContext = false;
        }
      } else if (event.part !== undefined) {
        let fragments = item.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          item.parts.set(event.part, fragments);
        }
        if (!fragments.has(text)) {
          contentEffect = "added";
          item.text += text;
          fragments.add(text);
          item.represented.add(text);
        } else {
          contentEffect = "repeated";
        }
      } else if (!item.represented.has(text)) {
        contentEffect = "added";
        item.text += text;
        item.represented.add(text);
      } else {
        contentEffect = "repeated";
      }
    }

    const codePoints = codePointCount(item.text);
    const estimatedTokens = Math.ceil(codePoints / 4);
    if (event.resident === true) item.residentCodePoints = codePoints;
    else if (event.resident === false) item.residentCodePoints = undefined;

    const residentTokens =
      item.residentCodePoints === undefined
        ? undefined
        : Math.ceil(item.residentCodePoints / 4);

    checkpoints.push({
      position,
      kind: item.kind,
      ...(item.kind === "tool" ? { serverId: item.serverId } : {}),
      name: item.name,
      event: event.event,
      text: item.text,
      codePoints,
      estimatedTokens,
      estimatedCharactersUntilNextToken:
        4 * Math.ceil(codePoints / 4) - codePoints + 1,
      beforeTokens,
      afterTokens: estimatedTokens,
      tokenDelta: estimatedTokens - beforeTokens,
      contentEffect,
      resident: item.resident,
      residentCodePoints: item.residentCodePoints,
      residentTokens,
      loaded: item.loaded,
      inContext: item.inContext,
      definitionInContext: item.definitionInContext,
    });
  }

  return checkpoints;
}

function assertAllCheckpointsMatch(events) {
  const before = structuredClone(events);
  const expected = replayAccumulated(events);
  const accounting = accountUsageText(events);
  const fullUsage = contextUsage({ events, trace: true });

  assert.equal(accounting.basis, "estimated");
  assert.equal(fullUsage.basis, "estimated");
  assert.equal(accounting.checkpoints.length, events.length);
  assert.equal(fullUsage.eventTrace.length, events.length);

  for (const [index, exp] of expected.entries()) {
    const acc = accounting.checkpoints[index];
    assert.equal(acc.position, exp.position, `checkpoint ${index} position`);
    assert.equal(acc.kind, exp.kind, `checkpoint ${index} kind`);
    assert.equal(acc.serverId, exp.serverId, `checkpoint ${index} serverId`);
    assert.equal(acc.name, exp.name, `checkpoint ${index} name`);
    assert.equal(acc.event, exp.event, `checkpoint ${index} event`);
    assert.equal(
      acc.estimatedCodePoints,
      exp.codePoints,
      `checkpoint ${index} estimatedCodePoints`,
    );
    assert.equal(
      acc.estimatedTokens,
      exp.estimatedTokens,
      `checkpoint ${index} estimatedTokens`,
    );
    assert.equal(
      acc.estimatedCharactersUntilNextToken,
      exp.estimatedCharactersUntilNextToken,
      `checkpoint ${index} estimatedCharactersUntilNextToken`,
    );
    assert.equal(
      acc.residentEstimatedCodePoints,
      exp.residentCodePoints,
      `checkpoint ${index} residentEstimatedCodePoints`,
    );
    assert.equal(
      acc.residentEstimatedTokens,
      exp.residentTokens,
      `checkpoint ${index} residentEstimatedTokens`,
    );

    const trace = fullUsage.eventTrace[index];
    assert.equal(trace.position, exp.position, `trace ${index} position`);
    assert.equal(
      trace.beforeTokens,
      exp.beforeTokens,
      `trace ${index} beforeTokens`,
    );
    assert.equal(
      trace.afterTokens,
      exp.afterTokens,
      `trace ${index} afterTokens`,
    );
    assert.equal(trace.tokenDelta, exp.tokenDelta, `trace ${index} tokenDelta`);
    assert.equal(
      trace.contentEffect,
      exp.contentEffect,
      `trace ${index} contentEffect`,
    );

    const prefixUsage = contextUsage({
      events: events.slice(0, index + 1),
      trace: true,
    });
    assert.equal(prefixUsage.basis, "estimated");
    const matchingItem = prefixUsage.items.find(
      (item) =>
        item.kind === exp.kind &&
        item.name === exp.name &&
        item.serverId === exp.serverId,
    );
    assert.ok(matchingItem, `prefix ${index} missing item ${exp.name}`);
    assert.equal(
      matchingItem.tokens,
      exp.estimatedTokens,
      `prefix ${index} item tokens`,
    );
    assert.equal(
      matchingItem.resident,
      exp.resident,
      `prefix ${index} resident flag`,
    );
    assert.equal(
      matchingItem.residentTokens,
      exp.residentTokens,
      `prefix ${index} residentTokens`,
    );
    assert.equal(matchingItem.loaded, exp.loaded, `prefix ${index} loaded`);
    assert.equal(
      matchingItem.inContext,
      exp.inContext,
      `prefix ${index} inContext`,
    );
    if (exp.kind === "tool") {
      assert.equal(
        matchingItem.definitionInContext,
        exp.definitionInContext,
        `prefix ${index} definitionInContext`,
      );
    }
  }

  assert.deepEqual(events, before);
  return { expected, accounting, fullUsage };
}

test("silent call, unload retaining text, and other-server activity preserve a split surrogate across rounding boundaries", () => {
  // Synthetic instructions ending and starting with matching surrogate halves (\ud83d + \ude42 = 🙂).
  const events = [
    // 4 code points ("abc\ud83d") -> 1 estimated token, at exact 4-char boundary.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abc\ud83d",
      part: "chunk-1",
    },
    // Repeated part must not add characters or break the pending high surrogate.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abc\ud83d",
      part: "chunk-1",
    },
    // Textless call on the same skill (silent event).
    {
      kind: "skill",
      name: "guide",
      event: "called",
    },
    // Resident snapshot taken while unloaded retains previously used text separately.
    {
      kind: "skill",
      name: "guide",
      event: "unloaded",
      resident: true,
    },
    // Activity on another server (including a code-mode tool whose definition stays hidden).
    {
      kind: "tool",
      serverId: "server-b",
      name: "guide",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "guide",
      event: "called",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "other",
      event: "definition-shown",
      text: "1234",
    },
    // Matching low surrogate arrives: joins with \ud83d so total stays 4 code points (1 token, not 2).
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "\ude42",
      part: "chunk-2",
    },
    // One more character crosses the 4-char boundary: 5 code points -> 2 estimated tokens.
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "z",
      part: "chunk-3",
    },
  ];

  const { expected, accounting, fullUsage } = assertAllCheckpointsMatch(events);

  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedCodePoints),
    [4, 4, 4, 4, 0, 0, 4, 4, 5],
  );
  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedTokens),
    [1, 1, 1, 1, 0, 0, 1, 1, 2],
  );
  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedCharactersUntilNextToken),
    [1, 1, 1, 1, 1, 1, 1, 1, 4],
  );

  // Resident snapshot stays pinned at 4 code points / 1 token even after current size grows to 5 / 2.
  assert.equal(expected[8].text, "abc🙂z");
  assert.equal(accounting.checkpoints[8].residentEstimatedCodePoints, 4);
  assert.equal(accounting.checkpoints[8].residentEstimatedTokens, 1);

  const skillItem = fullUsage.items.find(
    (item) => item.kind === "skill" && item.name === "guide",
  );
  assert.deepEqual(skillItem, {
    kind: "skill",
    name: "guide",
    tokens: 2,
    loaded: false,
    resident: true,
    residentTokens: 1,
    inContext: true,
  });

  // Hidden code-mode tool definition on server-b stays out of estimated context.
  const hiddenTool = fullUsage.items.find(
    (item) =>
      item.kind === "tool" &&
      item.serverId === "server-b" &&
      item.name === "guide",
  );
  assert.deepEqual(hiddenTool, {
    kind: "tool",
    serverId: "server-b",
    name: "guide",
    tokens: 0,
    loaded: true,
    resident: false,
    inContext: true,
    definitionInContext: false,
  });
});

test("code-mode tool preserves a split surrogate across silent events while keeping unshown definitions out", () => {
  const events = [
    // Unshown code-mode tool on server-a starts with 0 tokens and no definition in context.
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    // Hidden sibling tool on server-a that is only called, never shown.
    {
      kind: "tool",
      serverId: "server-a",
      name: "hidden-helper",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "hidden-helper",
      event: "called",
    },
    // First definition fragment ends with high surrogate (3 code points -> 1 token).
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "xy\ud83d",
      part: "def-1",
    },
    // Textless call, unload, and activity on server-b with the same tool name.
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "called",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "unloaded",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      text: "12345",
    },
    // Matching low surrogate + 1 char arrives on server-a: "xy🙂a" = 4 code points (1 token, not 2).
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "\ude42a",
      part: "def-2",
    },
    // Second boundary crossing: +1 char -> 5 code points (2 tokens).
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "b",
      part: "def-3",
    },
  ];

  const { fullUsage, accounting } = assertAllCheckpointsMatch(events);

  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedCodePoints),
    [0, 0, 0, 3, 3, 3, 5, 4, 5],
  );
  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedTokens),
    [0, 0, 0, 1, 1, 1, 2, 1, 2],
  );

  const hiddenHelper = fullUsage.items.find(
    (item) =>
      item.kind === "tool" &&
      item.serverId === "server-a" &&
      item.name === "hidden-helper",
  );
  assert.equal(hiddenHelper.tokens, 0);
  assert.equal(hiddenHelper.definitionInContext, false);
  assert.equal(hiddenHelper.loaded, true);

  const lookupA = fullUsage.items.find(
    (item) =>
      item.kind === "tool" &&
      item.serverId === "server-a" &&
      item.name === "lookup",
  );
  assert.equal(lookupA.tokens, 2);
  assert.equal(lookupA.loaded, false);
  assert.equal(lookupA.inContext, true);
  assert.equal(lookupA.definitionInContext, true);
});

test("intervening current-text replacement genuinely breaks surrogate continuity and updates resident snapshot independently", () => {
  const events = [
    // Start with high surrogate at boundary (4 code points -> 1 token) and snapshot as resident.
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "abc\ud83d",
      part: "p1",
      resident: true,
    },
    // Silent call keeps the pending high surrogate until replacement occurs.
    {
      kind: "skill",
      name: "writer",
      event: "called",
    },
    // Intervening current-text replacement discards the trailing high surrogate (4 code points -> 1 token).
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "abcd",
      textMode: "current",
    },
    // Low surrogate arrives after replacement: must NOT pair with discarded \ud83d.
    // "abcd\ude42" = 5 code points -> 2 estimated tokens (not 4 / 1).
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "\ude42",
      part: "p2",
    },
    // Repeating p2 is ignored and keeps 5 code points / 2 tokens.
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "\ude42",
      part: "p2",
    },
    // Clearing resident snapshot removes residentTokens while keeping current estimated size.
    {
      kind: "skill",
      name: "writer",
      event: "unloaded",
      resident: false,
    },
    // Re-adding p1 after it was dropped by replacement appends fresh text (5 + 4 = 9 code points -> 3 tokens).
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "abc\ud83d",
      part: "p1",
    },
  ];

  const { expected, accounting, fullUsage } = assertAllCheckpointsMatch(events);

  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedCodePoints),
    [4, 4, 4, 5, 5, 5, 9],
  );
  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedTokens),
    [1, 1, 1, 2, 2, 2, 3],
  );
  assert.equal(expected[3].text, "abcd\ude42");
  assert.equal(accounting.checkpoints[3].residentEstimatedCodePoints, 4);
  assert.equal(accounting.checkpoints[3].residentEstimatedTokens, 1);
  assert.equal(
    accounting.checkpoints[5].residentEstimatedCodePoints,
    undefined,
  );
  assert.equal(accounting.checkpoints[5].residentEstimatedTokens, undefined);
  assert.equal(fullUsage.items[0].resident, false);
  assert.equal("residentTokens" in fullUsage.items[0], false);
  assert.equal(fullUsage.items[0].tokens, 3);
  assert.equal(fullUsage.eventTrace[2].contentEffect, "replaced");
  assert.equal(fullUsage.eventTrace[3].contentEffect, "added");
  assert.equal(fullUsage.eventTrace[4].contentEffect, "repeated");
  assert.equal(fullUsage.eventTrace[6].contentEffect, "added");
});
