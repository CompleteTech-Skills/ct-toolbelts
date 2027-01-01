import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

/**
 * Compute expected load score fields independently with exact BigInt
 * arithmetic and half-up rounding to one decimal place.
 */
function independentScore({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  if (capacity === null || capacity === 0) {
    return {
      itemCount: count,
      tokensUsed: tokens,
      contextCapacity: capacity,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (count + (multiplierNum / multiplierDen) * (tokens / capacity) * 100) / 2
  const num = c * multiplierDen * cap + 100n * multiplierNum * t;
  const den = 2n * multiplierDen * cap;
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed: (tokens / capacity) * 100,
    rawScore: Number(num) / Number(den),
    display,
    level,
  };
}

function assertScoreMatches(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  if (expected.percentUsed === null) {
    assert.equal(actual.percentUsed, null, `${label}: percentUsed`);
  } else {
    assert.ok(
      Math.abs(actual.percentUsed - expected.percentUsed) <= 1e-12,
      `${label}: percentUsed expected ${expected.percentUsed}, got ${actual.percentUsed}`,
    );
  }
  if (expected.rawScore === null) {
    assert.equal(actual.rawScore, null, `${label}: rawScore`);
  } else {
    assert.ok(
      Math.abs(actual.rawScore - expected.rawScore) <= 1e-12,
      `${label}: rawScore expected ${expected.rawScore}, got ${actual.rawScore}`,
    );
  }
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

/** Build a LoadedItem tool whose shown text estimates to exact `tokenCount`. */
function makeTool(server, name, tokenCount) {
  // estimateItemSize counts Unicode code points / 4, rounded up.
  const shown = "a".repeat(tokenCount * 4);
  return { kind: "tool", server, name, shown };
}

/**
 * Distribute `totalTokens` evenly across `count` items, putting any remainder
 * on the earliest items.
 */
function evenTokenSizes(count, totalTokens) {
  const base = Math.floor(totalTokens / count);
  const rem = totalTokens % count;
  return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

/**
 * Build three equivalent 20-tool session states from the given 20 token sizes:
 *   1. singleServer: 1 server with 20 tools
 *   2. unevenGroups: 4 servers with counts [1, 3, 6, 10]
 *   3. repeatedShortNames: 5 servers each with the same 4 short names
 */
function buildGroupedSessions(tokenSizes) {
  assert.equal(tokenSizes.length, 20, "expected exactly 20 tool sizes");

  const singleItems = tokenSizes.map((tokens, i) =>
    makeTool("mono", `tool_${String(i + 1).padStart(2, "0")}`, tokens),
  );

  const unevenSpec = [
    { server: "solo", count: 1 },
    { server: "trio", count: 3 },
    { server: "hex", count: 6 },
    { server: "deca", count: 10 },
  ];
  const unevenItems = [];
  let offset = 0;
  for (const group of unevenSpec) {
    for (let i = 0; i < group.count; i += 1) {
      unevenItems.push(
        makeTool(group.server, `op_${i + 1}`, tokenSizes[offset + i]),
      );
    }
    offset += group.count;
  }

  const servers = ["alpha", "beta", "gamma", "delta", "epsilon"];
  const shortNames = ["search", "read", "write", "delete"];
  const repeatedItems = [];
  offset = 0;
  for (const server of servers) {
    for (const shortName of shortNames) {
      repeatedItems.push(makeTool(server, shortName, tokenSizes[offset]));
      offset += 1;
    }
  }

  return [
    {
      name: "singleServer",
      groupCount: 1,
      state: { loads: { belt: singleItems }, inContext: {} },
    },
    {
      name: "unevenGroups",
      groupCount: unevenSpec.length,
      state: { loads: { belt: unevenItems }, inContext: {} },
    },
    {
      name: "repeatedShortNames",
      groupCount: servers.length,
      state: { loads: { belt: repeatedItems }, inContext: {} },
    },
  ];
}

const DOCUMENTED_EXAMPLES = [
  {
    label: "20 tools of 900 tokens, 1M at start",
    count: 20,
    tokensPerTool: 900,
    context: { totalContext: 1_000_000 },
    capacity: 1_000_000,
    expectedRaw: 14.5,
    expectedDisplay: "14.5",
    expectedLevel: "good",
  },
  {
    label: "20 tools of 300 tokens, 200K at start",
    count: 20,
    tokensPerTool: 300,
    context: { totalContext: 200_000 },
    capacity: 200_000,
    expectedRaw: 17.5,
    expectedDisplay: "17.5",
    expectedLevel: "good",
  },
  {
    label: "20 tools of 900 tokens, 200K at start",
    count: 20,
    tokensPerTool: 900,
    context: { totalContext: 200_000 },
    capacity: 200_000,
    expectedRaw: 32.5,
    expectedDisplay: "32.5",
    expectedLevel: "warning",
  },
  {
    label: "20 tools of 300 tokens, 32K at start",
    count: 20,
    tokensPerTool: 300,
    context: { totalContext: 32_000 },
    capacity: 32_000,
    expectedRaw: 56.875,
    expectedDisplay: "56.9",
    expectedLevel: "slow-down",
  },
  {
    label: "20 tools of 900 tokens, 60K free later in session",
    count: 20,
    tokensPerTool: 900,
    context: { freeContext: 60_000 },
    capacity: 60_000,
    expectedRaw: 85,
    expectedDisplay: "85",
    expectedLevel: "strong-warning",
  },
];

test("five documented score examples match independent calculation and session conversion", () => {
  for (const example of DOCUMENTED_EXAMPLES) {
    const totalTokens = example.count * example.tokensPerTool;
    const expected = independentScore({
      count: example.count,
      tokens: totalTokens,
      capacity: example.capacity,
    });
    assert.equal(expected.rawScore, example.expectedRaw, example.label);
    assert.equal(expected.display, example.expectedDisplay, example.label);
    assert.equal(expected.level, example.expectedLevel, example.label);

    const directInput = {
      items: Array.from({ length: example.count }, () => ({
        kind: "tool",
        tokens: example.tokensPerTool,
        loaded: true,
      })),
      ...example.context,
    };
    assertScoreMatches(
      calculateLoadScore(directInput),
      expected,
      `${example.label} (direct)`,
    );

    const sessionState = {
      loads: {
        belt: Array.from({ length: example.count }, (_, i) =>
          makeTool("docs", `t${i + 1}`, example.tokensPerTool),
        ),
      },
      inContext: {},
    };
    const converted = toSessionScoreInput(sessionState, example.context);
    assert.equal(converted.items.length, example.count, example.label);
    assertScoreMatches(
      calculateLoadScore(converted),
      expected,
      `${example.label} (converted)`,
    );
    assertScoreMatches(
      scoreSession(sessionState, example.context),
      expected,
      `${example.label} (scoreSession)`,
    );
  }
});

test("equivalent 20-tool loads score identically across single, uneven, and repeated-name server groups", () => {
  for (const example of DOCUMENTED_EXAMPLES) {
    const sizes = Array.from(
      { length: example.count },
      () => example.tokensPerTool,
    );
    const totalTokens = example.count * example.tokensPerTool;
    const expected = independentScore({
      count: example.count,
      tokens: totalTokens,
      capacity: example.capacity,
    });
    const groupings = buildGroupedSessions(sizes);

    let baseline = null;
    for (const grouping of groupings) {
      const snapshot = structuredClone(grouping.state);
      const input = toSessionScoreInput(grouping.state, example.context);
      assert.equal(
        input.items.length,
        20,
        `${example.label} / ${grouping.name}: must count 20 individual tools, not ${grouping.groupCount} groups`,
      );
      const actual = calculateLoadScore(input);
      assertScoreMatches(
        actual,
        expected,
        `${example.label} / ${grouping.name}`,
      );
      assert.deepEqual(
        scoreSession(grouping.state, example.context),
        actual,
        `${example.label} / ${grouping.name}: scoreSession parity`,
      );
      assert.deepEqual(
        grouping.state,
        snapshot,
        `${example.label} / ${grouping.name}: state must not mutate`,
      );
      if (baseline === null) {
        baseline = actual;
      } else {
        assert.deepEqual(
          actual,
          baseline,
          `${example.label}: ${grouping.name} must match singleServer`,
        );
      }
    }
  }
});

test("uneven per-tool token distributions stay identical across server groupings", () => {
  const sizes = Array.from({ length: 20 }, (_, i) => 110 + i * 20);
  const totalTokens = sizes.reduce((sum, n) => sum + n, 0); // 6000
  assert.equal(totalTokens, 6000);

  const expected = independentScore({
    count: 20,
    tokens: totalTokens,
    capacity: 32_000,
  });
  const groupings = buildGroupedSessions(sizes);
  for (const grouping of groupings) {
    const input = toSessionScoreInput(grouping.state, {
      totalContext: 32_000,
    });
    assert.equal(input.items.length, 20, grouping.name);
    assertScoreMatches(
      calculateLoadScore(input),
      expected,
      `uneven sizes / ${grouping.name}`,
    );
  }
});

test("duplicate qualified tool loaded in two belts counts once without double counting", () => {
  const shared = makeTool("alpha", "read", 300);
  const largerShared = makeTool("alpha", "read", 450);
  const other = makeTool("beta", "read", 300);
  const state = {
    loads: {
      beltA: [shared, other],
      beltB: [largerShared],
    },
    inContext: {},
  };

  const input = toSessionScoreInput(state, { totalContext: 32_000 });
  assert.equal(input.items.length, 2);
  const expected = independentScore({
    count: 2,
    tokens: 450 + 300,
    capacity: 32_000,
  });
  assertScoreMatches(
    calculateLoadScore(input),
    expected,
    "shared qualified identity counts once at larger size",
  );
});

test("hiding definitions and retaining unloaded items respects qualified identity and resident capacity", () => {
  const sizes = evenTokenSizes(20, 6000); // 300 tokens each
  const grouping = buildGroupedSessions(sizes).find(
    (g) => g.name === "repeatedShortNames",
  );
  const baseTools = grouping.state.loads.belt;

  // Choose qualified identities by server/shortName so siblings sharing the
  // same short name remain unaffected.
  const hiddenLoadedKeys = [
    "tool:alpha/read",
    "tool:beta/read",
    "tool:gamma/write",
  ];
  const retainedAfterUnloadKeys = ["tool:delta/search", "tool:epsilon/delete"];
  const droppedAfterUnloadKeys = ["tool:alpha/delete", "tool:beta/write"];
  const capacityOnlyKey = "tool:zeta/read";

  const retainedSet = new Set(retainedAfterUnloadKeys);
  const droppedSet = new Set(droppedAfterUnloadKeys);
  const hiddenSet = new Set(hiddenLoadedKeys);

  // Build inContext entries for tools that will remain after unload.
  const inContext = {};
  for (const item of baseTools) {
    const key = itemKey(item);
    if (retainedSet.has(key)) {
      inContext[key] = {
        kind: "tool",
        name: `${item.server}/${item.name}`,
        tokens: 300,
      };
    }
  }

  let state = {
    loads: { belt: baseTools },
    inContext,
  };

  // Unload the four selected tools one by one using planUnload.
  for (const key of [...retainedAfterUnloadKeys, ...droppedAfterUnloadKeys]) {
    const plan = planUnload(state, key);
    state = { loads: plan.loads, inContext: state.inContext };
  }

  // Remaining loaded tools: 20 - 4 = 16.
  // Hidden among loaded: 3 (alpha/read, beta/read, gamma/write).
  // Visible loaded: 13.
  // Retained inContext after unload: 2 (delta/search, epsilon/delete).
  // Total counted items: 13 + 2 = 15, tokens = 15 * 300 = 4500.
  assert.equal(state.loads.belt.length, 16);

  // Supply measured resident amounts once per qualified identity:
  // - 1 hidden loaded resident (alpha/read: 260 measured tokens)
  // - 1 visible loaded resident (delta/read: 300 measured tokens)
  // - 1 retained unloaded resident (delta/search: 280 measured tokens)
  // - 1 capacity-only resident missing from session state (zeta/read: 400)
  const residentTokens = {
    "tool:alpha/read": 260,
    "tool:delta/read": 300,
    "tool:delta/search": 280,
    [capacityOnlyKey]: 400,
  };
  const totalMeasuredResident = 260 + 300 + 280 + 400; // 1240
  const freeContext = 20_000;
  const expectedCapacity = freeContext + totalMeasuredResident; // 21240

  const context = {
    freeContext,
    residentTokens,
    definitionAbsentKeys: hiddenLoadedKeys,
    capacityOnlyResidents: [{ key: capacityOnlyKey, kind: "tool" }],
  };
  const stateSnapshot = structuredClone(state);
  const contextSnapshot = structuredClone(context);

  const input = toSessionScoreInput(state, context);
  const actual = calculateLoadScore(input);
  const expected = independentScore({
    count: 15,
    tokens: 15 * 300,
    capacity: expectedCapacity,
  });

  assertScoreMatches(actual, expected, "hidden + retained + resident capacity");
  assert.deepEqual(
    scoreSession(state, context),
    actual,
    "scoreSession matches calculateLoadScore(toSessionScoreInput)",
  );
  assert.deepEqual(state, stateSnapshot, "session state must not mutate");
  assert.deepEqual(context, contextSnapshot, "score context must not mutate");

  // Sibling tools sharing the short name `read` on delta and epsilon stay visible.
  assert.equal(hiddenSet.has("tool:delta/read"), false);
  assert.equal(hiddenSet.has("tool:epsilon/read"), false);
  assert.equal(droppedSet.has("tool:delta/read"), false);

  // Under totalContext, residentTokens must be ignored.
  const totalCtxResult = calculateLoadScore(
    toSessionScoreInput(state, {
      totalContext: 32_000,
      residentTokens,
      definitionAbsentKeys: hiddenLoadedKeys,
      capacityOnlyResidents: [{ key: capacityOnlyKey, kind: "tool" }],
    }),
  );
  assertScoreMatches(
    totalCtxResult,
    independentScore({ count: 15, tokens: 15 * 300, capacity: 32_000 }),
    "totalContext ignores residentTokens",
  );
});

test("code mode hides only tools absent from inContext across repeated short names", () => {
  const sizes = evenTokenSizes(20, 6000); // 300 tokens each
  const grouping = buildGroupedSessions(sizes).find(
    (g) => g.name === "repeatedShortNames",
  );
  // Put only alpha/read and epsilon/read into context; beta/read, gamma/read,
  // and delta/read remain absent despite sharing the short name `read`.
  const state = {
    loads: grouping.state.loads,
    inContext: {
      "tool:alpha/read": { kind: "tool", name: "alpha/read", tokens: 300 },
      "tool:epsilon/read": { kind: "tool", name: "epsilon/read", tokens: 300 },
    },
  };
  const residentTokens = {
    "tool:alpha/read": 250,
    "tool:beta/read": 275,
  };
  const context = {
    codeMode: true,
    freeContext: 25_000,
    residentTokens,
  };

  const actual = calculateLoadScore(toSessionScoreInput(state, context));
  const expected = independentScore({
    count: 2,
    tokens: 600,
    capacity: 25_000 + 250 + 275,
  });
  assertScoreMatches(actual, expected, "codeMode repeated short names");
});

test("half-up warning boundary depends on counting individual tools rather than server groups", () => {
  // With 20 individual tools, capacity 10_000, and 598 tokens:
  //   score = (20 + 5 * 598 / 10_000 * 100) / 2 = (20 + 29.9) / 2 = 24.95
  // Half-up rounds 24.95 -> 25 -> "warning".
  // Counting server groups (1, 4, or 5) would score 15.5, 17, or 17.5 -> "good".
  const boundarySizes = evenTokenSizes(20, 598);
  const belowSizes = evenTokenSizes(20, 597);
  const context = { totalContext: 10_000 };

  const expectedAtBoundary = independentScore({
    count: 20,
    tokens: 598,
    capacity: 10_000,
  });
  assert.equal(expectedAtBoundary.rawScore, 24.95);
  assert.equal(expectedAtBoundary.display, "25");
  assert.equal(expectedAtBoundary.level, "warning");

  const expectedBelow = independentScore({
    count: 20,
    tokens: 597,
    capacity: 10_000,
  });
  assert.equal(expectedBelow.display, "24.9");
  assert.equal(expectedBelow.level, "good");

  for (const grouping of buildGroupedSessions(boundarySizes)) {
    const actual = calculateLoadScore(
      toSessionScoreInput(grouping.state, context),
    );
    assertScoreMatches(
      actual,
      expectedAtBoundary,
      `24.95 boundary / ${grouping.name}`,
    );

    const wrongGroupScore = independentScore({
      count: grouping.groupCount,
      tokens: 598,
      capacity: 10_000,
    });
    assert.equal(
      wrongGroupScore.level,
      "good",
      `${grouping.name}: counting ${grouping.groupCount} groups would wrongly report good`,
    );
    assert.notEqual(actual.level, wrongGroupScore.level);
  }

  for (const grouping of buildGroupedSessions(belowSizes)) {
    const actual = calculateLoadScore(
      toSessionScoreInput(grouping.state, context),
    );
    assertScoreMatches(
      actual,
      expectedBelow,
      `below 24.95 boundary / ${grouping.name}`,
    );
  }

  // Same check at the strong-warning half-up boundary (74.95 -> 75):
  //   score = (20 + 5 * 2598 / 10_000 * 100) / 2 = (20 + 129.9) / 2 = 74.95
  const strongSizes = evenTokenSizes(20, 2598);
  const expectedStrong = independentScore({
    count: 20,
    tokens: 2598,
    capacity: 10_000,
  });
  assert.equal(expectedStrong.rawScore, 74.95);
  assert.equal(expectedStrong.display, "75");
  assert.equal(expectedStrong.level, "strong-warning");

  for (const grouping of buildGroupedSessions(strongSizes)) {
    const actual = calculateLoadScore(
      toSessionScoreInput(grouping.state, context),
    );
    assertScoreMatches(
      actual,
      expectedStrong,
      `74.95 boundary / ${grouping.name}`,
    );
    const wrongGroupScore = independentScore({
      count: grouping.groupCount,
      tokens: 2598,
      capacity: 10_000,
    });
    assert.equal(
      wrongGroupScore.level,
      "slow-down",
      `${grouping.name}: counting ${grouping.groupCount} groups would wrongly report slow-down`,
    );
    assert.notEqual(actual.level, wrongGroupScore.level);
  }
});
