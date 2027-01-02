import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function expectedTokens(text) {
  return Math.ceil([...text].length / 4);
}

test("distinguishes interleaved namesake skills with identical text, folders, renamed label, and same-name tool", () => {
  const skillAId = "github.com/example/a#skills/review";
  const skillBId = "github.com/example/b#skills/review";
  const toolServer = "review-tools";

  const sharedSummary = "Check changes for risk."; // 23 code points
  const sharedPart = "rule-one\n"; // 9 code points
  const extraPartA = "folder-a-details"; // 16 code points
  const replacedSummaryB = "Updated summary text."; // 21 code points
  const toolDef = "review(target: string)"; // 22 code points

  const events = [
    {
      kind: "skill",
      skillId: skillAId,
      name: "review",
      event: "loaded",
      text: sharedSummary,
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      skillId: skillBId,
      name: "review",
      event: "loaded",
      text: sharedSummary,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: toolServer,
      name: "review",
      event: "definition-shown",
      text: toolDef,
      resident: true,
    },
    {
      kind: "skill",
      skillId: skillAId,
      name: "review",
      event: "instructions-read",
      text: sharedPart,
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      skillId: skillBId,
      name: "review",
      event: "instructions-read",
      text: sharedPart,
      textMode: "additional",
      part: "SKILL.md",
    },
    // Repeat on A only; must not affect B.
    {
      kind: "skill",
      skillId: skillAId,
      name: "review",
      event: "instructions-read",
      text: sharedPart,
      textMode: "additional",
      part: "SKILL.md",
    },
    // Replace summary on B only; must not replace A.
    {
      kind: "skill",
      skillId: skillBId,
      name: "review",
      event: "instructions-read",
      text: replacedSummaryB,
      textMode: "current",
      resident: true,
    },
    // Unload A only; B and tool remain loaded.
    {
      kind: "skill",
      skillId: skillAId,
      name: "review",
      event: "unloaded",
    },
    // Renamed display label for A keeps the same skillId bucket and text.
    {
      kind: "skill",
      skillId: skillAId,
      name: "code-review-a",
      event: "instructions-read",
      text: extraPartA,
      textMode: "additional",
      part: "notes/extra.md",
    },
    // Clearing residency on B must not clear A or tool.
    {
      kind: "skill",
      skillId: skillBId,
      name: "review",
      event: "instructions-read",
      text: replacedSummaryB,
      textMode: "current",
      resident: false,
    },
  ];

  const usage = contextUsage({ events, trace: true });
  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items.length, 3);

  const [itemA, itemB, itemTool] = usage.items;
  const assembledA = sharedSummary + sharedPart + extraPartA;
  const assembledB = replacedSummaryB;

  assert.deepEqual(itemA, {
    kind: "skill",
    skillId: skillAId,
    name: "code-review-a",
    tokens: expectedTokens(assembledA),
    loaded: false,
    resident: true,
    residentTokens: expectedTokens(sharedSummary),
    inContext: true,
  });
  assert.equal(itemA.tokens, estimateItemSize(assembledA));

  assert.deepEqual(itemB, {
    kind: "skill",
    skillId: skillBId,
    name: "review",
    tokens: expectedTokens(assembledB),
    loaded: true,
    resident: false,
    inContext: true,
  });
  assert.equal(itemB.tokens, estimateItemSize(assembledB));

  assert.deepEqual(itemTool, {
    kind: "tool",
    serverId: toolServer,
    name: "review",
    tokens: expectedTokens(toolDef),
    loaded: false,
    resident: true,
    residentTokens: expectedTokens(toolDef),
    inContext: true,
    definitionInContext: true,
  });
  assert.equal(itemTool.tokens, estimateItemSize(toolDef));

  assert.equal(usage.eventTrace.length, events.length);
  for (let i = 0; i < events.length; i += 1) {
    const row = usage.eventTrace[i];
    const event = events[i];
    assert.equal(row.position, i);
    assert.equal(row.kind, event.kind);
    assert.equal(row.name, event.name);
    assert.equal(row.event, event.event);
    if (event.kind === "skill") {
      assert.equal(row.skillId, event.skillId);
      assert.equal("serverId" in row, false);
    } else {
      assert.equal(row.serverId, event.serverId);
      assert.equal("skillId" in row, false);
    }
    assert.equal(row.tokenDelta, row.afterTokens - row.beforeTokens);
  }
  assert.equal(usage.eventTrace[5].contentEffect, "repeated");
  assert.equal(usage.eventTrace[6].contentEffect, "replaced");
  assert.equal(usage.eventTrace[8].name, "code-review-a");
  assert.equal(usage.eventTrace[8].skillId, skillAId);
  assert.equal(
    usage.eventTrace[8].beforeTokens,
    expectedTokens(sharedSummary + sharedPart),
  );
  assert.equal(usage.eventTrace[8].afterTokens, expectedTokens(assembledA));
});

test("separates named-only skill from identified skill even when strings match", () => {
  const shared = "same-id-or-name";
  const textNamed = "abcd"; // 1 token
  const textIdentified = "abcdefgh"; // 2 tokens

  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: shared,
        event: "loaded",
        text: textNamed,
      },
      {
        kind: "skill",
        skillId: shared,
        name: shared,
        event: "loaded",
        text: textIdentified,
      },
    ],
    trace: true,
  });

  assert.equal(usage.items.length, 2);
  assert.equal("skillId" in usage.items[0], false);
  assert.equal(usage.items[0].tokens, expectedTokens(textNamed));
  assert.equal(usage.items[1].skillId, shared);
  assert.equal(usage.items[1].tokens, expectedTokens(textIdentified));

  assert.equal("skillId" in usage.eventTrace[0], false);
  assert.equal(usage.eventTrace[1].skillId, shared);
});

test("keeps existing output shape for callers supplying skill names alone", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "legacy", event: "loaded", text: "12345" },
      { kind: "skill", name: "legacy", event: "unloaded" },
    ],
    trace: true,
  });

  assert.deepEqual(usage.items, [
    {
      kind: "skill",
      name: "legacy",
      tokens: 2,
      loaded: false,
      resident: false,
      inContext: true,
    },
  ]);
  assert.deepEqual(Object.keys(usage.items[0]).sort(), [
    "inContext",
    "kind",
    "loaded",
    "name",
    "resident",
    "tokens",
  ]);
  assert.equal("skillId" in usage.eventTrace[0], false);
  assert.equal("skillId" in usage.eventTrace[1], false);
});

test("rejects invalid skillId on skills and any skillId on tools", () => {
  assert.throws(
    () =>
      contextUsage({
        events: [{ kind: "skill", skillId: "", name: "a", event: "loaded" }],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      contextUsage({
        events: [{ kind: "skill", skillId: 42, name: "a", event: "loaded" }],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      contextUsage({
        events: [
          {
            kind: "tool",
            serverId: "srv",
            skillId: "not-allowed",
            name: "t",
            event: "called",
          },
        ],
      }),
    TypeError,
  );
});

test("keeps reported readings separate from events, including skillId", () => {
  const reported = [
    {
      kind: "skill",
      skillId: "github.com/example/a#skills/review",
      name: "review",
      tokens: 17,
      loaded: true,
      resident: true,
      residentTokens: 12,
    },
    {
      kind: "skill",
      skillId: "github.com/example/b#skills/review",
      name: "review",
      tokens: 9,
      loaded: false,
      resident: false,
    },
  ];
  const events = [
    {
      kind: "skill",
      skillId: "github.com/example/a#skills/review",
      name: "review",
      event: "loaded",
      text: "x".repeat(400),
    },
  ];

  const result = contextUsage({ reported, events, trace: true });
  assert.equal(result.basis, "reported");
  assert.deepEqual(result.items, reported);
  assert.notEqual(result.items[0], reported[0]);
  assert.deepEqual(result.eventTrace, []);
});

test("matches prefix replay per item with per-item rounding", () => {
  const events = [
    {
      kind: "skill",
      skillId: "repo/a#one",
      name: "helper",
      event: "loaded",
      text: "ab",
      textMode: "additional",
      part: "p1",
    },
    {
      kind: "skill",
      skillId: "repo/b#two",
      name: "helper",
      event: "loaded",
      text: "cd",
      textMode: "additional",
      part: "p1",
    },
    {
      kind: "skill",
      skillId: "repo/a#one",
      name: "helper",
      event: "instructions-read",
      text: "efg",
      textMode: "additional",
      part: "p2",
    },
    {
      kind: "skill",
      skillId: "repo/b#two",
      name: "helper",
      event: "instructions-read",
      text: "h",
      textMode: "additional",
      part: "p2",
    },
  ];

  const usage = contextUsage({ events, trace: true });
  const totalPerItem = usage.items.reduce((sum, item) => sum + item.tokens, 0);
  // Item A: "ab" + "efg" = 5 chars -> ceil(5/4) = 2
  // Item B: "cd" + "h" = 3 chars -> ceil(3/4) = 1
  // Per-item rounded sum is 3 (distinct from combined ceil(8/4) = 2).
  assert.deepEqual(
    usage.items.map((item) => [item.skillId, item.tokens]),
    [
      ["repo/a#one", 2],
      ["repo/b#two", 1],
    ],
  );
  assert.equal(totalPerItem, 3);
  assert.equal(usage.items[0].tokens, expectedTokens("abefg"));
  assert.equal(usage.items[1].tokens, expectedTokens("cdh"));
});

test("handles prototype-like skillId values safely", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        skillId: "__proto__",
        name: "shared",
        event: "loaded",
        text: "abcd",
      },
      {
        kind: "skill",
        skillId: "constructor",
        name: "shared",
        event: "loaded",
        text: "abcdefgh",
      },
    ],
  });

  assert.deepEqual(
    usage.items.map(({ skillId, tokens }) => [skillId, tokens]),
    [
      ["__proto__", 1],
      ["constructor", 2],
    ],
  );
});
