import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const INITIAL_TOTAL_WINDOW = 100_000;
const BASE_CAPACITY = 50_000;
const SKILL_INITIAL_TOKENS = 890;
const TOOL_RELEASED_TOKENS = 4_000;
const INITIAL_FREE_SPACE =
  BASE_CAPACITY - (SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS);

// Independently compute rounded display score and level using integer BigInt math.
function independentScore({ count, tokens, capacity, multiplier = 5n }) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (count + multiplier * (tokens / capacity) * 100) / 2
  const num = c * cap + 100n * multiplier * t;
  const den = 2n * cap;
  // Half-up rounding to tenths: floor((20 * num + den) / (2 * den))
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
    display,
    level,
  };
}

function reported(items) {
  return { basis: "reported", items };
}

function startWindow(tokens) {
  return {
    report: { totalWindow: tokens, freeSpace: null },
    userSetting: null,
  };
}

function midSession(freeSpace) {
  return {
    phase: "mid-session",
    report: { totalWindow: INITIAL_TOTAL_WINDOW, freeSpace },
    userSetting: null,
  };
}

function skillItem(name, tokens, extra = {}) {
  return {
    kind: "skill",
    name,
    tokens,
    loaded: true,
    ...extra,
  };
}

function toolItem(serverId, name, tokens, extra = {}) {
  return {
    kind: "tool",
    serverId,
    name,
    tokens,
    loaded: true,
    ...extra,
  };
}

function assertScoreState(state, expected, label) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  assert.equal(
    state.context.available.tokens,
    expected.contextCapacity,
    `${label}: available tokens`,
  );
  assert.equal(
    score.contextCapacity,
    expected.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(score.tokensUsed, expected.tokensUsed, `${label}: numerator`);
  assert.equal(score.itemCount, expected.itemCount, `${label}: item count`);
  assert.equal(score.display, expected.display, `${label}: display`);
  assert.equal(score.level, expected.level, `${label}: level`);
  return score;
}

function seedBaselineResidents() {
  const start = startUsageContext(startWindow(INITIAL_TOTAL_WINDOW));
  assert.deepEqual(start.context.available, {
    tokens: INITIAL_TOTAL_WINDOW,
    basis: "total-window",
    estimate: false,
  });

  const beforeRemoval = applyUsageContext(
    start,
    reported([
      skillItem("guide", SKILL_INITIAL_TOKENS, {
        resident: true,
        residentTokens: SKILL_INITIAL_TOKENS,
      }),
      toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
        resident: true,
        residentTokens: TOOL_RELEASED_TOKENS,
      }),
    ]),
    midSession(INITIAL_FREE_SPACE),
  );

  return beforeRemoval;
}

test("paired histories differing by one token stay exact across expansion, removal, and fresh measurement", () => {
  const cases = [
    {
      label: "one token below boundary (net -1)",
      expandedTokens: 4_889,
      afterExpandDisplay: "24.9",
      afterExpandLevel: "good",
      freshDisplay: "25.4",
      freshLevel: "warning",
    },
    {
      label: "at boundary (net 0)",
      expandedTokens: 4_890,
      afterExpandDisplay: "25",
      afterExpandLevel: "warning",
      freshDisplay: "25.5",
      freshLevel: "warning",
    },
    {
      label: "one token above boundary (net +1)",
      expandedTokens: 4_891,
      afterExpandDisplay: "25",
      afterExpandLevel: "warning",
      freshDisplay: "25.5",
      freshLevel: "warning",
    },
  ];

  const scoresAfterExpand = [];
  const scoresAtFresh = [];

  for (const c of cases) {
    // Stage 1: before removal, both skill and tool are resident at the supplied free-space reading.
    const beforeRemoval = seedBaselineResidents();
    const beforeCopy = structuredClone(beforeRemoval);

    const expectedBefore = independentScore({
      count: 2,
      tokens: SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS,
      capacity:
        INITIAL_FREE_SPACE + SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS,
    });
    assert.equal(expectedBefore.display, "25.5");
    assertScoreState(
      beforeRemoval,
      expectedBefore,
      `${c.label} before removal`,
    );
    assert.deepEqual(beforeRemoval.context.available, {
      tokens: BASE_CAPACITY,
      basis: "free-space",
      estimate: false,
    });

    // Stage 2: skill expands and tool is unloaded and removed in the same observation.
    const afterExpand = applyUsageContext(
      beforeRemoval,
      reported([
        skillItem("guide", c.expandedTokens, {
          resident: true,
          residentTokens: SKILL_INITIAL_TOKENS,
        }),
        toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: TOOL_RELEASED_TOKENS,
        }),
      ]),
      midSession(INITIAL_FREE_SPACE),
    );
    assert.deepEqual(
      beforeRemoval,
      beforeCopy,
      `${c.label}: no input mutation`,
    );

    const expectedAfterExpand = independentScore({
      count: 1,
      tokens: c.expandedTokens,
      capacity:
        INITIAL_FREE_SPACE + SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS,
    });
    assert.equal(expectedAfterExpand.display, c.afterExpandDisplay, c.label);
    assert.equal(expectedAfterExpand.level, c.afterExpandLevel, c.label);
    const expandScore = assertScoreState(
      afterExpand,
      expectedAfterExpand,
      `${c.label} after expansion`,
    );
    scoresAfterExpand.push(expandScore);

    // Stage 3: fresh measurement reflects the actual space exchange (+tool released, -skill growth).
    // A 0-token skill carries the new mid-session reading so the bridge rebases residentItems.
    const deltaSkill = c.expandedTokens - SKILL_INITIAL_TOKENS;
    const freshFreeSpace =
      INITIAL_FREE_SPACE + TOOL_RELEASED_TOKENS - deltaSkill;
    const atFresh = applyUsageContext(
      afterExpand,
      reported([
        skillItem("guide", c.expandedTokens, {
          resident: true,
          residentTokens: c.expandedTokens,
        }),
        toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
          loaded: false,
          inContext: false,
          resident: false,
        }),
        skillItem("note", 0, {
          resident: false,
        }),
      ]),
      midSession(freshFreeSpace),
    );

    const searchId = usageItemId({
      kind: "tool",
      serverId: "srv",
      name: "search",
    });
    assert.equal(
      atFresh.context.measurement.residentItems.some(
        (item) => item.id === searchId,
      ),
      false,
      `${c.label}: removed tool left resident snapshot`,
    );
    assert.deepEqual(
      atFresh.context.measurement.residentItems.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
      })),
      [{ kind: "skill", tokens: c.expandedTokens }],
      `${c.label}: fresh resident snapshot contains only expanded skill`,
    );

    const expectedFresh = independentScore({
      count: 2,
      tokens: c.expandedTokens,
      capacity: freshFreeSpace + c.expandedTokens,
    });
    assert.equal(expectedFresh.contextCapacity, BASE_CAPACITY, c.label);
    assert.equal(expectedFresh.display, c.freshDisplay, c.label);
    assert.equal(expectedFresh.level, c.freshLevel, c.label);
    const freshScore = assertScoreState(
      atFresh,
      expectedFresh,
      `${c.label} at fresh measurement`,
    );
    scoresAtFresh.push(freshScore);
  }

  // Verify the single-token step crosses both the displayed rounding boundary and level boundary.
  assert.equal(
    scoresAfterExpand[1].tokensUsed - scoresAfterExpand[0].tokensUsed,
    1,
  );
  assert.equal(scoresAfterExpand[0].display, "24.9");
  assert.equal(scoresAfterExpand[0].level, "good");
  assert.equal(scoresAfterExpand[1].display, "25");
  assert.equal(scoresAfterExpand[1].level, "warning");
  assert.equal(
    scoresAfterExpand[2].tokensUsed - scoresAfterExpand[1].tokensUsed,
    1,
  );

  assert.equal(scoresAtFresh[1].tokensUsed - scoresAtFresh[0].tokensUsed, 1);
  assert.equal(scoresAtFresh[0].display, "25.4");
  assert.equal(scoresAtFresh[1].display, "25.5");
  assert.equal(scoresAtFresh[2].display, "25.5");
});

test("retained unloaded tool keeps its tokens in count, numerator, and fresh resident snapshot", () => {
  const cases = [
    {
      label: "retained tool below boundary",
      expandedTokens: 4_889,
      afterExpandDisplay: "45.4",
      freshDisplay: "45.9",
    },
    {
      label: "retained tool at boundary",
      expandedTokens: 4_890,
      afterExpandDisplay: "45.5",
      freshDisplay: "46",
    },
  ];

  for (const c of cases) {
    const beforeRemoval = seedBaselineResidents();
    const expectedBefore = independentScore({
      count: 2,
      tokens: SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS,
      capacity:
        INITIAL_FREE_SPACE + SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS,
    });
    assertScoreState(beforeRemoval, expectedBefore, `${c.label} before unload`);

    // Unload the tool while its definition remains in context (inContext: true).
    const afterExpand = applyUsageContext(
      beforeRemoval,
      reported([
        skillItem("guide", c.expandedTokens, {
          resident: true,
          residentTokens: SKILL_INITIAL_TOKENS,
        }),
        toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: TOOL_RELEASED_TOKENS,
        }),
      ]),
      midSession(INITIAL_FREE_SPACE),
    );

    const expectedAfterExpand = independentScore({
      count: 2,
      tokens: c.expandedTokens + TOOL_RELEASED_TOKENS,
      capacity:
        INITIAL_FREE_SPACE + SKILL_INITIAL_TOKENS + TOOL_RELEASED_TOKENS,
    });
    assert.equal(expectedAfterExpand.display, c.afterExpandDisplay, c.label);
    assertScoreState(
      afterExpand,
      expectedAfterExpand,
      `${c.label} after expansion with retained tool`,
    );

    // Since the tool was not removed, fresh free space shrinks by skill growth only.
    const deltaSkill = c.expandedTokens - SKILL_INITIAL_TOKENS;
    const freshFreeSpace = INITIAL_FREE_SPACE - deltaSkill;
    const atFresh = applyUsageContext(
      afterExpand,
      reported([
        skillItem("guide", c.expandedTokens, {
          resident: true,
          residentTokens: c.expandedTokens,
        }),
        toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: TOOL_RELEASED_TOKENS,
        }),
        skillItem("note", 0, {
          resident: false,
        }),
      ]),
      midSession(freshFreeSpace),
    );

    assert.equal(
      atFresh.context.measurement.residentItems.length,
      2,
      `${c.label}: retained tool stays in resident snapshot`,
    );

    const expectedFresh = independentScore({
      count: 3,
      tokens: c.expandedTokens + TOOL_RELEASED_TOKENS,
      capacity: freshFreeSpace + c.expandedTokens + TOOL_RELEASED_TOKENS,
    });
    assert.equal(expectedFresh.contextCapacity, BASE_CAPACITY, c.label);
    assert.equal(expectedFresh.display, c.freshDisplay, c.label);
    assertScoreState(atFresh, expectedFresh, `${c.label} at fresh measurement`);
  }
});

test("chat-only interval leaves capacity, numerator, item count, and display unchanged until a new context change", () => {
  const beforeRemoval = seedBaselineResidents();
  const afterExpand = applyUsageContext(
    beforeRemoval,
    reported([
      skillItem("guide", 4_889, {
        resident: true,
        residentTokens: SKILL_INITIAL_TOKENS,
      }),
      toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: TOOL_RELEASED_TOKENS,
      }),
    ]),
    midSession(INITIAL_FREE_SPACE),
  );

  const expectedExpand = independentScore({
    count: 1,
    tokens: 4_889,
    capacity: BASE_CAPACITY,
  });
  const expandScore = assertScoreState(
    afterExpand,
    expectedExpand,
    "baseline before chat interval",
  );

  // Chat consumes 5,000 tokens with no tool or skill changes.
  const chatTokens = 5_000;
  const freeAfterChat = INITIAL_FREE_SPACE - chatTokens;
  const sameObservation = reported([
    skillItem("guide", 4_889, {
      resident: true,
      residentTokens: SKILL_INITIAL_TOKENS,
    }),
    toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: TOOL_RELEASED_TOKENS,
    }),
  ]);

  const duringChat = applyUsageContext(
    afterExpand,
    sameObservation,
    midSession(freeAfterChat),
  );

  assert.equal(duringChat, afterExpand);
  assert.equal(duringChat.context.measurement.freeSpace, INITIAL_FREE_SPACE);
  assert.deepEqual(calculateLoadScore(duringChat.scoreInput), expandScore);

  // Once a fresh measurement accompanies a real context change (0-token skill),
  // capacity reflects the post-chat free space and the expanded resident skill.
  const deltaSkill = 4_889 - SKILL_INITIAL_TOKENS;
  const freshAfterChatFreeSpace =
    INITIAL_FREE_SPACE + TOOL_RELEASED_TOKENS - deltaSkill - chatTokens;
  const afterFreshPostChat = applyUsageContext(
    duringChat,
    reported([
      skillItem("guide", 4_889, {
        resident: true,
        residentTokens: 4_889,
      }),
      toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
        loaded: false,
        inContext: false,
        resident: false,
      }),
      skillItem("note", 0, {
        resident: false,
      }),
    ]),
    midSession(freshAfterChatFreeSpace),
  );

  const expectedPostChat = independentScore({
    count: 2,
    tokens: 4_889,
    capacity: freshAfterChatFreeSpace + 4_889,
  });
  assert.equal(expectedPostChat.contextCapacity, BASE_CAPACITY - chatTokens);
  assertScoreState(
    afterFreshPostChat,
    expectedPostChat,
    "fresh measurement after chat interval",
  );
  assert.ok(
    calculateLoadScore(afterFreshPostChat.scoreInput).display !==
      expandScore.display,
  );
});

test("re-reading the same observation preserves state and refuses missing mid-session measurements without side effects", () => {
  const beforeRemoval = seedBaselineResidents();
  const snapshot = structuredClone(beforeRemoval);

  assert.throws(
    () =>
      applyUsageContext(
        beforeRemoval,
        reported([
          skillItem("guide", 4_890, {
            resident: true,
            residentTokens: SKILL_INITIAL_TOKENS,
          }),
          toolItem("srv", "search", TOOL_RELEASED_TOKENS, {
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: TOOL_RELEASED_TOKENS,
          }),
        ]),
      ),
    /fresh measurement/,
  );

  assert.deepEqual(beforeRemoval, snapshot);
});
