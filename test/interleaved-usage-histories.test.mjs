import test from "node:test";
import assert from "node:assert/strict";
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

function qualifiedKey(item) {
  return item.kind === "tool"
    ? `tool:${item.serverId}:${item.name}`
    : `skill::${item.name}`;
}

function buildHistories() {
  return [
    {
      key: "skill::lookup",
      events: [
        {
          kind: "skill",
          name: "lookup",
          event: "loaded",
          part: "SKILL.md",
          text: "abcd",
        },
        {
          kind: "skill",
          name: "lookup",
          event: "instructions-read",
          part: "SKILL.md",
          text: "abcd",
        },
        {
          kind: "skill",
          name: "lookup",
          event: "instructions-read",
          part: "references/notes.md",
          text: "abcd",
        },
        {
          kind: "skill",
          name: "lookup",
          event: "instructions-read",
          part: "references/notes.md",
          text: "abcd",
        },
        {
          kind: "skill",
          name: "lookup",
          event: "instructions-read",
          text: "123456789012",
          textMode: "current",
          resident: true,
        },
        {
          kind: "skill",
          name: "lookup",
          event: "instructions-read",
          text: "efgh",
          textMode: "additional",
        },
        {
          kind: "skill",
          name: "lookup",
          event: "unloaded",
        },
      ],
      // Hand-checked using ceil(codePoints / 4):
      // 4 -> 1, dup -> 1, 4+4=8 -> 2, dup -> 2, current 12 (resident) -> 3,
      // 12+4=16 (residentTokens stays 3) -> 4, retained unload -> 4.
      expected: [
        {
          kind: "skill",
          name: "lookup",
          tokens: 1,
          loaded: true,
          resident: false,
          inContext: true,
        },
        {
          kind: "skill",
          name: "lookup",
          tokens: 1,
          loaded: true,
          resident: false,
          inContext: true,
        },
        {
          kind: "skill",
          name: "lookup",
          tokens: 2,
          loaded: true,
          resident: false,
          inContext: true,
        },
        {
          kind: "skill",
          name: "lookup",
          tokens: 2,
          loaded: true,
          resident: false,
          inContext: true,
        },
        {
          kind: "skill",
          name: "lookup",
          tokens: 3,
          loaded: true,
          resident: true,
          residentTokens: 3,
          inContext: true,
        },
        {
          kind: "skill",
          name: "lookup",
          tokens: 4,
          loaded: true,
          resident: true,
          residentTokens: 3,
          inContext: true,
        },
        {
          kind: "skill",
          name: "lookup",
          tokens: 4,
          loaded: false,
          resident: true,
          residentTokens: 3,
          inContext: true,
        },
      ],
    },
    {
      key: "tool:alpha:lookup",
      events: [
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          event: "loaded",
          codeMode: true,
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          event: "called",
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          event: "definition-shown",
          text: "abcd",
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          event: "called",
          text: "abcd",
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          event: "definition-shown",
          text: "12345",
          textMode: "additional",
        },
      ],
      // Hand-checked using ceil(codePoints / 4):
      // code-mode load -> 0 (no definition), call -> 0,
      // definition "abcd" (4) -> 1, dup call -> 1, + "12345" (9) -> 3.
      expected: [
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          tokens: 0,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: false,
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          tokens: 0,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: false,
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          tokens: 1,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          tokens: 1,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "alpha",
          name: "lookup",
          tokens: 3,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
      ],
    },
    {
      key: "tool:beta:lookup",
      events: [
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          event: "loaded",
          text: "abcd",
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          event: "called",
          text: "12345",
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          event: "definition-shown",
          part: "schema.json",
          text: "abcd",
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          event: "definition-shown",
          part: "schema.json",
          text: "abcd",
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          event: "unloaded",
        },
      ],
      // Hand-checked using ceil(codePoints / 4):
      // "abcd" (4) -> 1, + "12345" (9) -> 3, + keyed "abcd" (13) -> 4,
      // dup keyed part -> 4, retained unload -> 4.
      expected: [
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          tokens: 1,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          tokens: 3,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          tokens: 4,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          tokens: 4,
          loaded: true,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "lookup",
          tokens: 4,
          loaded: false,
          resident: false,
          inContext: true,
          definitionInContext: true,
        },
      ],
    },
  ];
}

function roundRobin(histories) {
  const cursors = histories.map(() => 0);
  const combined = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let i = 0; i < histories.length; i += 1) {
      if (cursors[i] < histories[i].events.length) {
        combined.push(histories[i].events[cursors[i]]);
        cursors[i] += 1;
        progressed = true;
      }
    }
  }
  return combined;
}

function seededInterleave(histories, seed) {
  let state = seed >>> 0;
  const cursors = histories.map(() => 0);
  const combined = [];
  for (;;) {
    const active = [];
    for (let i = 0; i < histories.length; i += 1) {
      if (cursors[i] < histories[i].events.length) active.push(i);
    }
    if (active.length === 0) break;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const pick = active[state % active.length];
    combined.push(histories[pick].events[cursors[pick]]);
    cursors[pick] += 1;
  }
  return combined;
}

function assertPrefixesMatchIsolated(histories, interleaved) {
  const isolatedByKey = new Map(
    histories.map((history) => [history.key, history.expected]),
  );
  const snapshot = structuredClone(interleaved);

  for (let len = 1; len <= interleaved.length; len += 1) {
    const prefix = interleaved.slice(0, len);
    const counts = new Map();
    const firstSeenOrder = [];
    for (const event of prefix) {
      const key = qualifiedKey(event);
      if (!counts.has(key)) {
        counts.set(key, 0);
        firstSeenOrder.push(key);
      }
      counts.set(key, counts.get(key) + 1);
    }

    const usage = contextUsage({ events: prefix });
    assert.equal(usage.basis, "estimated");
    assert.equal(usage.items.length, firstSeenOrder.length);
    assert.deepEqual(
      usage.items.map((item) => qualifiedKey(item)),
      firstSeenOrder,
    );

    const byKey = new Map(
      usage.items.map((item) => [qualifiedKey(item), item]),
    );
    for (const [key, count] of counts) {
      const expected = isolatedByKey.get(key)[count - 1];
      assert.deepEqual(withoutDistances(byKey.get(key)), expected);
    }
  }

  assert.deepEqual(interleaved, snapshot);
}

test("isolated histories match hand-checked four-character estimates at every prefix", () => {
  for (const history of buildHistories()) {
    for (let len = 1; len <= history.events.length; len += 1) {
      const usage = contextUsage({ events: history.events.slice(0, len) });
      assert.equal(usage.basis, "estimated");
      assert.deepEqual(withoutDistances(usage.items), [
        history.expected[len - 1],
      ]);
    }
  }
});

test("interleaving skill and equally named tools preserves each item's prefix estimate", () => {
  const histories = buildHistories();
  const [skill, alpha, beta] = histories;

  const interleavings = [
    ["round-robin", roundRobin(histories)],
    [
      "skill-then-alpha-then-beta",
      [...skill.events, ...alpha.events, ...beta.events],
    ],
    [
      "beta-then-alpha-then-skill",
      [...beta.events, ...alpha.events, ...skill.events],
    ],
    ["seeded-17", seededInterleave(histories, 17)],
    ["seeded-2026", seededInterleave(histories, 2026)],
  ];

  for (const [label, sequence] of interleavings) {
    assert.equal(
      sequence.length,
      skill.events.length + alpha.events.length + beta.events.length,
      label,
    );
    assertPrefixesMatchIsolated(histories, sequence);
  }
});

test("neighbors never inherit resident state, residentTokens, or fragment history", () => {
  const histories = buildHistories();
  const [skill, alpha, beta] = histories;

  // Run the entire skill history (ending resident=true, residentTokens=3,
  // loaded=false, fragments "abcd", "123456789012", "efgh") before either tool.
  const usage = contextUsage({
    events: [...skill.events, ...alpha.events, ...beta.events],
  });
  assert.equal(usage.basis, "estimated");

  const byKey = new Map(usage.items.map((item) => [qualifiedKey(item), item]));
  const skillItem = byKey.get("skill::lookup");
  const alphaItem = byKey.get("tool:alpha:lookup");
  const betaItem = byKey.get("tool:beta:lookup");

  assert.equal(skillItem.resident, true);
  assert.equal(skillItem.residentTokens, 3);
  assert.equal(skillItem.loaded, false);
  assert.equal(skillItem.tokens, 4);

  // Alpha must not inherit skill's resident flag, residentTokens, or "abcd".
  assert.equal(alphaItem.resident, false);
  assert.equal("residentTokens" in alphaItem, false);
  assert.equal(alphaItem.loaded, true);
  assert.equal(alphaItem.definitionInContext, true);
  assert.equal(alphaItem.tokens, 3);

  // Beta must not inherit skill's resident flag, skill's "abcd", or alpha's "12345".
  assert.equal(betaItem.resident, false);
  assert.equal("residentTokens" in betaItem, false);
  assert.equal(betaItem.loaded, false);
  assert.equal(betaItem.inContext, true);
  assert.equal(betaItem.definitionInContext, true);
  assert.equal(betaItem.tokens, 4);
});
