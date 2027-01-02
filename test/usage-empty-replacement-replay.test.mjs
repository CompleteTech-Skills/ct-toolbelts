import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function withoutDistances(items) {
  const strip = ({
    charactersUntilNextToken: _charactersUntilNextToken,
    trailingCharactersToRemoveForOneToken:
      _trailingCharactersToRemoveForOneToken,
    ...item
  }) => item;
  return Array.isArray(items) ? items.map(strip) : strip(items);
}

function expectedTokens(text) {
  let codePoints = 0;
  for (const _ of text) {
    codePoints += 1;
  }
  return Math.ceil(codePoints / 4);
}

function assertPrefixes(events, expectedByPrefix, label) {
  assert.equal(expectedByPrefix.length, events.length);
  const snapshot = structuredClone(events);
  for (let length = 1; length <= events.length; length += 1) {
    const usage = contextUsage({ events: events.slice(0, length) });
    assert.equal(usage.basis, "estimated", `${label} prefix ${length} basis`);
    assert.deepEqual(
      withoutDistances(usage.items),
      expectedByPrefix[length - 1],
      `${label} prefix ${length}`,
    );
  }
  assert.deepEqual(events, snapshot, `${label} events must not be mutated`);
}

test("skill summary and instructions clear on empty current text and recount on replay", () => {
  const summary = "Skill📋sum";
  const partA = "Step 1: check✅";
  const partB = "Step 2: verify🔍";
  const summaryTokens = expectedTokens(summary);
  const summaryPlusA = expectedTokens(summary + partA);
  const allTokens = expectedTokens(summary + partA + partB);

  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: summary,
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: partA,
      part: "steps-a",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: partB,
      part: "steps-b",
      textMode: "additional",
    },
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
      text: summary,
      part: "summary",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: partA,
      part: "steps-a",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: partB,
      part: "steps-b",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "current",
      resident: false,
    },
  ];

  const base = { kind: "skill", name: "guide" };
  const expected = [
    [
      {
        ...base,
        tokens: summaryTokens,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: summaryPlusA,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: summaryPlusA,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: allTokens,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: false,
      },
    ],
    [
      {
        ...base,
        tokens: summaryTokens,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: summaryPlusA,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: allTokens,
        loaded: true,
        resident: true,
        residentTokens: summaryTokens,
        inContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: 0,
        loaded: true,
        resident: false,
        inContext: false,
      },
    ],
  ];

  assertPrefixes(events, expected, "skill replay");
});

test("code-mode tool definition clears on empty current text and restores on lookup in parts", () => {
  const schema = "schema:{q:str}🧩";
  const examples = "examples:[run]🚀";
  const schemaTokens = expectedTokens(schema);
  const fullTokens = expectedTokens(schema + examples);

  const events = [
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: schema,
      part: "schema",
      textMode: "additional",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: examples,
      part: "examples",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: schema,
      part: "schema",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: examples,
      part: "examples",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "current",
      resident: true,
    },
  ];

  const base = { kind: "tool", serverId: "docs", name: "lookup" };
  const expected = [
    [
      {
        ...base,
        tokens: 0,
        loaded: true,
        resident: false,
        inContext: true,
        definitionInContext: false,
      },
    ],
    [
      {
        ...base,
        tokens: schemaTokens,
        loaded: true,
        resident: true,
        residentTokens: schemaTokens,
        inContext: true,
        definitionInContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: schemaTokens,
        loaded: true,
        resident: true,
        residentTokens: schemaTokens,
        inContext: true,
        definitionInContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: fullTokens,
        loaded: true,
        resident: true,
        residentTokens: schemaTokens,
        inContext: true,
        definitionInContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: schemaTokens,
        inContext: false,
        definitionInContext: false,
      },
    ],
    [
      {
        ...base,
        tokens: schemaTokens,
        loaded: true,
        resident: true,
        residentTokens: schemaTokens,
        inContext: true,
        definitionInContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: fullTokens,
        loaded: true,
        resident: true,
        residentTokens: schemaTokens,
        inContext: true,
        definitionInContext: true,
      },
    ],
    [
      {
        ...base,
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: 0,
        inContext: false,
        definitionInContext: false,
      },
    ],
  ];

  assertPrefixes(events, expected, "code-mode lookup replay");
});

test("empty additional fragment control leaves occupancy and deduplication intact", () => {
  const body = "alpha😀beta";
  const bodyTokens = expectedTokens(body);

  const skillControl = contextUsage({
    events: [
      {
        kind: "skill",
        name: "notes",
        event: "loaded",
        text: body,
        resident: true,
      },
      {
        kind: "skill",
        name: "notes",
        event: "instructions-read",
        text: "",
        textMode: "additional",
      },
      {
        kind: "skill",
        name: "notes",
        event: "instructions-read",
        text: body,
        textMode: "additional",
      },
    ],
  });
  assert.deepEqual(withoutDistances(skillControl.items), [
    {
      kind: "skill",
      name: "notes",
      tokens: bodyTokens,
      loaded: true,
      resident: true,
      residentTokens: bodyTokens,
      inContext: true,
    },
  ]);

  const toolControl = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "srv",
        name: "fetch",
        event: "definition-shown",
        text: body,
        part: "def",
        resident: true,
      },
      {
        kind: "tool",
        serverId: "srv",
        name: "fetch",
        event: "definition-shown",
        text: "",
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId: "srv",
        name: "fetch",
        event: "definition-shown",
        text: body,
        part: "def",
        textMode: "additional",
      },
    ],
  });
  assert.deepEqual(withoutDistances(toolControl.items), [
    {
      kind: "tool",
      serverId: "srv",
      name: "fetch",
      tokens: bodyTokens,
      loaded: false,
      resident: true,
      residentTokens: bodyTokens,
      inContext: true,
      definitionInContext: true,
    },
  ]);
});

test("same-named tools on different servers stay independent across empty replacement and replay", () => {
  const alphaPart1 = "alpha-one✨";
  const alphaPart2 = "alpha-two";
  const betaText = "beta-full-def🎯";
  const alphaInitial = expectedTokens(alphaPart1);
  const alphaCombined = expectedTokens(alphaPart1 + alphaPart2);
  const betaTokens = expectedTokens(betaText);

  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "loaded",
      text: alphaPart1,
      part: "p1",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "loaded",
      text: betaText,
      part: "p1",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "definition-shown",
      text: alphaPart1,
      part: "p1",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "search",
      event: "definition-shown",
      text: alphaPart2,
      part: "p2",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "search",
      event: "definition-shown",
      text: betaText,
      part: "p1",
      textMode: "additional",
    },
  ];

  const alphaBase = { kind: "tool", serverId: "alpha", name: "search" };
  const betaBase = { kind: "tool", serverId: "beta", name: "search" };
  const betaRow = {
    ...betaBase,
    tokens: betaTokens,
    loaded: true,
    resident: false,
    inContext: true,
    definitionInContext: true,
  };

  assertPrefixes(
    events,
    [
      [
        {
          ...alphaBase,
          tokens: alphaInitial,
          loaded: true,
          resident: true,
          residentTokens: alphaInitial,
          inContext: true,
          definitionInContext: true,
        },
      ],
      [
        {
          ...alphaBase,
          tokens: alphaInitial,
          loaded: true,
          resident: true,
          residentTokens: alphaInitial,
          inContext: true,
          definitionInContext: true,
        },
        betaRow,
      ],
      [
        {
          ...alphaBase,
          tokens: 0,
          loaded: true,
          resident: true,
          residentTokens: alphaInitial,
          inContext: false,
          definitionInContext: false,
        },
        betaRow,
      ],
      [
        {
          ...alphaBase,
          tokens: alphaInitial,
          loaded: true,
          resident: true,
          residentTokens: alphaInitial,
          inContext: true,
          definitionInContext: true,
        },
        betaRow,
      ],
      [
        {
          ...alphaBase,
          tokens: alphaCombined,
          loaded: true,
          resident: true,
          residentTokens: alphaInitial,
          inContext: true,
          definitionInContext: true,
        },
        betaRow,
      ],
      [
        {
          ...alphaBase,
          tokens: alphaCombined,
          loaded: true,
          resident: true,
          residentTokens: alphaInitial,
          inContext: true,
          definitionInContext: true,
        },
        betaRow,
      ],
    ],
    "same-named tools",
  );
});

test("unload retains text and resident measurement until empty current clear; fresh session starts empty", () => {
  const intro = "intro-text🌿";
  const detail = "detail-body🔥";
  const introTokens = expectedTokens(intro);
  const fullTokens = expectedTokens(intro + detail);

  const events = [
    {
      kind: "skill",
      name: "checklist",
      event: "loaded",
      text: intro,
      part: "intro",
      resident: true,
    },
    {
      kind: "skill",
      name: "checklist",
      event: "instructions-read",
      text: detail,
      part: "detail",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "checklist",
      event: "unloaded",
    },
    {
      kind: "skill",
      name: "checklist",
      event: "instructions-read",
      text: detail,
      part: "detail",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "checklist",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "checklist",
      event: "instructions-read",
      text: intro,
      part: "intro",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "checklist",
      event: "instructions-read",
      text: detail,
      part: "detail",
      textMode: "additional",
    },
  ];

  const base = { kind: "skill", name: "checklist" };
  assertPrefixes(
    events,
    [
      [
        {
          ...base,
          tokens: introTokens,
          loaded: true,
          resident: true,
          residentTokens: introTokens,
          inContext: true,
        },
      ],
      [
        {
          ...base,
          tokens: fullTokens,
          loaded: true,
          resident: true,
          residentTokens: introTokens,
          inContext: true,
        },
      ],
      [
        {
          ...base,
          tokens: fullTokens,
          loaded: false,
          resident: true,
          residentTokens: introTokens,
          inContext: true,
        },
      ],
      [
        {
          ...base,
          tokens: fullTokens,
          loaded: false,
          resident: true,
          residentTokens: introTokens,
          inContext: true,
        },
      ],
      [
        {
          ...base,
          tokens: 0,
          loaded: false,
          resident: true,
          residentTokens: introTokens,
          inContext: false,
        },
      ],
      [
        {
          ...base,
          tokens: introTokens,
          loaded: false,
          resident: true,
          residentTokens: introTokens,
          inContext: true,
        },
      ],
      [
        {
          ...base,
          tokens: fullTokens,
          loaded: false,
          resident: true,
          residentTokens: introTokens,
          inContext: true,
        },
      ],
    ],
    "unload with retained text",
  );

  assert.deepEqual(contextUsage({ events: [] }), {
    basis: "estimated",
    items: [],
  });

  const fresh = contextUsage({
    events: events.slice(5),
  });
  assert.deepEqual(
    { basis: fresh.basis, items: withoutDistances(fresh.items) },
    {
      basis: "estimated",
      items: [
        {
          ...base,
          tokens: fullTokens,
          loaded: false,
          resident: false,
          inContext: true,
        },
      ],
    },
  );
});
