import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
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

test("reported usage, including an empty list, takes precedence", () => {
  const items = [
    { kind: "skill", name: "given", tokens: 7, loaded: true, resident: true },
  ];
  assert.deepEqual(contextUsage({ reported: items, events: [] }), {
    basis: "reported",
    items: items.map((item) => ({
      ...item,
      charactersUntilNextToken: null,
      trailingCharactersToRemoveForOneToken: null,
    })),
  });
  assert.deepEqual(
    contextUsage({
      reported: [],
      events: [
        { kind: "tool", serverId: "server", name: "x", event: "called" },
      ],
    }),
    {
      basis: "reported",
      items: [],
    },
  );
});

test("estimates each distinct shown text once per item", () => {
  const description = "skill description";
  const instructions = "complete skill instructions";
  const definition = "looked up tool fields";
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "writer", event: "loaded", text: description },
      {
        kind: "skill",
        name: "writer",
        event: "instructions-read",
        text: instructions,
      },
      {
        kind: "tool",
        serverId: "server",
        name: "search",
        event: "definition-shown",
        text: definition,
      },
      {
        kind: "tool",
        serverId: "server",
        name: "search",
        event: "called",
        text: definition,
      },
      {
        kind: "skill",
        name: "writer",
        event: "instructions-read",
        text: instructions,
      },
    ],
  });
  assert.equal(usage.basis, "estimated");
  assert.deepEqual(
    usage.items.map(({ kind, name, tokens }) => ({ kind, name, tokens })),
    [
      {
        kind: "skill",
        name: "writer",
        tokens: estimateItemSize(description + instructions),
      },
      { kind: "tool", name: "search", tokens: estimateItemSize(definition) },
    ],
  );
});

test("keeps first-seen order and lists an undefined called tool at zero tokens", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "first", event: "loaded" },
      { kind: "tool", serverId: "server", name: "unknown", event: "called" },
      { kind: "skill", name: "first", event: "unloaded" },
    ],
  });
  assert.deepEqual(withoutDistances(usage.items), [
    {
      kind: "skill",
      name: "first",
      tokens: 0,
      loaded: false,
      resident: false,
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "server",
      name: "unknown",
      tokens: 0,
      loaded: false,
      resident: false,
      inContext: false,
      definitionInContext: false,
    },
  ]);
});

test("unloading preserves tokens and reloading changes only loaded state", () => {
  const text = "some instructions";
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "skill", event: "loaded", text },
      { kind: "skill", name: "skill", event: "unloaded" },
      { kind: "skill", name: "skill", event: "loaded", text },
    ],
  });
  assert.deepEqual(withoutDistances(usage.items), [
    {
      kind: "skill",
      name: "skill",
      tokens: estimateItemSize(text),
      loaded: true,
      resident: false,
      inContext: true,
    },
  ]);
});

test("keeps a skill and tool with the same name separate", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "same", event: "loaded", text: "skill" },
      {
        kind: "tool",
        serverId: "server",
        name: "same",
        event: "definition-shown",
        text: "tool",
      },
    ],
  });
  assert.deepEqual(
    usage.items.map(({ kind, name }) => [kind, name]),
    [
      ["skill", "same"],
      ["tool", "same"],
    ],
  );
});

test("handles prototype-like names as ordinary item names", () => {
  const usage = contextUsage({
    events: [
      { kind: "tool", serverId: "server", name: "__proto__", event: "called" },
      { kind: "skill", name: "constructor", event: "loaded" },
    ],
  });
  assert.deepEqual(
    usage.items.map(({ name }) => name),
    ["__proto__", "constructor"],
  );
});

test("rejects unknown kinds and event names", () => {
  assert.throws(
    () =>
      contextUsage({ events: [{ kind: "other", name: "x", event: "called" }] }),
    TypeError,
  );
  assert.throws(
    () =>
      contextUsage({
        events: [
          { kind: "tool", serverId: "server", name: "x", event: "shown" },
        ],
      }),
    TypeError,
  );
});

test("does not mutate the supplied events", () => {
  const events = [
    {
      kind: "tool",
      serverId: "server",
      name: "tool",
      event: "called",
      text: "call",
    },
  ];
  const snapshot = structuredClone(events);
  contextUsage({ events });
  assert.deepEqual(events, snapshot);
});

test("rounds combined fragments once and replaces expanded context", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "fragments", event: "loaded", text: "a" },
      {
        kind: "skill",
        name: "fragments",
        event: "instructions-read",
        text: "b",
      },
      { kind: "skill", name: "expanded", event: "loaded", text: "abcd" },
      {
        kind: "skill",
        name: "expanded",
        event: "instructions-read",
        text: "abcdefgh",
        textMode: "current",
      },
      { kind: "skill", name: "revised", event: "loaded", text: "old text" },
      {
        kind: "skill",
        name: "revised",
        event: "instructions-read",
        text: "new",
        textMode: "current",
      },
    ],
  });
  assert.deepEqual(
    usage.items.map((item) => item.tokens),
    [1, 2, 1],
  );
});

test("retained unloaded context contributes to score alongside new loads", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "old",
        event: "loaded",
        text: "abcd",
        resident: true,
      },
      { kind: "skill", name: "old", event: "unloaded" },
    ],
  });
  assert.equal(usage.items[0].loaded, false);
  const result = calculateLoadScore({
    items: [...usage.items, { kind: "tool", tokens: 3, loaded: true }],
    freeContext: 99,
  });
  assert.equal(result.itemCount, 2);
  assert.equal(result.tokensUsed, 4);
  assert.equal(result.contextCapacity, 100);
  assert.equal(result.display, "11");
});

test("separates identically named tools by server and load state", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "one",
        name: "search",
        event: "loaded",
        text: "abcd",
      },
      {
        kind: "tool",
        serverId: "two",
        name: "search",
        event: "loaded",
        text: "abcdefgh",
      },
      { kind: "tool", serverId: "one", name: "search", event: "unloaded" },
    ],
  });
  assert.deepEqual(
    usage.items.map(({ serverId, name, tokens, loaded }) => [
      serverId,
      name,
      tokens,
      loaded,
    ]),
    [
      ["one", "search", 1, false],
      ["two", "search", 2, true],
    ],
  );
  const score = calculateLoadScore({ items: usage.items, totalContext: 100 });
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 3);
  assert.throws(
    () =>
      contextUsage({
        events: [{ kind: "tool", name: "search", event: "called" }],
      }),
    TypeError,
  );
});

test("additional overlapping fragments remain distinct and snapshots replace them", () => {
  const events = [
    { kind: "skill", name: "x", event: "loaded", text: "abcd" },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "abcdef",
      textMode: "additional",
    },
    { kind: "skill", name: "x", event: "instructions-read", text: "bc" },
  ];
  assert.equal(contextUsage({ events: events.slice(0, 2) }).items[0].tokens, 2);
  assert.equal(contextUsage({ events }).items[0].tokens, 3);
  events.push({
    kind: "skill",
    name: "x",
    event: "instructions-read",
    text: "abcdefgh",
    textMode: "current",
  });
  assert.equal(contextUsage({ events }).items[0].tokens, 2);
});

test("scores measured residents and new loads once, including reported items", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "new", event: "loaded", text: "x".repeat(400) },
    ],
  });
  const score = calculateLoadScore({ items: usage.items, freeContext: 1000 });
  assert.equal(score.contextCapacity, 1000);
  assert.equal(score.tokensUsed, 100);
  assert.equal(score.display, "25.5");
  assert.equal(score.level, "warning");
  const mixed = contextUsage({
    events: [
      {
        kind: "skill",
        name: "old",
        event: "loaded",
        text: "x".repeat(40),
        resident: true,
      },
      { kind: "skill", name: "old", event: "unloaded" },
      { kind: "skill", name: "new", event: "loaded", text: "x".repeat(80) },
      { kind: "skill", name: "new", event: "unloaded" },
    ],
  });
  const result = calculateLoadScore({ items: mixed.items, freeContext: 90 });
  assert.equal(result.contextCapacity, 100);
  assert.equal(result.itemCount, 2);
  assert.equal(result.tokensUsed, 30);
  assert.equal(result.display, "76");
  const reported = contextUsage({
    reported: [
      {
        kind: "skill",
        name: "new",
        tokens: 100,
        loaded: true,
        resident: false,
      },
    ],
    events: [],
  });
  assert.equal(
    calculateLoadScore({ items: reported.items, freeContext: 1000 }).display,
    "25.5",
  );
});

test("keeps measurement-time resident tokens across additions and replacements", () => {
  for (const [text, textMode, current] of [
    ["y".repeat(80), "additional", 30],
    ["y".repeat(120), "current", 30],
    ["y".repeat(8), "current", 2],
  ]) {
    const usage = contextUsage({
      events: [
        {
          kind: "skill",
          name: "old",
          event: "loaded",
          text: "x".repeat(40),
          resident: true,
        },
        {
          kind: "skill",
          name: "old",
          event: "instructions-read",
          text,
          textMode,
        },
      ],
    });
    assert.equal(usage.items[0].residentTokens, 10);
    const result = calculateLoadScore({ items: usage.items, freeContext: 90 });
    assert.equal(result.tokensUsed, current);
    assert.equal(result.contextCapacity, 100);
    if (current === 30) {
      assert.equal(result.display, "75.5");
      assert.equal(result.level, "strong-warning");
    }
    const mixed = calculateLoadScore({
      items: [...usage.items, { kind: "tool", tokens: 5, loaded: true }],
      freeContext: 90,
    });
    assert.equal(mixed.itemCount, 2);
    assert.equal(mixed.tokensUsed, current + 5);
    assert.equal(mixed.contextCapacity, 100);
  }
});

test("accepts measured reported totals and refreshes explicit measurement markers", () => {
  const reported = contextUsage({
    reported: [
      {
        kind: "skill",
        name: "s",
        tokens: 30,
        loaded: true,
        resident: true,
        residentTokens: 10,
      },
    ],
    events: [],
  });
  assert.equal(
    calculateLoadScore({ items: reported.items, freeContext: 90 }).display,
    "75.5",
  );
  assert.throws(
    () =>
      calculateLoadScore({
        items: [{ ...reported.items[0], residentTokens: -1 }],
        freeContext: 90,
      }),
    RangeError,
  );
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "s",
        event: "loaded",
        text: "x".repeat(40),
        resident: true,
      },
      {
        kind: "skill",
        name: "s",
        event: "instructions-read",
        text: "y".repeat(80),
        resident: true,
      },
      {
        kind: "skill",
        name: "s",
        event: "instructions-read",
        text: "z".repeat(40),
      },
    ],
  });
  assert.equal(usage.items[0].residentTokens, 30);
  assert.equal(
    calculateLoadScore({ items: usage.items, freeContext: 70 }).contextCapacity,
    100,
  );
});

test("counts ordinary tools but waits for code-mode and unknown definitions", () => {
  const events = [
    {
      kind: "tool",
      serverId: "s",
      name: "code",
      event: "loaded",
      codeMode: true,
    },
    { kind: "tool", serverId: "s", name: "code", event: "loaded" },
    { kind: "tool", serverId: "s", name: "unknown", event: "called" },
  ];
  const absent = contextUsage({ events });
  assert.deepEqual(
    absent.items.map((item) => item.definitionInContext),
    [false, false],
  );
  assert.equal(
    calculateLoadScore({ items: absent.items, totalContext: 100 }).display,
    "0",
  );
  events.push({
    kind: "tool",
    serverId: "s",
    name: "ordinary",
    event: "loaded",
  });
  events.push({
    kind: "tool",
    serverId: "s",
    name: "code",
    event: "definition-shown",
    text: "abcd",
  });
  const shown = contextUsage({ events });
  const score = calculateLoadScore({ items: shown.items, totalContext: 100 });
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 1);
  assert.equal(score.display, "3.5");
});

test("cleared snapshots remove current context but retain measured capacity", () => {
  for (const kind of ["skill", "tool"]) {
    const identity = kind === "tool" ? { kind, serverId: "s" } : { kind };
    const usage = contextUsage({
      events: [
        {
          ...identity,
          name: "old",
          event: "loaded",
          text: "abcd",
          resident: true,
        },
        {
          ...identity,
          name: "old",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
        { kind: "skill", name: "new", event: "loaded", text: "abcdefgh" },
      ],
    });
    assert.equal(usage.items[0].inContext, false);
    if (kind === "tool")
      assert.equal(usage.items[0].definitionInContext, false);
    const empty = calculateLoadScore({
      items: usage.items.slice(0, 1),
      totalContext: 100,
    });
    assert.equal(empty.itemCount, 0);
    assert.equal(empty.display, "0");
    const mixed = calculateLoadScore({ items: usage.items, freeContext: 99 });
    assert.equal(mixed.contextCapacity, 100);
    assert.equal(mixed.itemCount, 1);
    assert.equal(mixed.tokensUsed, 2);
    assert.equal(mixed.display, "5.5");
  }
});

test("snapshots retain identities of represented fragments and discard removed ones", () => {
  const events = [
    { kind: "skill", name: "x", event: "loaded", text: "abcd" },
    {
      kind: "skill",
      name: "x",
      event: "instructions-read",
      text: "abcdefgh",
      textMode: "current",
    },
    { kind: "skill", name: "x", event: "instructions-read", text: "abcd" },
  ];
  assert.equal(contextUsage({ events }).items[0].tokens, 2);
  events.push({
    kind: "skill",
    name: "x",
    event: "instructions-read",
    text: "new",
    textMode: "current",
  });
  events.push({
    kind: "skill",
    name: "x",
    event: "instructions-read",
    text: "abcd",
  });
  assert.equal(contextUsage({ events }).items[0].tokens, 2);
});

test("unlisted residents combine with measured and new observed items", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "old",
        event: "loaded",
        text: "x".repeat(40),
        resident: true,
      },
      { kind: "skill", name: "new", event: "loaded", text: "y".repeat(80) },
    ],
  });
  const score = calculateLoadScore({
    items: usage.items,
    freeContext: 70,
    residentTokens: 20,
    residentCount: 2,
  });
  assert.equal(score.contextCapacity, 100);
  assert.equal(score.itemCount, 4);
  assert.equal(score.tokensUsed, 50);
  assert.equal(score.display, "127");
  for (const input of [
    { residentTokens: 1 },
    { residentCount: 1 },
    { residentTokens: 1, residentCount: 0 },
    { residentTokens: 1, residentCount: 0.5 },
  ]) {
    assert.throws(
      () => calculateLoadScore({ items: [], ...input }),
      RangeError,
    );
  }
});
