import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";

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
  definitionInContext: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function deriveFirstReached(mixed) {
  const firstReached = {
    warning: null,
    slowDown: null,
    strongWarning: null,
  };
  if (mixed.initial.level !== null) {
    const rank = LEVEL_RANK[mixed.initial.level];
    if (rank >= 1) firstReached.warning = 0;
    if (rank >= 2) firstReached.slowDown = 0;
    if (rank >= 3) firstReached.strongWarning = 0;
  }
  for (const entry of mixed.steps) {
    for (const crossed of entry.crossings.upward) {
      if (crossed === "warning" && firstReached.warning === null) {
        firstReached.warning = entry.step;
      }
      if (crossed === "slow-down" && firstReached.slowDown === null) {
        firstReached.slowDown = entry.step;
      }
      if (crossed === "strong-warning" && firstReached.strongWarning === null) {
        firstReached.strongWarning = entry.step;
      }
    }
  }
  return firstReached;
}

function assertAdditionReplayAgreement({ context, initialItems, groups }) {
  const grouped = calculateLoadScoreSequence({
    initial: { ...context, items: initialItems },
    groups,
  });

  const mixed = calculateLoadScoreMixedSequence({
    initial: context,
    items: initialItems.map((item, index) => ({
      key: `init-${index}`,
      item,
    })),
    batches: groups.map((group, groupIndex) => ({
      additions: group.map((item, itemIndex) => ({
        key: `g${groupIndex}-i${itemIndex}`,
        item,
      })),
    })),
  });

  const expectedInitial = calculateLoadScore({
    ...context,
    items: initialItems,
  });

  assert.deepEqual(grouped.initial, expectedInitial);
  assert.deepEqual(mixed.initial, expectedInitial);
  assert.equal(grouped.steps.length, groups.length);
  assert.equal(mixed.steps.length, groups.length);

  const prefixItems = [...initialItems];
  for (let i = 0; i < groups.length; i += 1) {
    for (const item of groups[i]) {
      prefixItems.push({ ...item, resident: false });
    }
    const expected = calculateLoadScore({ ...context, items: prefixItems });

    assert.equal(grouped.steps[i].step, i + 1);
    assert.equal(mixed.steps[i].step, i + 1);
    assert.deepEqual(grouped.steps[i].score, expected);
    assert.deepEqual(mixed.steps[i].score, expected);
    assert.deepEqual(mixed.steps[i].crossings.downward, []);
  }

  assert.deepEqual(grouped.firstReached, deriveFirstReached(mixed));

  return { grouped, mixed };
}

test("agrees on all five decisions.md examples across grouped prefixes", () => {
  const examples = [
    {
      context: { totalContext: 1_000_000 },
      tokens: 900,
      display: "14.5",
      level: "good",
      firstReached: { warning: null, slowDown: null, strongWarning: null },
    },
    {
      context: { totalContext: 200_000 },
      tokens: 300,
      display: "17.5",
      level: "good",
      firstReached: { warning: null, slowDown: null, strongWarning: null },
    },
    {
      context: { totalContext: 200_000 },
      tokens: 900,
      display: "32.5",
      level: "warning",
      firstReached: { warning: 4, slowDown: null, strongWarning: null },
    },
    {
      context: { totalContext: 32_000 },
      tokens: 300,
      display: "56.9",
      level: "slow-down",
      firstReached: { warning: 2, slowDown: 4, strongWarning: null },
    },
    {
      context: { freeContext: 60_000 },
      tokens: 900,
      display: "85",
      level: "strong-warning",
      firstReached: { warning: 2, slowDown: 3, strongWarning: 4 },
    },
  ];

  for (const example of examples) {
    const groups = [4, 6, 5, 5].map((size) =>
      Array.from({ length: size }, () => tool(example.tokens)),
    );
    const { grouped, mixed } = assertAdditionReplayAgreement({
      context: example.context,
      initialItems: [],
      groups,
    });

    const last = grouped.steps.at(-1).score;
    assert.equal(last.display, example.display);
    assert.equal(last.level, example.level);
    assert.deepEqual(grouped.firstReached, example.firstReached);
    assert.deepEqual(mixed.steps.at(-1).score, last);
  }
});

test("matches first crossings with upward events for an initial warning and multi-level jumps", () => {
  const fromWarning = assertAdditionReplayAgreement({
    context: { totalContext: 100_000 },
    initialItems: [tool(9_800)],
    groups: [[], [tool(21_000)]],
  });
  assert.equal(fromWarning.grouped.initial.level, "warning");
  assert.deepEqual(fromWarning.mixed.steps[0].crossings.upward, []);
  assert.deepEqual(fromWarning.mixed.steps[1].crossings.upward, [
    "slow-down",
    "strong-warning",
  ]);
  assert.deepEqual(fromWarning.grouped.firstReached, {
    warning: 0,
    slowDown: 2,
    strongWarning: 2,
  });

  const fromGoodJump = assertAdditionReplayAgreement({
    context: { totalContext: 100_000 },
    initialItems: [tool(1_000)],
    groups: [[tool(30_000)]],
  });
  assert.equal(fromGoodJump.grouped.initial.level, "good");
  assert.deepEqual(fromGoodJump.mixed.steps[0].crossings.upward, [
    "warning",
    "slow-down",
    "strong-warning",
  ]);
  assert.deepEqual(fromGoodJump.grouped.firstReached, {
    warning: 1,
    slowDown: 1,
    strongWarning: 1,
  });
});

test("agrees on exact half-up rounding ties at warning, slow-down, and strong-warning", () => {
  const ties = [
    {
      // (2 + 5 * 9580 / 100000 * 100) / 2 = (2 + 47.9) / 2 = 24.95 -> "25"
      initial: tool(1_000),
      added: tool(8_580),
      display: "25",
      level: "warning",
      expectedUpward: ["warning"],
    },
    {
      // (2 + 5 * 19580 / 100000 * 100) / 2 = (2 + 97.9) / 2 = 49.95 -> "50"
      initial: tool(1_000),
      added: tool(18_580),
      display: "50",
      level: "slow-down",
      expectedUpward: ["warning", "slow-down"],
    },
    {
      // (2 + 5 * 29580 / 100000 * 100) / 2 = (2 + 147.9) / 2 = 74.95 -> "75"
      initial: tool(1_000),
      added: tool(28_580),
      display: "75",
      level: "strong-warning",
      expectedUpward: ["warning", "slow-down", "strong-warning"],
    },
  ];

  for (const tie of ties) {
    const { grouped, mixed } = assertAdditionReplayAgreement({
      context: { totalContext: 100_000 },
      initialItems: [tie.initial],
      groups: [[tie.added]],
    });
    assert.equal(grouped.steps[0].score.display, tie.display);
    assert.equal(grouped.steps[0].score.level, tie.level);
    assert.deepEqual(mixed.steps[0].crossings.upward, tie.expectedUpward);
  }
});

test("agrees when the multiplier is changed from the default", () => {
  const higher = assertAdditionReplayAgreement({
    context: { totalContext: 100_000, multiplier: 8 },
    initialItems: [skill(2_000)],
    groups: [[tool(4_000)], [tool(5_000)], [tool(8_000)]],
  });
  assert.equal(higher.grouped.initial.display, "8.5");
  assert.equal(higher.grouped.steps[0].score.display, "25");
  assert.equal(higher.grouped.steps[1].score.display, "45.5");
  assert.equal(higher.grouped.steps[2].score.display, "78");
  assert.deepEqual(higher.grouped.firstReached, {
    warning: 1,
    slowDown: 3,
    strongWarning: 3,
  });

  const lower = assertAdditionReplayAgreement({
    context: { totalContext: 100_000, multiplier: 2 },
    initialItems: [skill(2_000)],
    groups: [[tool(4_000)], [tool(5_000)], [tool(8_000)]],
  });
  assert.equal(lower.grouped.steps[2].score.display, "21");
  assert.deepEqual(lower.grouped.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });
});

test("agrees when context capacity is unknown or zero", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    const { grouped, mixed } = assertAdditionReplayAgreement({
      context,
      initialItems: [skill(500)],
      groups: [[tool(900)], [tool(1_200, { definitionInContext: false })]],
    });
    assert.equal(grouped.initial.display, "unknown");
    assert.equal(grouped.initial.level, null);
    assert.deepEqual(grouped.firstReached, {
      warning: null,
      slowDown: null,
      strongWarning: null,
    });
    for (const step of mixed.steps) {
      assert.equal(step.score.display, "unknown");
      assert.equal(step.score.level, null);
      assert.deepEqual(step.crossings, { upward: [], downward: [] });
    }
  }
});

test("agrees for retained text and hidden code-mode tool definitions", () => {
  const { grouped } = assertAdditionReplayAgreement({
    context: { totalContext: 100_000 },
    initialItems: [
      skill(1_000, { loaded: false, inContext: true }),
      tool(800, { loaded: false, inContext: true, definitionInContext: true }),
      tool(5_000, { loaded: false, inContext: false }),
      tool(4_000, { loaded: true, definitionInContext: false }),
    ],
    groups: [
      [
        tool(3_000, { loaded: true, definitionInContext: false }),
        skill(500, { loaded: false }),
      ],
      [
        skill(1_200, { loaded: false, inContext: true }),
        tool(2_000, { loaded: true, definitionInContext: true }),
      ],
    ],
  });

  assert.equal(grouped.initial.itemCount, 2);
  assert.equal(grouped.initial.tokensUsed, 1_800);
  assert.equal(grouped.steps[0].score.itemCount, 2);
  assert.equal(grouped.steps[0].score.tokensUsed, 1_800);
  assert.equal(grouped.steps[1].score.itemCount, 4);
  assert.equal(grouped.steps[1].score.tokensUsed, 5_000);
});

test("counts free space plus measured residents once and ignores resident flag on additions", () => {
  const { grouped } = assertAdditionReplayAgreement({
    context: {
      freeContext: 20_000,
      residentTokens: 2_000,
      residentCount: 2,
    },
    initialItems: [
      tool(1_000, { resident: true }),
      skill(500, { resident: false }),
    ],
    groups: [
      [tool(3_000, { resident: true })],
      [skill(4_000, { resident: true }), tool(2_500)],
    ],
  });

  // Capacity is 20,000 free + 2,000 unlisted resident + 1,000 listed resident.
  assert.equal(grouped.initial.contextCapacity, 23_000);
  assert.equal(grouped.initial.itemCount, 4);
  assert.equal(grouped.initial.tokensUsed, 3_500);

  assert.equal(grouped.steps[0].score.contextCapacity, 23_000);
  assert.equal(grouped.steps[0].score.itemCount, 5);
  assert.equal(grouped.steps[0].score.tokensUsed, 6_500);

  assert.equal(grouped.steps[1].score.contextCapacity, 23_000);
  assert.equal(grouped.steps[1].score.itemCount, 7);
  assert.equal(grouped.steps[1].score.tokensUsed, 13_000);
});
