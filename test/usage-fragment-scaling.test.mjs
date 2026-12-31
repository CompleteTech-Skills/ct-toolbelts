import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function withoutDistances(items) {
  const strip = ({
    charactersUntilNextToken: _charactersUntilNextToken,
    trailingCharactersToRemoveForOneToken:
      _trailingCharactersToRemoveForOneToken,
    ...item
  }) => item;
  return Array.isArray(items) ? items.map(strip) : strip(items);
}

function expectedText(events) {
  let text = "";
  const represented = new Set();
  const parts = new Map();

  for (const event of events) {
    if (event.text === undefined) continue;
    if (event.textMode === "current") {
      text = event.text;
      for (const fragment of represented) {
        if (!text.includes(fragment)) represented.delete(fragment);
      }
      for (const [part, fragments] of parts) {
        for (const fragment of fragments) {
          if (!text.includes(fragment)) fragments.delete(fragment);
        }
        if (fragments.size === 0) parts.delete(part);
      }
      represented.add(event.text);
    } else if (event.part !== undefined) {
      let fragments = parts.get(event.part);
      if (fragments === undefined) {
        fragments = new Set();
        parts.set(event.part, fragments);
      }
      if (!fragments.has(event.text)) {
        text += event.text;
        fragments.add(event.text);
        represented.add(event.text);
      }
    } else if (!represented.has(event.text)) {
      text += event.text;
      represented.add(event.text);
    }
  }
  return text;
}

test("every mixed history prefix matches assembled text size", () => {
  const events = [
    { kind: "skill", name: "x", event: "loaded", text: "A😀" },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "B",
      textMode: "additional",
      part: "one",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "B",
      textMode: "additional",
      part: "one",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "C",
      textMode: "additional",
      part: "two",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "D",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "E😀",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "\ud83d",
      textMode: "additional",
      part: "high",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "\ude00",
      textMode: "additional",
      part: "low",
    },
  ];

  for (let length = 1; length <= events.length; length += 1) {
    assert.equal(
      contextUsage({ events: events.slice(0, length) }).items[0].tokens,
      estimateItemSize(expectedText(events.slice(0, length))),
      `prefix ${length}`,
    );
  }
});

test("many distinct parts, repeated reads, replacement and clearing stay accurate", () => {
  const events = [];
  let assembled = "";
  for (let index = 0; index < 1200; index += 1) {
    const fragment = String.fromCharCode(65 + (index % 26));
    const event = {
      kind: "skill",
      name: "many",
      event: "instructions-read",
      text: fragment,
      textMode: "additional",
      part: `file-${index}`,
    };
    events.push(event);
    assembled += fragment;
    events.push({ ...event });
  }
  assert.equal(
    contextUsage({ events }).items[0].tokens,
    estimateItemSize(assembled),
  );

  events.push({
    kind: "skill",
    name: "many",
    event: "instructions-read",
    text: "replacement😀",
    textMode: "current",
    resident: true,
  });
  assert.deepEqual(withoutDistances(contextUsage({ events }).items[0]), {
    kind: "skill",
    name: "many",
    tokens: estimateItemSize("replacement😀"),
    loaded: false,
    resident: true,
    residentTokens: estimateItemSize("replacement😀"),
    inContext: true,
  });
  events.push({
    kind: "skill",
    name: "many",
    event: "instructions-read",
    text: "",
    textMode: "current",
    resident: true,
  });
  assert.equal(contextUsage({ events }).items[0].tokens, 0);
  assert.equal(contextUsage({ events }).items[0].residentTokens, 0);
});
