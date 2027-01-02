import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_MAX_UNCERTAIN_ITEMS,
  scoreRetentionLevelReachability,
} from "../packages/core/src/score-retention-level-reachability.ts";
import { scoreUncertainLoadSequence } from "../packages/core/src/score-uncertain-load-sequence.ts";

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

function verifyWitnesses(input, prefix, prefixItems) {
  const uncertainSet = new Set(input.initial.uncertainItemIndexes ?? []);
  const seenLevels = new Set();

  for (const witness of prefix.witnesses) {
    assert.ok(!seenLevels.has(witness.level), "one witness per level");
    seenLevels.add(witness.level);
    const retainedSet = new Set(witness.retainedItemIndexes);
    const expected = calculateLoadScore({
      ...input.initial,
      items: prefixItems.map((item, index) => {
        if (!uncertainSet.has(index)) return item;
        return {
          ...item,
          inContext: retainedSet.has(index),
          ...(item.resident && item.residentTokens === undefined
            ? {
                residentTokens:
                  item.kind === "tool" && item.definitionInContext === false
                    ? 0
                    : item.tokens,
              }
            : {}),
        };
      }),
    });
    assert.deepEqual(witness.score, expected);
    assert.equal(expected.level, witness.level);
  }
}

test("reproduces the five decisions.md examples with no uncertainty", () => {
  const examples = [
    {
      groups: [
        Array.from({ length: 7 }, () => tool(900)),
        Array.from({ length: 13 }, () => tool(900)),
      ],
      context: { totalContext: 1_000_000 },
      target: "14.5",
      level: "good",
    },
    {
      groups: [
        Array.from({ length: 10 }, () => tool(300)),
        Array.from({ length: 10 }, () => tool(300)),
      ],
      context: { totalContext: 200_000 },
      target: "17.5",
      level: "good",
    },
    {
      groups: [
        Array.from({ length: 12 }, () => tool(900)),
        Array.from({ length: 8 }, () => tool(900)),
      ],
      context: { totalContext: 200_000 },
      target: "32.5",
      level: "warning",
    },
    {
      groups: [
        Array.from({ length: 5 }, () => tool(300)),
        Array.from({ length: 15 }, () => tool(300)),
      ],
      context: { totalContext: 32_000 },
      target: "56.9",
      level: "slow-down",
    },
    {
      groups: [
        Array.from({ length: 10 }, () => tool(900)),
        Array.from({ length: 10 }, () => tool(900)),
      ],
      context: { freeContext: 60_000 },
      target: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const input = {
      initial: { items: [], ...example.context },
      groups: example.groups,
    };
    const result = scoreRetentionLevelReachability(input);
    const companion = scoreUncertainLoadSequence(input);

    assert.equal(result.enumerationComplete, true);
    assert.equal(result.hasUnknownContext, false);
    assert.equal(result.uncertainItemCount, 0);
    assert.equal(result.initial.outcome, "complete");
    assert.equal(result.initial.complete, true);
    assert.equal(result.initial.evaluatedSubsetCount, 1);
    assert.deepEqual(
      result.initial.noneRetained,
      companion.initial.noneRetained,
    );
    assert.deepEqual(result.initial.allRetained, companion.initial.allRetained);

    const final = result.steps.at(-1);
    assert.equal(final.outcome, "complete");
    assert.equal(final.evaluatedSubsetCount, 1);
    assert.equal(final.noneRetained.display, example.target);
    assert.equal(final.allRetained.display, example.target);
    assert.deepEqual(final.reachableLevels, [example.level]);
    assert.deepEqual(final.skippedIntermediateLevels, []);
    assert.equal(final.impossibleLevels.length, 3);
    assert.ok(!final.impossibleLevels.includes(example.level));
    assert.deepEqual(final.witnesses[0].retainedItemIndexes, []);
  }
});

test("distinguishes sparse skipped intermediate levels from dense reachable levels with identical endpoints", () => {
  // With totalContext = 10_000 and multiplier = 5: score = count/2 + tokens/40.
  const sparseInput = {
    initial: {
      items: [tool(3_200, { loaded: false })],
      totalContext: 10_000,
      uncertainItemIndexes: [0],
    },
    groups: [[], [tool(1_000)]],
  };

  const sparse = scoreRetentionLevelReachability(sparseInput);
  assert.equal(sparse.enumerationComplete, true);
  assert.equal(sparse.initial.outcome, "complete");
  assert.equal(sparse.initial.noneRetained.display, "0");
  assert.equal(sparse.initial.noneRetained.level, "good");
  assert.equal(sparse.initial.allRetained.display, "80.5");
  assert.equal(sparse.initial.allRetained.level, "strong-warning");
  assert.equal(sparse.initial.endpointLevelsDiffer, true);
  assert.deepEqual(sparse.initial.reachableLevels, ["good", "strong-warning"]);
  assert.deepEqual(sparse.initial.skippedIntermediateLevels, [
    "warning",
    "slow-down",
  ]);
  assert.deepEqual(sparse.initial.impossibleLevels, ["warning", "slow-down"]);
  assert.deepEqual(
    sparse.initial.witnesses.map((w) => w.retainedItemIndexes),
    [[], [0]],
  );
  verifyWitnesses(sparseInput, sparse.initial, sparseInput.initial.items);

  // Step 2 adds a 1_000-token tool (+25.5): none = 25.5 (warning), all = 106 (strong-warning)
  assert.deepEqual(sparse.steps[1].reachableLevels, [
    "warning",
    "strong-warning",
  ]);
  assert.deepEqual(sparse.steps[1].skippedIntermediateLevels, ["slow-down"]);
  assert.deepEqual(sparse.steps[1].impossibleLevels, ["good", "slow-down"]);

  // Dense: three 1_000-token unloaded tools -> 0, 25.5, 51, 76.5
  const denseInput = {
    initial: {
      items: [
        tool(1_000, { loaded: false }),
        tool(1_000, { loaded: false }),
        tool(1_000, { loaded: false }),
      ],
      totalContext: 10_000,
      uncertainItemIndexes: [2, 0, 1],
    },
    groups: [],
  };

  const dense = scoreRetentionLevelReachability(denseInput);
  assert.equal(dense.initial.outcome, "complete");
  assert.equal(dense.initial.evaluatedSubsetCount, 8);
  assert.equal(dense.initial.noneRetained.level, "good");
  assert.equal(dense.initial.allRetained.level, "strong-warning");
  assert.equal(dense.initial.endpointLevelsDiffer, true);
  assert.deepEqual(dense.initial.reachableLevels, [
    "good",
    "warning",
    "slow-down",
    "strong-warning",
  ]);
  assert.deepEqual(dense.initial.skippedIntermediateLevels, []);
  assert.deepEqual(dense.initial.impossibleLevels, []);
  assert.deepEqual(
    dense.initial.witnesses.map((w) => w.retainedItemIndexes),
    [[], [0], [0, 1], [0, 1, 2]],
  );
  verifyWitnesses(denseInput, dense.initial, denseInput.initial.items);
});

test("preserves hidden code-mode definitions and keeps measurement-time resident capacity fixed", () => {
  const input = {
    initial: {
      items: [
        // Released resident without explicit residentTokens (must stay in capacity)
        tool(1_000, {
          loaded: false,
          inContext: false,
          resident: true,
        }),
        // Released resident whose measured tokens differed from current tokens
        skill(1_600, {
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 600,
        }),
        // Hidden uncertain code-mode tool (never adds count or tokens)
        tool(4_000, {
          loaded: false,
          definitionInContext: false,
        }),
        // Hidden resident tool released with omitted residentTokens (0 resident tokens)
        tool(2_000, {
          loaded: false,
          inContext: false,
          resident: true,
          definitionInContext: false,
        }),
      ],
      freeContext: 8_400,
      multiplier: 5,
      uncertainItemIndexes: [0, 1, 2, 3],
    },
    groups: [[tool(500, { resident: true })]],
  };

  // Fixed measurement-time capacity = freeContext (8_400) + 1_000 + 600 + 0 = 10_000
  const result = scoreRetentionLevelReachability(input);
  assert.equal(result.initial.outcome, "complete");
  assert.equal(result.initial.evaluatedSubsetCount, 16);
  assert.equal(result.initial.noneRetained.contextCapacity, 10_000);
  assert.equal(result.initial.allRetained.contextCapacity, 10_000);
  assert.equal(result.initial.allRetained.itemCount, 2);
  assert.equal(result.initial.allRetained.tokensUsed, 2_600);
  assert.equal(result.initial.noneRetained.level, "good");
  assert.equal(result.initial.allRetained.display, "66");
  assert.equal(result.initial.allRetained.level, "slow-down");
  assert.deepEqual(result.initial.reachableLevels, [
    "good",
    "warning",
    "slow-down",
  ]);
  assert.deepEqual(result.initial.impossibleLevels, ["strong-warning"]);
  verifyWitnesses(input, result.initial, input.initial.items);

  // Step 1 adds a tool marked resident: true, which must NOT increase capacity
  const step1 = result.steps[0];
  assert.equal(step1.noneRetained.contextCapacity, 10_000);
  assert.equal(step1.allRetained.contextCapacity, 10_000);
  verifyWitnesses(input, step1, [
    ...input.initial.items,
    { ...input.groups[0][0], resident: false },
  ]);
});

test("uses half-up rounding ties when determining reachable displayed levels", () => {
  // With totalContext = 100_000 and multiplier = 5: score = (count + tokens / 200) / 2
  // Loaded tool of 9_580 tokens:
  //   none = (1 + 9580 / 200) / 2 = 24.45 -> displays "24.5" (good)
  //   with 0-token uncertain tool = (2 + 9580 / 200) / 2 = 24.95 -> displays "25" (warning)
  const input = {
    initial: {
      items: [tool(0, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [[], [tool(9_580)]],
  };

  const result = scoreRetentionLevelReachability(input);
  assert.deepEqual(result.initial.reachableLevels, ["good"]);
  assert.deepEqual(result.steps[0].reachableLevels, ["good"]);
  assert.equal(result.steps[1].noneRetained.display, "24.5");
  assert.equal(result.steps[1].noneRetained.level, "good");
  assert.equal(result.steps[1].allRetained.display, "25");
  assert.equal(result.steps[1].allRetained.level, "warning");
  assert.deepEqual(result.steps[1].reachableLevels, ["good", "warning"]);
  assert.deepEqual(result.steps[1].skippedIntermediateLevels, []);
  assert.deepEqual(result.steps[1].impossibleLevels, [
    "slow-down",
    "strong-warning",
  ]);
  verifyWitnesses(input, result.steps[1], [
    ...input.initial.items,
    ...input.groups[0],
    ...input.groups[1],
  ]);
});

test("keeps unknown capacity incomplete without claiming reachable or impossible levels", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    const result = scoreRetentionLevelReachability({
      initial: {
        items: [skill(500, { loaded: false })],
        uncertainItemIndexes: [0],
        ...context,
      },
      groups: [[], [tool(400)]],
    });

    assert.equal(result.enumerationComplete, false);
    assert.equal(result.hasUnknownContext, true);
    for (const prefix of [result.initial, ...result.steps]) {
      assert.equal(prefix.outcome, "unknown-context");
      assert.equal(prefix.complete, false);
      assert.equal(prefix.endpointLevelsDiffer, false);
      assert.deepEqual(prefix.reachableLevels, []);
      assert.deepEqual(prefix.witnesses, []);
      assert.deepEqual(prefix.skippedIntermediateLevels, []);
      assert.deepEqual(prefix.impossibleLevels, []);
    }
  }
});

test("bounds enumeration explicitly and never claims impossible levels for larger sets", () => {
  const input = {
    initial: {
      items: [
        tool(1_000, { loaded: false }),
        tool(1_000, { loaded: false }),
        tool(1_000, { loaded: false }),
      ],
      totalContext: 10_000,
      uncertainItemIndexes: [0, 1, 2],
    },
    groups: [[tool(500)]],
    maxUncertainItems: 2,
  };

  const result = scoreRetentionLevelReachability(input);
  assert.equal(result.enumerationComplete, false);
  assert.equal(result.hasUnknownContext, false);
  assert.equal(result.uncertainItemCount, 3);
  assert.equal(result.maxUncertainItems, 2);

  assert.equal(result.initial.outcome, "incomplete");
  assert.equal(result.initial.complete, false);
  assert.equal(result.initial.evaluatedSubsetCount, 2);
  assert.equal(result.initial.endpointLevelsDiffer, true);
  assert.deepEqual(result.initial.reachableLevels, ["good", "strong-warning"]);
  assert.deepEqual(result.initial.skippedIntermediateLevels, []);
  assert.deepEqual(result.initial.impossibleLevels, []);
  verifyWitnesses(input, result.initial, input.initial.items);

  // Default bound also triggers incomplete mode without enumerating 2^13 subsets
  const oversized = Array.from(
    { length: DEFAULT_MAX_UNCERTAIN_ITEMS + 1 },
    () => tool(100, { loaded: false }),
  );
  const defaultBounded = scoreRetentionLevelReachability({
    initial: {
      items: oversized,
      totalContext: 10_000,
      uncertainItemIndexes: oversized.map((_, index) => index),
    },
    groups: [],
  });
  assert.equal(defaultBounded.enumerationComplete, false);
  assert.equal(defaultBounded.maxUncertainItems, DEFAULT_MAX_UNCERTAIN_ITEMS);
  assert.equal(defaultBounded.initial.outcome, "incomplete");
  assert.equal(defaultBounded.initial.evaluatedSubsetCount, 2);
  assert.deepEqual(defaultBounded.initial.skippedIntermediateLevels, []);
  assert.deepEqual(defaultBounded.initial.impossibleLevels, []);
});

test("rejects invalid inputs and does not mutate caller data", () => {
  const initialItems = [
    tool(100, { loaded: false }),
    tool(200, { loaded: true }),
    tool(300, { loaded: false, resident: true }),
  ];
  const groups = [[tool(50)]];
  const initialSnapshot = structuredClone(initialItems);
  const groupsSnapshot = structuredClone(groups);

  for (const maxUncertainItems of [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.throws(
      () =>
        scoreRetentionLevelReachability({
          initial: {
            items: initialItems,
            totalContext: 10_000,
            uncertainItemIndexes: [0],
          },
          groups,
          maxUncertainItems,
        }),
      RangeError,
    );
  }

  for (const uncertainItemIndexes of [[0, 0], [-1], [3], [1], [2]]) {
    assert.throws(
      () =>
        scoreRetentionLevelReachability({
          initial: {
            items: initialItems,
            totalContext: 10_000,
            uncertainItemIndexes,
          },
          groups,
          maxUncertainItems: 0,
        }),
      RangeError,
    );
  }

  assert.throws(
    () =>
      scoreRetentionLevelReachability({
        initial: {
          items: initialItems,
          totalContext: 10_000,
          uncertainItemIndexes: [0],
        },
        groups: new Array(1),
      }),
    TypeError,
  );

  assert.throws(
    () =>
      scoreRetentionLevelReachability({
        initial: {
          items: initialItems,
          totalContext: 10_000,
          uncertainItemIndexes: [0],
        },
        groups: [new Array(1)],
      }),
    TypeError,
  );

  const valid = scoreRetentionLevelReachability({
    initial: {
      items: initialItems,
      totalContext: 10_000,
      uncertainItemIndexes: [0],
    },
    groups,
  });
  assert.equal(valid.enumerationComplete, true);
  assert.deepEqual(initialItems, initialSnapshot);
  assert.deepEqual(groups, groupsSnapshot);
});
