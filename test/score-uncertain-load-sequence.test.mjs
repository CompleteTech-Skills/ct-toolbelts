import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";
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
    const result = scoreUncertainLoadSequence({
      initial: { items: [], ...example.context },
      groups: example.groups,
    });
    const baseline = calculateLoadScoreSequence({
      initial: { items: [], ...example.context },
      groups: example.groups,
    });

    assert.equal(result.firstDisagreementStep, null);
    assert.equal(result.hasUnknownContext, false);
    assert.equal(result.initial.outcome, "agree");
    assert.deepEqual(result.initial.noneRetained, baseline.initial);
    assert.deepEqual(result.initial.allRetained, baseline.initial);
    for (let i = 0; i < result.steps.length; i += 1) {
      assert.equal(result.steps[i].step, i + 1);
      assert.equal(result.steps[i].comparison.outcome, "agree");
      assert.equal(result.steps[i].comparison.levelsDiffer, false);
      assert.deepEqual(
        result.steps[i].comparison.noneRetained,
        baseline.steps[i].score,
      );
      assert.deepEqual(
        result.steps[i].comparison.allRetained,
        baseline.steps[i].score,
      );
    }
    const final = result.steps.at(-1).comparison;
    assert.equal(final.noneRetained.display, example.target);
    assert.equal(final.allRetained.display, example.target);
    assert.equal(final.noneRetained.level, example.level);
  }
});

test("records step zero disagreement and preserves it after subsequent convergence", () => {
  const result = scoreUncertainLoadSequence({
    initial: {
      items: [
        ...Array.from({ length: 49 }, () => tool(0)),
        tool(0, { loaded: false }),
      ],
      totalContext: 10_000,
      uncertainItemIndexes: [49],
    },
    groups: [[tool(0)], Array.from({ length: 100 }, () => tool(200))],
  });

  // Step 0: 24.5 (good) vs 25 (warning) -> disagree
  assert.equal(result.initial.noneRetained.display, "24.5");
  assert.equal(result.initial.noneRetained.level, "good");
  assert.equal(result.initial.allRetained.display, "25");
  assert.equal(result.initial.allRetained.level, "warning");
  assert.equal(result.initial.outcome, "disagree");

  // Step 1: 25 (warning) vs 25.5 (warning) -> agree again
  assert.equal(result.steps[0].comparison.noneRetained.display, "25");
  assert.equal(result.steps[0].comparison.allRetained.display, "25.5");
  assert.equal(result.steps[0].comparison.outcome, "agree");
  assert.equal(result.steps[0].comparison.levelsDiffer, false);

  // Step 2: both strong-warning -> agree
  assert.equal(result.steps[1].comparison.noneRetained.level, "strong-warning");
  assert.equal(result.steps[1].comparison.allRetained.level, "strong-warning");
  assert.equal(result.steps[1].comparison.outcome, "agree");

  assert.equal(result.firstDisagreementStep, 0);
  assert.equal(result.hasUnknownContext, false);
});

test("detects a rounded half-up threshold crossing introduced at a later step", () => {
  // With 100_000 totalContext and multiplier 5:
  // score = (count + 500 * tokens / 100_000) / 2 = (count + tokens / 200) / 2
  // At step 0: 0 + 9_780 tokens -> 24.45? Wait: (1 + 9780/200)/2 = (1 + 48.9)/2 = 24.95 -> 25
  // Use uncertain item of 20 tokens (0.05 score diff) and initial loaded tool of 9_760 tokens:
  // Step 0: none = (1 + 9760/200)/2 = 24.9 (good), all = (2 + 9780/200)/2 = 25.45 -> 25.5 (warning)
  // Better: test exact half-up rounding crossing with a single 0-token uncertain skill?
  // With 1 loaded tool of 9_760 tokens, none = 24.9, all = (1 + 9770/200)/2? No, adding an item adds +0.5 to score!
  // So add a 0-token uncertain tool when step 0 is below 24.5 and step 1 lands at 24.45 (displays 24.5) vs 24.95 (displays 25):
  // For count=1 loaded, tokens=9_580: none = (1 + 9580/200)/2 = 24.45 -> 24.5 (good), all = (2 + 9580/200)/2 = 24.95 -> 25 (warning).
  // Put tokens=9_580 in group 1 so step 0 agrees (good vs good) and step 1 disagrees (24.5 vs 25)!
  const result = scoreUncertainLoadSequence({
    initial: {
      items: [tool(0, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [[], [tool(9_580)], [tool(200)]],
  });

  // Step 0: 0 (good) vs 0.5 (good)
  assert.equal(result.initial.noneRetained.display, "0");
  assert.equal(result.initial.allRetained.display, "0.5");
  assert.equal(result.initial.outcome, "agree");

  // Step 1: empty group, unchanged
  assert.equal(result.steps[0].comparison.noneRetained.display, "0");
  assert.equal(result.steps[0].comparison.allRetained.display, "0.5");
  assert.equal(result.steps[0].comparison.outcome, "agree");

  // Step 2: 24.45 rounds half-up to 24.5 (good) vs 24.95 rounds half-up to 25 (warning)
  assert.equal(result.steps[1].comparison.noneRetained.display, "24.5");
  assert.equal(result.steps[1].comparison.noneRetained.level, "good");
  assert.equal(result.steps[1].comparison.allRetained.display, "25");
  assert.equal(result.steps[1].comparison.allRetained.level, "warning");
  assert.equal(result.steps[1].comparison.outcome, "disagree");

  // Step 3: both warning
  assert.equal(result.steps[2].comparison.noneRetained.level, "warning");
  assert.equal(result.steps[2].comparison.allRetained.level, "warning");
  assert.equal(result.steps[2].comparison.outcome, "agree");

  assert.equal(result.firstDisagreementStep, 2);
});

test("matches independently rescored prefixes with hidden definitions, resized residents, and empty groups", () => {
  const initial = {
    items: [
      // Measured resident that expanded after measurement
      skill(1_200, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      }),
      // Measured resident that shrank / was removed after measurement
      tool(400, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 600,
      }),
      // Uncertain unloaded skill
      skill(800, { loaded: false }),
      // Uncertain unloaded tool whose definition is hidden
      tool(1_500, { loaded: false, definitionInContext: false }),
    ],
    freeContext: 10_000,
    multiplier: 3,
    uncertainItemIndexes: [2, 3],
  };

  const groups = [
    [],
    [tool(500, { resident: true }), tool(900, { definitionInContext: false })],
    [skill(1_000), tool(600, { resident: true, residentTokens: 600 })],
  ];

  const result = scoreUncertainLoadSequence({ initial, groups });

  const expectedInitial = compareRetentionUncertainty(initial);
  assert.deepEqual(result.initial.noneRetained, expectedInitial.noneRetained);
  assert.deepEqual(result.initial.allRetained, expectedInitial.allRetained);
  assert.equal(result.initial.levelsDiffer, expectedInitial.levelsDiffer);

  // Independently verify each prefix
  const prefixItems = [...initial.items];
  for (let i = 0; i < groups.length; i += 1) {
    for (const item of groups[i]) {
      prefixItems.push({ ...item, resident: false });
    }
    const independent = compareRetentionUncertainty({
      ...initial,
      items: prefixItems,
    });
    const actual = result.steps[i].comparison;
    assert.deepEqual(actual.noneRetained, independent.noneRetained);
    assert.deepEqual(actual.allRetained, independent.allRetained);
    assert.equal(actual.levelsDiffer, independent.levelsDiffer);
    assert.equal(actual.noneRetained.contextCapacity, 10_000 + 300 + 600);
    assert.equal(actual.allRetained.contextCapacity, 10_000 + 300 + 600);
  }

  // Hidden uncertain tool (index 3) never changes count or tokens
  const noneStep2 = calculateLoadScore({
    ...initial,
    items: [
      initial.items[0],
      initial.items[1],
      { ...initial.items[2], inContext: false },
      { ...initial.items[3], inContext: false },
      { ...groups[1][0], resident: false },
      { ...groups[1][1], resident: false },
    ],
  });
  const allStep2 = calculateLoadScore({
    ...initial,
    items: [
      initial.items[0],
      initial.items[1],
      { ...initial.items[2], inContext: true },
      { ...initial.items[3], inContext: true },
      { ...groups[1][0], resident: false },
      { ...groups[1][1], resident: false },
    ],
  });
  assert.deepEqual(result.steps[1].comparison.noneRetained, noneStep2);
  assert.deepEqual(result.steps[1].comparison.allRetained, allStep2);
  assert.equal(allStep2.itemCount - noneStep2.itemCount, 1);
  assert.equal(allStep2.tokensUsed - noneStep2.tokensUsed, 800);
});

test("keeps unknown context distinct from agreement", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    const result = scoreUncertainLoadSequence({
      initial: {
        items: [skill(500, { loaded: false })],
        uncertainItemIndexes: [0],
        ...context,
      },
      groups: [[], [tool(400)]],
    });

    assert.equal(result.firstDisagreementStep, null);
    assert.equal(result.hasUnknownContext, true);
    assert.equal(result.initial.outcome, "unknown-context");
    assert.equal(result.initial.levelsDiffer, false);
    assert.equal(result.initial.noneRetained.display, "unknown");
    assert.equal(result.initial.allRetained.display, "unknown");
    for (const step of result.steps) {
      assert.equal(step.comparison.outcome, "unknown-context");
      assert.equal(step.comparison.levelsDiffer, false);
      assert.equal(step.comparison.noneRetained.level, null);
      assert.equal(step.comparison.allRetained.level, null);
    }
  }
});

test("rejects invalid uncertain selections and missing groups without mutating inputs", () => {
  const initialItems = [
    tool(100, { loaded: false }),
    tool(200, { loaded: true }),
  ];
  const groups = [[tool(50)]];
  const initialSnapshot = structuredClone(initialItems);
  const groupsSnapshot = structuredClone(groups);

  for (const uncertainItemIndexes of [[0, 0], [-1], [2], [1]]) {
    assert.throws(
      () =>
        scoreUncertainLoadSequence({
          initial: {
            items: initialItems,
            totalContext: 10_000,
            uncertainItemIndexes,
          },
          groups,
        }),
      RangeError,
    );
  }

  const sparseGroups = new Array(1);
  assert.throws(
    () =>
      scoreUncertainLoadSequence({
        initial: {
          items: initialItems,
          totalContext: 10_000,
          uncertainItemIndexes: [0],
        },
        groups: sparseGroups,
      }),
    TypeError,
  );

  const sparseItemGroups = [new Array(1)];
  assert.throws(
    () =>
      scoreUncertainLoadSequence({
        initial: {
          items: initialItems,
          totalContext: 10_000,
          uncertainItemIndexes: [0],
        },
        groups: sparseItemGroups,
      }),
    TypeError,
  );

  assert.deepEqual(initialItems, initialSnapshot);
  assert.deepEqual(groups, groupsSnapshot);
});

test("does not mutate input objects when scoring a valid sequence", () => {
  const item = tool(500, { resident: true });
  const initial = {
    items: [skill(300, { loaded: false })],
    freeContext: 5_000,
    uncertainItemIndexes: [0],
  };
  const groups = [[item]];
  const initialCopy = structuredClone(initial);
  const groupsCopy = structuredClone(groups);

  scoreUncertainLoadSequence({ initial, groups });

  assert.deepEqual(initial, initialCopy);
  assert.deepEqual(groups, groupsCopy);
});
