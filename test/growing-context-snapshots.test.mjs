import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/**
 * Simple reference oracle that retains every full snapshot string in
 * `represented: Set<string>`, matching the original specification.
 */
function oracleReplay(events) {
  const states = new Map();
  const itemOrder = [];
  const eventTrace = [];
  const checkpoints = [];

  for (const [position, event] of events.entries()) {
    const serverId = event.kind === "tool" ? event.serverId : "";
    const key = JSON.stringify([event.kind, serverId, event.name]);
    let state = states.get(key);
    if (state === undefined) {
      state = {
        item: {
          ...(event.kind === "tool"
            ? { kind: "tool", serverId: event.serverId }
            : { kind: "skill" }),
          name: event.name,
          tokens: 0,
          loaded: false,
          resident: event.resident ?? false,
          inContext: false,
          ...(event.kind === "tool" ? { definitionInContext: false } : {}),
        },
        codePoints: 0,
        lastCodeUnit: undefined,
        represented: new Set(),
        parts: new Map(),
        codeMode: event.codeMode ?? false,
        currentText: undefined,
        currentOnly: false,
        residentCodePoints: undefined,
      };
      states.set(key, state);
      itemOrder.push(state);
    }

    const beforeTokens = state.item.tokens;
    let contentEffect = "none";

    const append = (text) => {
      state.codePoints += countCodePoints(text);
      if (text.length === 0) return;
      const first = text.charCodeAt(0);
      if (
        state.lastCodeUnit !== undefined &&
        state.lastCodeUnit >= 0xd800 &&
        state.lastCodeUnit <= 0xdbff &&
        first >= 0xdc00 &&
        first <= 0xdfff
      ) {
        state.codePoints -= 1;
      }
      state.lastCodeUnit = text.charCodeAt(text.length - 1);
    };

    if (event.codeMode !== undefined) state.codeMode = event.codeMode;
    if (event.resident !== undefined) state.item.resident = event.resident;
    if (event.event === "loaded") {
      state.item.loaded = true;
      state.item.inContext = true;
    }
    if (event.kind === "tool") {
      if (
        event.event === "definition-shown" ||
        (event.event === "loaded" &&
          (!state.codeMode || event.text !== undefined))
      ) {
        state.item.definitionInContext = true;
      }
    }
    if (
      event.event === "instructions-read" ||
      event.event === "definition-shown"
    ) {
      state.item.inContext = true;
    }
    if (event.event === "unloaded") state.item.loaded = false;

    if (event.text !== undefined) {
      const text = event.text;
      if (event.textMode === "current") {
        contentEffect = "replaced";
        const previous = state.currentText;
        if (
          state.currentOnly &&
          previous !== undefined &&
          text.length >= previous.length &&
          text.startsWith(previous)
        ) {
          if (text.length > previous.length) {
            append(text.slice(previous.length));
            state.represented.add(text);
            state.currentText = text;
          }
        } else {
          state.codePoints = countCodePoints(text);
          state.lastCodeUnit =
            text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
          state.represented = new Set(
            [...state.represented].filter((fragment) =>
              text.includes(fragment),
            ),
          );
          for (const [part, fragments] of state.parts) {
            const retained = new Set(
              [...fragments].filter((fragment) => text.includes(fragment)),
            );
            if (retained.size === 0) state.parts.delete(part);
            else state.parts.set(part, retained);
          }
          state.represented.add(text);
          state.currentText = text;
          state.currentOnly = true;
        }
        state.item.inContext = text.length > 0;
        if (event.kind === "tool" && text.length === 0) {
          state.item.definitionInContext = false;
        }
      } else if (event.part !== undefined) {
        let fragments = state.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          state.parts.set(event.part, fragments);
        }
        if (!fragments.has(text)) {
          contentEffect = "added";
          append(text);
          fragments.add(text);
          state.represented.add(text);
          state.currentOnly = false;
        } else {
          contentEffect = "repeated";
        }
      } else if (!state.represented.has(text)) {
        contentEffect = "added";
        append(text);
        state.represented.add(text);
        state.currentOnly = false;
      } else {
        contentEffect = "repeated";
      }
      state.item.tokens = Math.ceil(state.codePoints / 4);
    }

    if (event.resident === true) {
      state.item.residentTokens = state.item.tokens;
      state.residentCodePoints = state.codePoints;
    } else if (event.resident === false) {
      delete state.item.residentTokens;
      state.residentCodePoints = undefined;
    }

    const baseTrace = {
      position,
      name: event.name,
      event: event.event,
      beforeTokens,
      afterTokens: state.item.tokens,
      tokenDelta: state.item.tokens - beforeTokens,
      contentEffect,
    };
    eventTrace.push(
      event.kind === "tool"
        ? { ...baseTrace, kind: "tool", serverId: event.serverId }
        : { ...baseTrace, kind: "skill" },
    );

    const estimatedTokens = Math.ceil(state.codePoints / 4);
    const baseCheckpoint = {
      position,
      name: event.name,
      event: event.event,
      estimatedCodePoints: state.codePoints,
      estimatedTokens,
      estimatedCharactersUntilNextToken:
        4 * Math.ceil(state.codePoints / 4) - state.codePoints + 1,
      residentEstimatedCodePoints: state.residentCodePoints,
      residentEstimatedTokens:
        state.residentCodePoints === undefined
          ? undefined
          : Math.ceil(state.residentCodePoints / 4),
    };
    checkpoints.push(
      event.kind === "tool"
        ? { ...baseCheckpoint, kind: "tool", serverId: event.serverId }
        : { ...baseCheckpoint, kind: "skill" },
    );
  }

  return {
    items: itemOrder.map(({ item }) => item),
    eventTrace,
    checkpoints,
  };
}

test("growing current snapshots match oracle across uneven extensions, repeats, unseen prefixes, shorter replacements, named parts, and clear", () => {
  const events = [];
  const snapshots = [];
  let text = "";

  // Long sequence of uneven synthetic extensions (50 steps).
  const chunks = [
    "ab",
    "cdefg",
    "h",
    "ijklmno",
    "pq",
    "rst",
    "uvwxy",
    "z012",
    "345678",
    "9",
  ];
  for (let i = 0; i < 50; i += 1) {
    text += chunks[i % chunks.length] + `:${i}`;
    snapshots.push(text);
    events.push({
      kind: "skill",
      name: "growing-guide",
      event: "instructions-read",
      text,
      textMode: "current",
      ...(i === 49 ? { resident: true } : {}),
    });
  }

  const deliveredEarly = snapshots[3];
  const deliveredMid = snapshots[20];
  const deliveredLate = snapshots[49];
  const unseenPrefix = deliveredMid.slice(0, deliveredMid.length - 1);
  const matchingLengthSubstring = deliveredLate.slice(
    1,
    1 + deliveredEarly.length,
  );

  assert.notEqual(unseenPrefix, deliveredMid);
  assert.equal(snapshots.includes(unseenPrefix), false);
  assert.equal(matchingLengthSubstring.length, deliveredEarly.length);
  assert.equal(deliveredLate.startsWith(matchingLengthSubstring), false);

  // Additional repeat of a previously delivered prefix -> repeated.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: deliveredEarly,
  });

  // Unseen prefix of currentText -> must be counted as added.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: unseenPrefix,
  });

  // Arbitrary substring with the same length as a delivered prefix -> added.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: matchingLengthSubstring,
  });

  // Exact repeat of the final delivered snapshot -> repeated.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: deliveredLate,
  });

  // Shorter replacement that is still a prefix of deliveredLate.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: deliveredMid,
    textMode: "current",
  });

  // Earlier prefix within the shorter replacement -> still repeated.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: deliveredEarly,
  });

  // Longer prefix removed by the shorter replacement -> must be added again.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: deliveredLate,
  });

  // Named part added and then repeated.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    part: "references/extra.md",
    text: "part-body-fragment",
  });
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    part: "references/extra.md",
    text: "part-body-fragment",
  });

  // Full clear.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "unloaded",
    text: "",
    textMode: "current",
    resident: false,
  });

  // Replaying an earlier delivered prefix after full clear -> added.
  events.push({
    kind: "skill",
    name: "growing-guide",
    event: "instructions-read",
    text: deliveredEarly,
  });

  const expected = oracleReplay(events);
  const actualUsage = contextUsage({ events, trace: true });
  const actualAccounting = accountUsageText(events);

  assert.equal(actualUsage.basis, "estimated");
  assert.equal(actualAccounting.basis, "estimated");
  assert.deepEqual(actualUsage.items, expected.items);
  assert.deepEqual(actualUsage.eventTrace, expected.eventTrace);
  assert.deepEqual(actualAccounting.checkpoints, expected.checkpoints);

  // Confirm specific contentEffect transitions.
  const tailEffects = actualUsage.eventTrace
    .slice(50)
    .map((t) => t.contentEffect);
  assert.deepEqual(tailEffects, [
    "repeated", // deliveredEarly
    "added", // unseenPrefix
    "added", // matchingLengthSubstring
    "repeated", // deliveredLate
    "replaced", // shorter replacement to deliveredMid
    "repeated", // deliveredEarly still retained
    "added", // deliveredLate removed by shorter replacement
    "added", // named part first seen
    "repeated", // named part repeated
    "replaced", // full clear
    "added", // deliveredEarly after clear
  ]);
});

test("split Unicode surrogate across growing current snapshots and interleaved servers match oracle", () => {
  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "definition-shown",
      text: "A\uD83D",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "definition-shown",
      text: "B123",
      textMode: "current",
    },
    // Extend alpha with the matching low surrogate plus trailing text.
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "definition-shown",
      text: "A\uD83D\uDE00xyz",
      textMode: "current",
    },
    // Extend beta independently.
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "definition-shown",
      text: "B1234567",
      textMode: "current",
    },
    // Repeat alpha's split-surrogate prefix -> must be repeated.
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "called",
      text: "A\uD83D",
    },
    // Unseen combined emoji substring on alpha -> must be added.
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "called",
      text: "\uD83D\uDE00",
    },
    // Repeat beta's earlier snapshot -> must be repeated.
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "called",
      text: "B123",
    },
    // Non-prefix substring on beta with same length as delivered prefix -> added.
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "called",
      text: "1234",
    },
    // Shifted current replacement on alpha that keeps "A\uD83D" as a non-prefix substring.
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "definition-shown",
      text: "Z-A\uD83D-end",
      textMode: "current",
    },
    // Replaying "A\uD83D" on alpha must still be repeated because it occurs in the new snapshot.
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "called",
      text: "A\uD83D",
    },
    // Full clear on beta; alpha remains intact.
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "called",
      text: "B123",
    },
  ];

  const expected = oracleReplay(events);
  const actualUsage = contextUsage({ events, trace: true });
  const actualAccounting = accountUsageText(events);

  assert.deepEqual(actualUsage.items, expected.items);
  assert.deepEqual(actualUsage.eventTrace, expected.eventTrace);
  assert.deepEqual(actualAccounting.checkpoints, expected.checkpoints);
  // Alpha combined surrogate pair: "A" (1) + "😀" (1) + "xyz" (3) = 5 code points.
  assert.equal(actualAccounting.checkpoints[2].estimatedCodePoints, 5);
  assert.equal(actualAccounting.checkpoints[2].estimatedTokens, 2);
});
