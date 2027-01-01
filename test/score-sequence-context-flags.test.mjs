import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const LEVEL_RANK = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function expectedFirstReached(initialScore, stepScores) {
  const firstReached = {
    warning: null,
    slowDown: null,
    strongWarning: null,
  };
  const record = (level, step) => {
    if (level === null) return;
    const rank = LEVEL_RANK[level];
    if (rank >= 1 && firstReached.warning === null) firstReached.warning = step;
    if (rank >= 2 && firstReached.slowDown === null)
      firstReached.slowDown = step;
    if (rank >= 3 && firstReached.strongWarning === null) {
      firstReached.strongWarning = step;
    }
  };
  record(initialScore.level, 0);
  for (let index = 0; index < stepScores.length; index += 1) {
    record(stepScores[index].level, index + 1);
  }
  return firstReached;
}

function assertMatchesDirect(input) {
  const actual = calculateLoadScoreSequence(input);
  const expectedInitial = calculateLoadScore(input.initial);
  assert.deepEqual(actual.initial, expectedInitial);

  const accumulated = [...input.initial.items];
  const expectedScores = [];
  for (let index = 0; index < input.groups.length; index += 1) {
    accumulated.push(
      ...input.groups[index].map((item) => ({ ...item, resident: false })),
    );
    const expected = calculateLoadScore({
      ...input.initial,
      items: accumulated,
    });
    expectedScores.push(expected);
    assert.equal(actual.steps[index].step, index + 1);
    assert.deepEqual(
      actual.steps[index].score,
      expected,
      `prefix ${index + 1}`,
    );
  }
  assert.equal(actual.steps.length, input.groups.length);
  assert.deepEqual(
    actual.firstReached,
    expectedFirstReached(expectedInitial, expectedScores),
  );
  return actual;
}

test("all five documented examples match direct prefix scoring with context flags", () => {
  const examples = [
    { totalContext: 1_000_000, tokens: 900, target: "14.5" },
    { totalContext: 200_000, tokens: 300, target: "17.5" },
    { totalContext: 200_000, tokens: 900, target: "32.5" },
    { totalContext: 32_000, tokens: 300, target: "56.9" },
    { freeContext: 60_000, tokens: 900, target: "85" },
  ];

  for (const example of examples) {
    const initial = {
      items: [
        skill(example.tokens, { loaded: false, inContext: true }),
        tool(example.tokens, { loaded: true, definitionInContext: false }),
      ],
      totalContext: example.totalContext,
      freeContext: example.freeContext,
    };
    const groups = [
      [],
      Array.from({ length: 6 }, () =>
        tool(example.tokens, { definitionInContext: true }),
      ),
      [
        tool(example.tokens, { loaded: false, inContext: false }),
        skill(example.tokens, { loaded: false, inContext: true }),
      ],
      [],
      Array.from({ length: 12 }, () =>
        tool(example.tokens, { inContext: true, definitionInContext: true }),
      ),
    ];
    const result = assertMatchesDirect({ initial, groups });
    assert.equal(result.steps.at(-1).score.display, example.target);
  }
});

test("handles retained unloaded skills, unseen code-mode tools, and flags on skills", () => {
  const input = {
    initial: {
      items: [
        skill(400, { loaded: false, inContext: true }),
        skill(300, { loaded: false, inContext: false }),
        skill(250, { loaded: true, definitionInContext: false }),
        tool(500, { loaded: true, definitionInContext: false }),
        tool(350, {
          loaded: false,
          inContext: true,
          definitionInContext: false,
        }),
        tool(200, {
          loaded: false,
          inContext: true,
          definitionInContext: true,
        }),
      ],
      totalContext: 20_000,
    },
    groups: [
      [],
      [
        skill(150, {
          loaded: false,
          inContext: true,
          definitionInContext: false,
        }),
        tool(600, { loaded: true, definitionInContext: false }),
      ],
      [
        skill(100, { loaded: true, inContext: false }),
        tool(450, {
          loaded: false,
          inContext: true,
          definitionInContext: true,
        }),
      ],
      [
        tool(700, {
          loaded: true,
          inContext: false,
          definitionInContext: true,
        }),
      ],
    ],
  };

  const result = assertMatchesDirect(input);
  assert.equal(result.initial.itemCount, 3);
  assert.equal(result.initial.tokensUsed, 850);
  assert.equal(result.steps[1].score.itemCount, 4);
  assert.equal(result.steps[1].score.tokensUsed, 1_000);
  assert.equal(result.steps[2].score.itemCount, 5);
  assert.equal(result.steps[2].score.tokensUsed, 1_450);
  assert.equal(result.steps[3].score.itemCount, 5);
  assert.equal(result.steps[3].score.tokensUsed, 1_450);
});

test("preserves measured capacity including initially resident text and treats additions as nonresident", () => {
  const input = {
    initial: {
      items: [
        skill(500, { loaded: false, resident: true }),
        skill(300, {
          loaded: false,
          resident: true,
          definitionInContext: false,
        }),
        tool(700, { loaded: false, resident: true, inContext: false }),
        tool(600, {
          loaded: false,
          resident: true,
          inContext: true,
          definitionInContext: false,
        }),
        tool(400, { loaded: false, resident: true, inContext: true }),
        skill(200, { loaded: false, inContext: true }),
      ],
      residentCount: 2,
      residentTokens: 1_000,
      freeContext: 10_000,
    },
    groups: [
      [],
      [tool(900, { loaded: false, resident: true })],
      [tool(800, { loaded: false, resident: true, inContext: true })],
      [skill(1_100, { loaded: true, resident: true })],
      [tool(500, { loaded: true, resident: true, inContext: false })],
    ],
  };

  const result = assertMatchesDirect(input);
  // Measured capacity = 10_000 + 1_000 (unlisted) + 500 + 300 + 400 = 12_200.
  assert.equal(result.initial.contextCapacity, 12_200);
  for (const { score } of result.steps) {
    assert.equal(score.contextCapacity, 12_200);
  }
  assert.equal(result.steps[1].score.itemCount, result.initial.itemCount);
  assert.equal(result.steps[2].score.itemCount, result.initial.itemCount + 1);
  assert.equal(result.steps[3].score.itemCount, result.initial.itemCount + 2);
});

test("handles empty groups, zero items, and unknown capacity", () => {
  assertMatchesDirect({
    initial: { items: [], totalContext: 100_000 },
    groups: [[], [tool(500, { inContext: false })], []],
  });

  const unknown = assertMatchesDirect({
    initial: { items: [skill(100, { loaded: false, inContext: true })] },
    groups: [
      [],
      [tool(200, { definitionInContext: false })],
      [tool(300, { loaded: false, inContext: true })],
    ],
  });
  assert.equal(unknown.initial.display, "unknown");
  assert.equal(unknown.steps.at(-1).score.display, "unknown");
  assert.deepEqual(unknown.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });
});

test("preserves custom multipliers and half-up crossings across all thresholds", () => {
  const input = {
    initial: {
      items: [tool(9_780, { inContext: true, definitionInContext: true })],
      totalContext: 100_000,
      multiplier: 5,
    },
    groups: [
      [tool(0, { definitionInContext: false })],
      [skill(16, { loaded: false, inContext: true })],
      [tool(10_000, { inContext: true })],
      [tool(10_000, { definitionInContext: true })],
    ],
  };
  const result = assertMatchesDirect(input);
  assert.equal(result.initial.display, "25");
  assert.equal(result.steps[1].score.display, "25.5");
  assert.deepEqual(result.firstReached, {
    warning: 0,
    slowDown: 3,
    strongWarning: 4,
  });

  const customMultiplier = {
    initial: {
      items: [skill(1_000, { loaded: false, inContext: true })],
      freeContext: 19_000,
      multiplier: 7.5,
    },
    groups: [
      [
        tool(2_000, {
          loaded: false,
          inContext: true,
          definitionInContext: true,
        }),
      ],
      [tool(500, { loaded: true, definitionInContext: false })],
      [skill(3_000, { loaded: true, definitionInContext: false })],
    ],
  };
  assertMatchesDirect(customMultiplier);
});

test("uses bounded deterministic work on long flagged sequences", () => {
  const length = 5_000;
  const initialCounts = { tokens: 0, inContext: 0, definitionInContext: 0 };
  const groupCounts = { tokens: 0, inContext: 0, definitionInContext: 0 };
  const tracked = (item, counts) =>
    new Proxy(item, {
      get(target, property, receiver) {
        if (property in counts) counts[property] += 1;
        return Reflect.get(target, property, receiver);
      },
    });

  const groups = Array.from({ length }, (_, index) => {
    if (index % 5 === 0) return [];
    if (index % 5 === 1) {
      return [tracked(tool(10, { definitionInContext: false }), groupCounts)];
    }
    if (index % 5 === 2) {
      return [
        tracked(skill(20, { loaded: false, inContext: true }), groupCounts),
      ];
    }
    return [
      tracked(
        tool(15, { inContext: true, definitionInContext: true }),
        groupCounts,
      ),
    ];
  });

  const result = calculateLoadScoreSequence({
    initial: {
      items: [
        tracked(skill(50, { loaded: false, inContext: true }), initialCounts),
      ],
      freeContext: 1_000_000,
    },
    groups,
  });

  const groupItems = (length / 5) * 4;
  assert.equal(result.steps.length, length);
  assert.equal(initialCounts.tokens, 3);
  assert.equal(groupCounts.tokens, groupItems);
  assert.ok(
    groupCounts.inContext <= groupItems,
    `read group inContext ${groupCounts.inContext} times for ${groupItems} items`,
  );
  assert.ok(
    groupCounts.definitionInContext <= groupItems,
    `read group definitionInContext ${groupCounts.definitionInContext} times for ${groupItems} items`,
  );
});

test("keeps conservative fallback for unsupported objects, descriptors, and flag values", () => {
  class InheritedInContext {
    kind = "skill";
    tokens = 100;
    loaded = false;
    get inContext() {
      return true;
    }
  }

  const hiddenInContext = tool(100, { loaded: false });
  Object.defineProperty(hiddenInContext, "inContext", {
    value: true,
    enumerable: false,
  });

  const hiddenDef = tool(100);
  Object.defineProperty(hiddenDef, "definitionInContext", {
    value: false,
    enumerable: false,
  });

  const accessorFlag = {
    kind: "tool",
    tokens: 100,
    loaded: true,
    get definitionInContext() {
      return false;
    },
  };

  const fractionalWithFlag = tool(0.5, { inContext: true });
  const residentTokensItem = tool(100, {
    resident: true,
    residentTokens: 80,
    inContext: true,
  });
  const extraField = { ...tool(100, { inContext: true }), note: "keep" };
  const symbolKey = { ...tool(100, { inContext: true }), [Symbol("s")]: 1 };

  for (const item of [
    new InheritedInContext(),
    hiddenInContext,
    hiddenDef,
    accessorFlag,
    fractionalWithFlag,
    residentTokensItem,
    extraField,
    symbolKey,
  ]) {
    assertMatchesDirect({
      initial: { items: [item], totalContext: 10_000 },
      groups: [[], [tool(50, { inContext: true })]],
    });
    assertMatchesDirect({
      initial: { items: [], totalContext: 10_000 },
      groups: [[item], [tool(50, { inContext: true })]],
    });
  }
});

test("preserves indexed errors for missing group and item slots with flagged items", () => {
  const missingGroup = [];
  missingGroup.length = 2;
  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: {
          items: [skill(10, { loaded: false, inContext: true })],
          totalContext: 1_000,
        },
        groups: missingGroup,
      }),
    /groups\[0\] is missing/,
  );

  const missingItemGroup = [tool(1, { definitionInContext: true })];
  missingItemGroup.length = 2;
  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: { items: [], totalContext: 1_000 },
        groups: [missingItemGroup],
      }),
    /groups\[0\]\[1\] is missing/,
  );
});
