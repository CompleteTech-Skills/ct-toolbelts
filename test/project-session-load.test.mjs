import assert from "node:assert/strict";
import test from "node:test";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown = name) => ({ kind: "skill", name, shown });
const tool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

function makeTools(count, tokensPerTool, server = "toolkit", prefix = "tool") {
  const shown = "x".repeat(tokensPerTool * 4);
  return Array.from({ length: count }, (_, i) =>
    tool(server, `${prefix}_${i + 1}`, shown),
  );
}

function emptySession() {
  return { loads: {}, inContext: {} };
}

function sessionWith(items, tokensPerItem) {
  const loads = { existing: items };
  const inContext = Object.fromEntries(
    items.map((item) => [
      itemKey(item),
      {
        kind: item.kind,
        name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
        tokens: tokensPerItem,
      },
    ]),
  );
  return { loads, inContext };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

test("decisions.md examples: all five proposed loads match expected scores", () => {
  const examples = [
    {
      name: "20 tools of 900 tokens at 1M",
      tools: makeTools(20, 900),
      context: { totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      capacity: 1_000_000,
      tokensUsed: 18_000,
    },
    {
      name: "20 tools of 300 tokens at 200K",
      tools: makeTools(20, 300),
      context: { totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      capacity: 200_000,
      tokensUsed: 6_000,
    },
    {
      name: "20 tools of 900 tokens at 200K",
      tools: makeTools(20, 900),
      context: { totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      capacity: 200_000,
      tokensUsed: 18_000,
    },
    {
      name: "20 tools of 300 tokens at 32K",
      tools: makeTools(20, 300),
      context: { totalContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      capacity: 32_000,
      tokensUsed: 6_000,
    },
    {
      name: "20 tools of 900 tokens at 60K free later in a session",
      tools: makeTools(20, 900),
      context: { freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      capacity: 60_000,
      tokensUsed: 18_000,
    },
  ];

  for (const example of examples) {
    const result = projectSessionLoad(
      emptySession(),
      example.tools,
      example.context,
    );

    assert.equal(result.before.itemCount, 0, example.name);
    assert.equal(result.before.tokensUsed, 0, example.name);
    assert.equal(result.before.contextCapacity, example.capacity, example.name);
    assert.equal(result.before.rawScore, 0, example.name);
    assert.equal(result.before.display, "0", example.name);
    assert.equal(result.before.level, "good", example.name);

    assert.equal(result.after.itemCount, 20, example.name);
    assert.equal(result.after.tokensUsed, example.tokensUsed, example.name);
    assert.equal(result.after.contextCapacity, example.capacity, example.name);
    assert.equal(result.after.rawScore, example.rawScore, example.name);
    assert.equal(result.after.display, example.display, example.name);
    assert.equal(result.after.level, example.level, example.name);

    assert.equal(result.delta.itemCount, 20, example.name);
    assert.equal(result.delta.tokensUsed, example.tokensUsed, example.name);
    assert.equal(result.delta.rawScore, example.rawScore, example.name);
  }
});

test("partially resident belt adds only pre-existing resident tokens to freeContext", () => {
  const allTools = makeTools(20, 900);
  const residentItems = allTools.slice(0, 10);
  const state = sessionWith(residentItems, 900);
  const residentTokens = Object.fromEntries(
    residentItems.map((item) => [itemKey(item), 900]),
  );

  // Even if the caller passes a residentTokens entry for a proposed item that
  // is not yet in the session, it must not change contextCapacity.
  const newItemKey = itemKey(allTools[10]);
  const context = {
    freeContext: 51_000,
    residentTokens: {
      ...residentTokens,
      [newItemKey]: 900,
    },
  };

  const result = projectSessionLoad(state, allTools, context);

  assert.equal(result.before.itemCount, 10);
  assert.equal(result.before.tokensUsed, 9_000);
  assert.equal(result.before.contextCapacity, 60_000);
  assert.equal(result.before.rawScore, 42.5);
  assert.equal(result.before.display, "42.5");
  assert.equal(result.before.level, "warning");

  assert.equal(result.after.itemCount, 20);
  assert.equal(result.after.tokensUsed, 18_000);
  assert.equal(result.after.contextCapacity, 60_000);
  assert.equal(result.after.rawScore, 85);
  assert.equal(result.after.display, "85");
  assert.equal(result.after.level, "strong-warning");

  assert.equal(result.delta.itemCount, 10);
  assert.equal(result.delta.tokensUsed, 9_000);
  assert.equal(result.delta.rawScore, 42.5);
});

test("merges overlapping items by itemKey and retains previously expanded text", () => {
  const expandedSkill = skill("guide", "a".repeat(1200)); // 300 tokens
  const shorterSkill = skill("guide", "a".repeat(200)); // 50 tokens
  const expandedTool = tool("docs", "search", "b".repeat(800)); // 200 tokens
  const shorterTool = tool("docs", "search", "b".repeat(100)); // 25 tokens
  const retiredExpanded = skill("retired", "r".repeat(400)); // 100 tokens

  const state = {
    loads: {
      first: [expandedSkill, expandedTool],
    },
    inContext: {
      [itemKey(expandedSkill)]: {
        kind: "skill",
        name: "guide",
        tokens: 500, // previously expanded beyond shown text
      },
      [itemKey(retiredExpanded)]: {
        kind: "skill",
        name: "retired",
        tokens: 400, // unloaded but still in context
      },
    },
  };

  const proposed = [
    shorterSkill,
    shorterTool,
    retiredExpanded,
    shorterSkill, // duplicate inside proposal itself
  ];

  const result = projectSessionLoad(state, proposed, { totalContext: 200_000 });

  assert.equal(result.before.itemCount, 3);
  assert.equal(result.before.tokensUsed, 1_100); // 500 + 200 + 400
  assert.equal(result.after.itemCount, 3);
  assert.equal(result.after.tokensUsed, 1_100); // no double count, no shrink
  assert.equal(result.delta.itemCount, 0);
  assert.equal(result.delta.tokensUsed, 0);
  assert.equal(result.delta.rawScore, 0);
});

test("same-named tools on different servers and a skill stay distinct", () => {
  const serverATool = tool("server-a", "search", "a".repeat(400)); // 100 tokens
  const serverBTool = tool("server-b", "search", "b".repeat(800)); // 200 tokens
  const sameNameSkill = skill("search", "c".repeat(200)); // 50 tokens

  const state = sessionWith([serverATool], 100);
  const result = projectSessionLoad(
    state,
    [serverATool, serverBTool, sameNameSkill],
    { totalContext: 200_000 },
  );

  assert.equal(result.before.itemCount, 1);
  assert.equal(result.before.tokensUsed, 100);
  assert.equal(result.after.itemCount, 3);
  assert.equal(result.after.tokensUsed, 350);
  assert.equal(result.delta.itemCount, 2);
  assert.equal(result.delta.tokensUsed, 250);
});

test("code mode counts only definitions actually shown in context", () => {
  const shownTool = tool("docs", "read", "r".repeat(800));
  const hiddenTool = tool("docs", "search", "s".repeat(1200));
  const newHiddenTool = tool("docs", "write", "w".repeat(1600));
  const newSkill = skill("guide", "g".repeat(400)); // 100 tokens

  const state = {
    loads: {
      base: [shownTool, hiddenTool],
    },
    inContext: {
      [itemKey(shownTool)]: {
        kind: "tool",
        name: "docs/read",
        tokens: 200,
      },
    },
  };

  const result = projectSessionLoad(
    state,
    [hiddenTool, newHiddenTool, newSkill],
    { totalContext: 200_000, codeMode: true },
  );

  assert.equal(result.before.itemCount, 1);
  assert.equal(result.before.tokensUsed, 200);
  assert.equal(result.after.itemCount, 2); // shownTool + newSkill only
  assert.equal(result.after.tokensUsed, 300); // 200 + 100
  assert.equal(result.delta.itemCount, 1);
  assert.equal(result.delta.tokensUsed, 100);
});

test("unknown capacity reports unknown scores while keeping item and token deltas", () => {
  const state = sessionWith([skill("notes", "n".repeat(400))], 100);
  const proposed = [tool("docs", "lookup", "d".repeat(800))]; // 200 tokens

  for (const context of [
    undefined,
    {},
    { totalContext: null, freeContext: null },
  ]) {
    const result = projectSessionLoad(state, proposed, context);

    assert.equal(result.before.itemCount, 1);
    assert.equal(result.before.tokensUsed, 100);
    assert.equal(result.before.contextCapacity, null);
    assert.equal(result.before.percentUsed, null);
    assert.equal(result.before.rawScore, null);
    assert.equal(result.before.display, "unknown");
    assert.equal(result.before.level, null);

    assert.equal(result.after.itemCount, 2);
    assert.equal(result.after.tokensUsed, 300);
    assert.equal(result.after.contextCapacity, null);
    assert.equal(result.after.percentUsed, null);
    assert.equal(result.after.rawScore, null);
    assert.equal(result.after.display, "unknown");
    assert.equal(result.after.level, null);

    assert.equal(result.delta.itemCount, 1);
    assert.equal(result.delta.tokensUsed, 200);
    assert.equal(result.delta.percentUsed, null);
    assert.equal(result.delta.rawScore, null);
  }
});

test("custom multiplier applies consistently to both before and after", () => {
  const existing = makeTools(10, 300); // 3,000 tokens
  const added = makeTools(10, 300, "toolkit", "extra"); // +3,000 tokens
  const state = sessionWith(existing, 300);

  const result = projectSessionLoad(state, added, {
    totalContext: 200_000,
    multiplier: 10,
  });

  // before: (10 + 10 * (3000/200000) * 100) / 2 = (10 + 15) / 2 = 12.5
  assert.equal(result.before.rawScore, 12.5);
  assert.equal(result.before.display, "12.5");
  assert.equal(result.before.level, "good");

  // after: (20 + 10 * (6000/200000) * 100) / 2 = (20 + 30) / 2 = 25
  assert.equal(result.after.rawScore, 25);
  assert.equal(result.after.display, "25");
  assert.equal(result.after.level, "warning");

  assert.equal(result.delta.rawScore, 12.5);
});

test("half-up rounding threshold crossings set level from displayed value", () => {
  const cases = [
    // (1 + 5 * (978/10000) * 100) / 2 = (1 + 48.9) / 2 = 24.95 -> rounds to 25 (warning)
    {
      name: "24.95 crosses into warning at 25",
      tokens: 978,
      capacity: 10_000,
      rawScore: 24.95,
      display: "25",
      level: "warning",
    },
    // (1 + 5 * (1978/10000) * 100) / 2 = (1 + 98.9) / 2 = 49.95 -> rounds to 50 (slow-down)
    {
      name: "49.95 crosses into slow-down at 50",
      tokens: 1978,
      capacity: 10_000,
      rawScore: 49.95,
      display: "50",
      level: "slow-down",
    },
    // (1 + 5 * (2978/10000) * 100) / 2 = (1 + 148.9) / 2 = 74.95 -> rounds to 75 (strong-warning)
    {
      name: "74.95 crosses into strong-warning at 75",
      tokens: 2978,
      capacity: 10_000,
      rawScore: 74.95,
      display: "75",
      level: "strong-warning",
    },
  ];

  for (const tc of cases) {
    const result = projectSessionLoad(
      emptySession(),
      [skill("threshold", "x".repeat(tc.tokens * 4))],
      { totalContext: tc.capacity },
    );

    assert.ok(
      Math.abs(result.after.rawScore - tc.rawScore) < 1e-12,
      `${tc.name}: rawScore ${result.after.rawScore} vs ${tc.rawScore}`,
    );
    assert.equal(result.after.display, tc.display, tc.name);
    assert.equal(result.after.level, tc.level, tc.name);
  }
});

test("inputs remain immutable when frozen", () => {
  const existing = skill("existing", "e".repeat(400));
  const proposedItem = tool("docs", "fetch", "f".repeat(800));
  const state = deepFreeze({
    loads: { constructor: [existing] },
    inContext: {
      [itemKey(existing)]: { kind: "skill", name: "existing", tokens: 100 },
    },
  });
  const proposed = deepFreeze([proposedItem]);
  const context = deepFreeze({
    freeContext: 10_000,
    residentTokens: {
      [itemKey(existing)]: 100,
      [itemKey(proposedItem)]: 200,
    },
  });

  const stateSnapshot = structuredClone(state);
  const proposedSnapshot = structuredClone(proposed);
  const contextSnapshot = structuredClone(context);

  const result = projectSessionLoad(state, proposed, context);

  assert.equal(result.before.itemCount, 1);
  assert.equal(result.before.contextCapacity, 10_100);
  assert.equal(result.after.itemCount, 2);
  assert.equal(result.after.contextCapacity, 10_100);
  assert.equal(result.delta.itemCount, 1);
  assert.equal(result.delta.tokensUsed, 200);

  assert.deepEqual(state, stateSnapshot);
  assert.deepEqual(proposed, proposedSnapshot);
  assert.deepEqual(context, contextSnapshot);
});
