import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";

function codePointCount(text) {
  return Array.from(text).length;
}

function totalTokens(usage) {
  return usage.items.reduce((sum, item) => sum + item.tokens, 0);
}

test("skill fragments with non-ASCII text straddle four-code-point boundaries and match estimateItemsSize", () => {
  const partA = "a\u{10437}e\u0301";
  const partB = "\u{1F9ED}";
  const partC = "\u0301\u{10437}z";
  const partD = "\u0301";

  assert.equal(codePointCount(partA), 4);
  assert.ok(partA.length > codePointCount(partA));
  assert.equal(codePointCount(partB), 1);
  assert.ok(partB.length > codePointCount(partB));
  assert.equal(codePointCount(partC), 3);
  assert.equal(codePointCount(partD), 1);

  const stages = [
    {
      event: {
        kind: "skill",
        name: "unicode-guide",
        event: "loaded",
        text: partA,
        textMode: "additional",
        part: "SKILL.md",
      },
      wholeText: partA,
      expectedCodePoints: 4,
      expectedTokens: 1,
    },
    {
      event: {
        kind: "skill",
        name: "unicode-guide",
        event: "instructions-read",
        text: partA,
        textMode: "additional",
        part: "SKILL.md",
      },
      wholeText: partA,
      expectedCodePoints: 4,
      expectedTokens: 1,
    },
    {
      event: {
        kind: "skill",
        name: "unicode-guide",
        event: "instructions-read",
        text: partA,
        textMode: "additional",
        part: "references/duplicate-text.md",
      },
      wholeText: partA + partA,
      expectedCodePoints: 8,
      expectedTokens: 2,
    },
    {
      event: {
        kind: "skill",
        name: "unicode-guide",
        event: "instructions-read",
        text: partB,
        textMode: "additional",
        part: "references/compass.md",
      },
      wholeText: partA + partA + partB,
      expectedCodePoints: 9,
      expectedTokens: 3,
    },
    {
      event: {
        kind: "skill",
        name: "unicode-guide",
        event: "instructions-read",
        text: partC,
        textMode: "additional",
        part: "references/boundary.md",
      },
      wholeText: partA + partA + partB + partC,
      expectedCodePoints: 12,
      expectedTokens: 3,
    },
    {
      event: {
        kind: "skill",
        name: "unicode-guide",
        event: "instructions-read",
        text: partD,
        textMode: "additional",
        part: "references/accent.md",
      },
      wholeText: partA + partA + partB + partC + partD,
      expectedCodePoints: 13,
      expectedTokens: 4,
    },
  ];

  const seen = [];
  for (const stage of stages) {
    seen.push(stage.event);
    const usage = contextUsage({ events: seen });

    assert.equal(usage.basis, "estimated");
    assert.equal(usage.items.length, 1);
    assert.equal(codePointCount(stage.wholeText), stage.expectedCodePoints);

    const expectedFromShared = estimateItemsSize([
      { id: "skill:unicode-guide", context: stage.wholeText },
    ]);
    assert.equal(expectedFromShared, stage.expectedTokens);
    assert.equal(usage.items[0].tokens, expectedFromShared);
    assert.equal(totalTokens(usage), expectedFromShared);
    assert.equal(JSON.stringify(usage).includes(partA), false);
    assert.equal(JSON.stringify(usage).includes(partB), false);
  }
});

test("same-named tools on distinct servers and a later definition match estimateItemsSize per stage", () => {
  const skillPart1 = "e\u0301\u{10437}";
  const skillPart2 = "\u{1F9ED}k";
  const alphaDef = "a\u{10437}bc";
  const betaDef = "e\u0301\u{1F9ED}x\u0300";

  assert.equal(codePointCount(skillPart1), 3);
  assert.equal(codePointCount(skillPart2), 2);
  assert.equal(codePointCount(alphaDef), 4);
  assert.equal(codePointCount(betaDef), 5);

  const stages = [
    {
      event: {
        kind: "skill",
        name: "lookup-notes",
        event: "loaded",
        text: skillPart1,
        textMode: "additional",
        part: "SKILL.md",
      },
      wholeItems: [{ id: "skill:lookup-notes", context: skillPart1 }],
      expected: [
        {
          kind: "skill",
          name: "lookup-notes",
          tokens: 1,
          inContext: true,
        },
      ],
    },
    {
      event: {
        kind: "tool",
        serverId: "alpha",
        name: "search",
        event: "loaded",
        codeMode: true,
      },
      wholeItems: [
        { id: "skill:lookup-notes", context: skillPart1 },
        { id: "tool:alpha:search", context: "" },
      ],
      expected: [
        { kind: "skill", name: "lookup-notes", tokens: 1, inContext: true },
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 0,
          inContext: true,
          definitionInContext: false,
        },
      ],
    },
    {
      event: {
        kind: "tool",
        serverId: "beta",
        name: "search",
        event: "loaded",
        codeMode: true,
      },
      wholeItems: [
        { id: "skill:lookup-notes", context: skillPart1 },
        { id: "tool:alpha:search", context: "" },
        { id: "tool:beta:search", context: "" },
      ],
      expected: [
        { kind: "skill", name: "lookup-notes", tokens: 1, inContext: true },
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 0,
          inContext: true,
          definitionInContext: false,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "search",
          tokens: 0,
          inContext: true,
          definitionInContext: false,
        },
      ],
    },
    {
      event: {
        kind: "tool",
        serverId: "alpha",
        name: "search",
        event: "called",
      },
      wholeItems: [
        { id: "skill:lookup-notes", context: skillPart1 },
        { id: "tool:alpha:search", context: "" },
        { id: "tool:beta:search", context: "" },
      ],
      expected: [
        { kind: "skill", name: "lookup-notes", tokens: 1, inContext: true },
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 0,
          inContext: true,
          definitionInContext: false,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "search",
          tokens: 0,
          inContext: true,
          definitionInContext: false,
        },
      ],
    },
    {
      event: {
        kind: "tool",
        serverId: "alpha",
        name: "search",
        event: "definition-shown",
        text: alphaDef,
      },
      wholeItems: [
        { id: "skill:lookup-notes", context: skillPart1 },
        { id: "tool:alpha:search", context: alphaDef },
        { id: "tool:beta:search", context: "" },
      ],
      expected: [
        { kind: "skill", name: "lookup-notes", tokens: 1, inContext: true },
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 1,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "search",
          tokens: 0,
          inContext: true,
          definitionInContext: false,
        },
      ],
    },
    {
      event: {
        kind: "tool",
        serverId: "beta",
        name: "search",
        event: "definition-shown",
        text: betaDef,
      },
      wholeItems: [
        { id: "skill:lookup-notes", context: skillPart1 },
        { id: "tool:alpha:search", context: alphaDef },
        { id: "tool:beta:search", context: betaDef },
      ],
      expected: [
        { kind: "skill", name: "lookup-notes", tokens: 1, inContext: true },
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 1,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "search",
          tokens: 2,
          inContext: true,
          definitionInContext: true,
        },
      ],
    },
    {
      event: {
        kind: "skill",
        name: "lookup-notes",
        event: "instructions-read",
        text: skillPart2,
        textMode: "additional",
        part: "references/notes.md",
      },
      wholeItems: [
        { id: "skill:lookup-notes", context: skillPart1 + skillPart2 },
        { id: "tool:alpha:search", context: alphaDef },
        { id: "tool:beta:search", context: betaDef },
      ],
      expected: [
        { kind: "skill", name: "lookup-notes", tokens: 2, inContext: true },
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 1,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "search",
          tokens: 2,
          inContext: true,
          definitionInContext: true,
        },
      ],
    },
  ];

  const seen = [];
  for (const stage of stages) {
    seen.push(stage.event);
    const usage = contextUsage({ events: seen });

    assert.equal(usage.basis, "estimated");
    assert.equal(totalTokens(usage), estimateItemsSize(stage.wholeItems));
    assert.equal(usage.items.length, stage.expected.length);

    for (let i = 0; i < stage.expected.length; i += 1) {
      const actual = usage.items[i];
      const expected = stage.expected[i];
      assert.equal(actual.kind, expected.kind);
      assert.equal(actual.name, expected.name);
      assert.equal(actual.tokens, expected.tokens);
      assert.equal(actual.inContext, expected.inContext);
      if (expected.kind === "tool") {
        assert.equal(actual.serverId, expected.serverId);
        assert.equal(actual.definitionInContext, expected.definitionInContext);
      }
    }
  }
});

test("replacement snapshot, resident marker, and unload retain expected estimated sizes", () => {
  const initialPart = "a\u{10437}e\u0301";
  const extraPart = "\u{1F9ED}";
  const replacementText = "e\u0301\u{10437}m";
  const events = [];

  assert.equal(codePointCount(initialPart), 4);
  assert.equal(codePointCount(extraPart), 1);
  assert.equal(codePointCount(replacementText), 4);

  events.push({
    kind: "skill",
    name: "snapshot-guide",
    event: "loaded",
    text: initialPart,
    textMode: "additional",
    part: "SKILL.md",
    resident: true,
  });
  let usage = contextUsage({ events });
  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items[0].tokens, 1);
  assert.equal(usage.items[0].resident, true);
  assert.equal(usage.items[0].residentTokens, 1);
  assert.equal(usage.items[0].loaded, true);
  assert.equal(usage.items[0].inContext, true);

  events.push({
    kind: "skill",
    name: "snapshot-guide",
    event: "instructions-read",
    text: extraPart,
    textMode: "additional",
    part: "references/extra.md",
  });
  usage = contextUsage({ events });
  assert.equal(usage.basis, "estimated");
  assert.equal(
    usage.items[0].tokens,
    estimateItemsSize([
      { id: "skill:snapshot-guide", context: initialPart + extraPart },
    ]),
  );
  assert.equal(usage.items[0].tokens, 2);
  assert.equal(usage.items[0].residentTokens, 1);

  events.push({
    kind: "skill",
    name: "snapshot-guide",
    event: "instructions-read",
    text: replacementText,
    textMode: "current",
  });
  usage = contextUsage({ events });
  assert.equal(usage.basis, "estimated");
  assert.equal(
    usage.items[0].tokens,
    estimateItemsSize([
      { id: "skill:snapshot-guide", context: replacementText },
    ]),
  );
  assert.equal(usage.items[0].tokens, 1);
  assert.equal(usage.items[0].residentTokens, 1);
  assert.equal(usage.items[0].inContext, true);

  events.push({
    kind: "skill",
    name: "snapshot-guide",
    event: "unloaded",
  });
  usage = contextUsage({ events });
  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items[0].loaded, false);
  assert.equal(usage.items[0].inContext, true);
  assert.equal(usage.items[0].tokens, 1);
  assert.equal(usage.items[0].residentTokens, 1);

  events.push({
    kind: "skill",
    name: "snapshot-guide",
    event: "unloaded",
    text: "",
    textMode: "current",
  });
  usage = contextUsage({ events });
  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items[0].loaded, false);
  assert.equal(usage.items[0].inContext, false);
  assert.equal(usage.items[0].tokens, 0);
  assert.equal(usage.items[0].residentTokens, 1);
  assert.equal(JSON.stringify(usage).includes(replacementText), false);
});
