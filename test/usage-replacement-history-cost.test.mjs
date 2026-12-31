import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function itemKey(event) {
  return event.kind === "tool"
    ? `tool:${event.serverId}:${event.name}`
    : `skill::${event.name}`;
}

/** Simple reference implementation matching the original replacement behavior. */
function referenceContextUsage(events) {
  const states = new Map();
  const order = [];
  const eventTrace = [];

  for (const [position, event] of events.entries()) {
    const key = itemKey(event);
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
      };
      states.set(key, state);
      order.push(state);
    }

    const beforeTokens = state.item.tokens;
    let contentEffect = "none";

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
        state.codePoints = countCodePoints(text);
        state.lastCodeUnit =
          text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
        state.represented = new Set(
          [...state.represented].filter((fragment) => text.includes(fragment)),
        );
        for (const [part, fragments] of state.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) state.parts.delete(part);
          else state.parts.set(part, retained);
        }
        state.represented.add(text);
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
          state.codePoints += countCodePoints(text);
          if (text.length > 0) {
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
          }
          fragments.add(text);
          state.represented.add(text);
        } else {
          contentEffect = "repeated";
        }
      } else if (!state.represented.has(text)) {
        contentEffect = "added";
        state.codePoints += countCodePoints(text);
        if (text.length > 0) {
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
        }
        state.represented.add(text);
      } else {
        contentEffect = "repeated";
      }
      state.item.tokens = Math.ceil(state.codePoints / 4);
    }

    if (event.resident === true) {
      state.item.residentTokens = state.item.tokens;
    } else if (event.resident === false) {
      delete state.item.residentTokens;
    }

    const row = {
      position,
      name: event.name,
      event: event.event,
      beforeTokens,
      afterTokens: state.item.tokens,
      tokenDelta: state.item.tokens - beforeTokens,
      contentEffect,
    };
    if (event.kind === "tool") {
      eventTrace.push({ ...row, kind: "tool", serverId: event.serverId });
    } else {
      eventTrace.push({ ...row, kind: "skill" });
    }
  }

  const textObserved = new Set(
    events.filter((event) => event.text !== undefined).map(itemKey),
  );

  return {
    basis: "estimated",
    items: order.map(({ item, codePoints }) => {
      const known =
        textObserved.has(
          item.kind === "tool"
            ? `tool:${item.serverId}:${item.name}`
            : `skill::${item.name}`,
        ) &&
        (!(item.kind === "tool" && item.definitionInContext === false) ||
          item.tokens === 0);
      return {
        ...item,
        charactersUntilNextToken: known
          ? item.tokens * 4 + 1 - codePoints
          : null,
        trailingCharactersToRemoveForOneToken:
          known && item.tokens > 0 ? ((codePoints - 1) % 4) + 1 : null,
      };
    }),
    eventTrace,
  };
}

test("every trace checkpoint matches the simple reference across mixed replacement histories", () => {
  const s1 = "intro:";
  const s2 = `${s1}part-a;`;
  const s3 = `${s2}part-b;`;
  const s4 = `${s3}tail\ud83d`;
  const s5 = `${s4}\ude00end`;
  const s6 = `${s5}🚀z`;
  const s7 = `${s6}`;

  const events = [
    // Growing complete snapshots for a skill, including resident snapshot and split surrogate pair
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: s1,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s2,
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s3,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s4,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s5,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s6,
      textMode: "current",
    },
    // Exact repeat of previous current snapshot
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s7,
      textMode: "current",
    },
    // Earlier full snapshots replayed as additional fragments stay deduplicated
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s1,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s4,
      textMode: "additional",
    },
    // Repeated files under distinct part identities
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "file-one",
      textMode: "additional",
      part: "notes.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "file-one",
      textMode: "additional",
      part: "notes.md",
    },
    // Extending current snapshot after an unverified additional fragment must discard removed fragment
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: `${s7}+more`,
      textMode: "current",
    },
    // Replaying the removed additional fragment must count as added again
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "file-one",
      textMode: "additional",
      part: "notes.md",
    },
    // Partial rewrite drops earlier snapshots
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "part-b;rewritten",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: s2,
      textMode: "additional",
    },
    // Clear snapshot removes context while preserving residentTokens until cleared
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "after-clear😀",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      resident: false,
    },
    // Tool with growing snapshots, clear, and resident measurement
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "definition-shown",
      text: "def:\ud83d",
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "definition-shown",
      text: "def:\ud83d\ude00v2",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "definition-shown",
      text: "def:\ud83d",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "definition-shown",
      text: "fresh",
      textMode: "current",
    },
  ];

  const actual = contextUsage({ events, trace: true });
  const expected = referenceContextUsage(events);

  assert.deepEqual(actual, expected);
  assert.equal(actual.eventTrace.length, events.length);

  // Confirm no raw synthetic text leaks into the trace output
  const serializedTrace = JSON.stringify(actual.eventTrace);
  assert.equal(serializedTrace.includes("rewritten"), false);
  assert.equal(serializedTrace.includes("file-one"), false);

  // Confirm per-item ceiling formula on the final skill snapshot
  assert.equal(actual.items[0].tokens, estimateItemSize("after-clear😀"));
  assert.equal(actual.items[1].tokens, estimateItemSize("fresh"));
  assert.equal(actual.items[1].definitionInContext, true);
});

test("append-only replacement across long Unicode boundaries matches reference", () => {
  const chunks = [
    "a",
    "\ud83d",
    "\ude00",
    "b\ud83d",
    "\ude01c",
    "\ud83d",
    "\ud83d",
    "\ude02",
    "Ω",
    "βγδ",
  ];
  const events = [];
  let snapshot = "";
  for (const chunk of chunks) {
    snapshot += chunk;
    events.push({
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: snapshot,
      textMode: "current",
    });
  }

  const actual = contextUsage({ events, trace: true });
  const expected = referenceContextUsage(events);
  assert.deepEqual(actual, expected);
  assert.equal(actual.items[0].tokens, estimateItemSize(snapshot));
});

test("long append-only replacement sequence avoids repeated history scans", () => {
  const snapshotCount = 200;
  const chunk = "abcd1234";
  const snapshots = [];
  const events = [];
  let current = "";
  for (let i = 0; i < snapshotCount; i += 1) {
    current += chunk;
    snapshots.push(current);
    events.push({
      kind: "skill",
      name: "growing",
      event: i === 0 ? "loaded" : "instructions-read",
      text: current,
      textMode: "current",
    });
  }

  // Subsequent fragment deduplication checks against earlier and latest snapshots
  const dedupEvents = [
    ...events,
    {
      kind: "skill",
      name: "growing",
      event: "instructions-read",
      text: snapshots[0],
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "growing",
      event: "instructions-read",
      text: snapshots[snapshotCount - 1],
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "growing",
      event: "instructions-read",
      text: "brand-new",
      textMode: "additional",
    },
  ];

  const originalIncludes = String.prototype.includes;
  const originalIterator = String.prototype[Symbol.iterator];
  let includesCalls = 0;
  let iteratedCodePoints = 0;
  let result;

  try {
    String.prototype.includes = function (...args) {
      includesCalls += 1;
      return originalIncludes.apply(this, args);
    };
    String.prototype[Symbol.iterator] = function () {
      const iter = originalIterator.call(this);
      const next = iter.next.bind(iter);
      iter.next = () => {
        const step = next();
        if (!step.done) iteratedCodePoints += 1;
        return step;
      };
      return iter;
    };

    result = contextUsage({ events: dedupEvents, trace: true });
  } finally {
    String.prototype.includes = originalIncludes;
    String.prototype[Symbol.iterator] = originalIterator;
  }

  // Zero substring searches across retained replacement history
  assert.equal(includesCalls, 0);
  // Only newly appended text plus the single new fragment should be iterated
  assert.equal(
    iteratedCodePoints,
    countCodePoints(current) + countCodePoints("brand-new"),
  );

  // Per-item ceiling and subsequent fragment deduplication stay exact
  assert.equal(result.items[0].tokens, estimateItemSize(`${current}brand-new`));
  assert.equal(result.eventTrace[snapshotCount].contentEffect, "repeated");
  assert.equal(result.eventTrace[snapshotCount + 1].contentEffect, "repeated");
  assert.equal(result.eventTrace[snapshotCount + 2].contentEffect, "added");
  assert.equal(result.eventTrace.length, dedupEvents.length);
});
