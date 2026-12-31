import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const SKILL_TOKENS = 200;
const TOOL_A_TOKENS = 300;
const TOOL_B_TOKENS = 500;
const TRUE_CAPACITY = 10_000;
const MEASURED_FREE_CODE_MODE = TRUE_CAPACITY - (SKILL_TOKENS + TOOL_A_TOKENS);
const MEASURED_FREE_ORDINARY =
  TRUE_CAPACITY - (SKILL_TOKENS + TOOL_A_TOKENS + TOOL_B_TOKENS);

function assertScore(actual, expected) {
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.percentUsed, expected.percentUsed);
  assert.equal(actual.rawScore, expected.rawScore);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

function expectedKnown(itemCount, tokensUsed, contextCapacity = TRUE_CAPACITY) {
  const percentUsed = (tokensUsed / contextCapacity) * 100;
  const rawScore = (itemCount + 5 * percentUsed) / 2;
  const tenths = Math.round(rawScore * 10);
  const display =
    tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return {
    contextCapacity,
    itemCount,
    tokensUsed,
    percentUsed,
    rawScore,
    display,
    level,
  };
}

function expectedUnknown(itemCount, tokensUsed) {
  return {
    contextCapacity: null,
    itemCount,
    tokensUsed,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  };
}

const skill = (extra = {}) => ({
  kind: "skill",
  tokens: SKILL_TOKENS,
  loaded: true,
  ...extra,
});

const toolA = (extra = {}) => ({
  kind: "tool",
  tokens: TOOL_A_TOKENS,
  loaded: true,
  ...extra,
});

const toolB = (extra = {}) => ({
  kind: "tool",
  tokens: TOOL_B_TOKENS,
  loaded: true,
  ...extra,
});

const CODE_MODE_CHECKPOINTS = [
  {
    name: "both code-mode tools hidden before measuring",
    context: { totalContext: TRUE_CAPACITY },
    items: [
      skill(),
      toolA({ definitionInContext: false }),
      toolB({ definitionInContext: false }),
    ],
    itemCount: 1,
    tokensUsed: 200,
    rawScore: 5.5,
    display: "5.5",
    level: "good",
  },
  {
    name: "tool A revealed before measuring while tool B stays hidden",
    context: { totalContext: TRUE_CAPACITY },
    items: [
      skill(),
      toolA({ definitionInContext: true }),
      toolB({ definitionInContext: false }),
    ],
    itemCount: 2,
    tokensUsed: 500,
    rawScore: 13.5,
    display: "13.5",
    level: "good",
  },
  {
    name: "at free-space measurement with tool A resident and tool B hidden (residentTokens: 0)",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 2,
    tokensUsed: 500,
    rawScore: 13.5,
    display: "13.5",
    level: "good",
  },
  {
    name: "tool B revealed after measuring keeps measured capacity",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        definitionInContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unload tool A without retained text",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        definitionInContext: true,
        inContext: false,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        definitionInContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 2,
    tokensUsed: 700,
    rawScore: 18.5,
    display: "18.5",
    level: "good",
  },
  {
    name: "unload tool A with retained text",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        definitionInContext: true,
        inContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        definitionInContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unload tool B without retained text",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        definitionInContext: true,
        inContext: false,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 2,
    tokensUsed: 500,
    rawScore: 13.5,
    display: "13.5",
    level: "good",
  },
  {
    name: "unload tool B with retained text",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        definitionInContext: true,
        inContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unload both tools without retained text",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        definitionInContext: true,
        inContext: false,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        definitionInContext: true,
        inContext: false,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 1,
    tokensUsed: 200,
    rawScore: 5.5,
    display: "5.5",
    level: "good",
  },
  {
    name: "unload both tools with retained text",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        definitionInContext: true,
        inContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        definitionInContext: true,
        inContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unloaded code-mode tool with definitionInContext false stays excluded even if inContext is true",
    context: { freeContext: MEASURED_FREE_CODE_MODE },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        definitionInContext: false,
        inContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    itemCount: 2,
    tokensUsed: 500,
    rawScore: 13.5,
    display: "13.5",
    level: "good",
  },
];

const ORDINARY_CHECKPOINTS = [
  {
    name: "initial ordinary load before measuring",
    context: { totalContext: TRUE_CAPACITY },
    items: [skill(), toolA(), toolB()],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "at free-space measurement with all ordinary items resident",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({ resident: true, residentTokens: TOOL_A_TOKENS }),
      toolB({ resident: true, residentTokens: TOOL_B_TOKENS }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unload ordinary tool A without retained text",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({ resident: true, residentTokens: TOOL_B_TOKENS }),
    ],
    itemCount: 2,
    tokensUsed: 700,
    rawScore: 18.5,
    display: "18.5",
    level: "good",
  },
  {
    name: "unload ordinary tool A with retained text",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({ resident: true, residentTokens: TOOL_B_TOKENS }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unload ordinary tool B without retained text",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({ resident: true, residentTokens: TOOL_A_TOKENS }),
      toolB({
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: TOOL_B_TOKENS,
      }),
    ],
    itemCount: 2,
    tokensUsed: 500,
    rawScore: 13.5,
    display: "13.5",
    level: "good",
  },
  {
    name: "unload ordinary tool B with retained text",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({ resident: true, residentTokens: TOOL_A_TOKENS }),
      toolB({
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: TOOL_B_TOKENS,
      }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
  {
    name: "unload both ordinary tools without retained text",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: TOOL_B_TOKENS,
      }),
    ],
    itemCount: 1,
    tokensUsed: 200,
    rawScore: 5.5,
    display: "5.5",
    level: "good",
  },
  {
    name: "unload both ordinary tools with retained text",
    context: { freeContext: MEASURED_FREE_ORDINARY },
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: TOOL_B_TOKENS,
      }),
    ],
    itemCount: 3,
    tokensUsed: 1_000,
    rawScore: 26.5,
    display: "26.5",
    level: "warning",
  },
];

test("code-mode tools switch between hidden and visible across free-space measurement", async (t) => {
  for (const checkpoint of CODE_MODE_CHECKPOINTS) {
    await t.test(checkpoint.name, () => {
      const actual = calculateLoadScore({
        items: checkpoint.items,
        ...checkpoint.context,
      });
      const expected = {
        ...expectedKnown(checkpoint.itemCount, checkpoint.tokensUsed),
        display: checkpoint.display,
        level: checkpoint.level,
      };
      assertScore(actual, expected);
      assert.ok(Math.abs(actual.rawScore - checkpoint.rawScore) < 1e-12);
    });
  }
});

test("ordinary tools keep all measured items resident as controls", async (t) => {
  for (const checkpoint of ORDINARY_CHECKPOINTS) {
    await t.test(checkpoint.name, () => {
      const actual = calculateLoadScore({
        items: checkpoint.items,
        ...checkpoint.context,
      });
      const expected = {
        ...expectedKnown(checkpoint.itemCount, checkpoint.tokensUsed),
        display: checkpoint.display,
        level: checkpoint.level,
      };
      assertScore(actual, expected);
      assert.ok(Math.abs(actual.rawScore - checkpoint.rawScore) < 1e-12);
    });
  }
});

test("unknown capacity reports unknown score while tracking itemCount and tokensUsed", async (t) => {
  for (const checkpoint of [
    ...CODE_MODE_CHECKPOINTS,
    ...ORDINARY_CHECKPOINTS,
  ]) {
    await t.test(checkpoint.name, () => {
      const actual = calculateLoadScore({ items: checkpoint.items });
      assertScore(
        actual,
        expectedUnknown(checkpoint.itemCount, checkpoint.tokensUsed),
      );
    });
  }
});

test("omitting residentTokens for a hidden resident code-mode tool matches residentTokens: 0", () => {
  const withExplicitZero = calculateLoadScore({
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      }),
    ],
    freeContext: MEASURED_FREE_CODE_MODE,
  });
  const withOmitted = calculateLoadScore({
    items: [
      skill({ resident: true, residentTokens: SKILL_TOKENS }),
      toolA({
        definitionInContext: true,
        resident: true,
        residentTokens: TOOL_A_TOKENS,
      }),
      toolB({ definitionInContext: false, resident: true }),
    ],
    freeContext: MEASURED_FREE_CODE_MODE,
  });
  assert.deepEqual(withOmitted, withExplicitZero);
  assert.equal(withOmitted.contextCapacity, TRUE_CAPACITY);
});

test("prematurely counting a hidden code-mode tool crosses the warning boundary", () => {
  const visibleSkill = skill({
    tokens: 200,
    resident: true,
    residentTokens: 200,
  });
  const visibleTool = toolA({
    tokens: 756,
    definitionInContext: true,
    resident: true,
    residentTokens: 756,
  });
  const freeContext = TRUE_CAPACITY - (200 + 756);

  // Correctly hidden: (2 + 5 * (956 / 10000 * 100)) / 2 = (2 + 47.8) / 2 = 24.9
  const hidden = calculateLoadScore({
    items: [
      visibleSkill,
      visibleTool,
      toolB({
        tokens: 20,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      }),
    ],
    freeContext,
  });
  assertScore(hidden, {
    ...expectedKnown(2, 956),
    display: "24.9",
    level: "good",
  });
  assert.ok(Math.abs(hidden.rawScore - 24.9) < 1e-12);

  // Prematurely visible: (3 + 5 * (976 / 10000 * 100)) / 2 = (3 + 48.8) / 2 = 25.9
  const prematurelyCounted = calculateLoadScore({
    items: [
      visibleSkill,
      visibleTool,
      toolB({
        tokens: 20,
        definitionInContext: true,
        resident: true,
        residentTokens: 0,
      }),
    ],
    freeContext,
  });
  assertScore(prematurelyCounted, {
    ...expectedKnown(3, 976),
    display: "25.9",
    level: "warning",
  });
  assert.ok(Math.abs(prematurelyCounted.rawScore - 25.9) < 1e-12);
});
