import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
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

/**
 * Removes the selected fixed resident indexes, records them in residentCount
 * and residentTokens, and remaps uncertainItemIndexes to the shorter list.
 */
function compactFixedResidents(initial, summarizeIndexes) {
  const summarize = new Set(summarizeIndexes);
  const uncertain = new Set(initial.uncertainItemIndexes ?? []);
  const items = [];
  const uncertainItemIndexes = [];
  let residentCount = initial.residentCount ?? 0;
  let residentTokens = initial.residentTokens ?? 0;

  for (let index = 0; index < initial.items.length; index += 1) {
    const item = initial.items[index];
    if (summarize.has(index)) {
      assert.equal(item.resident, true, `item ${index} must be resident`);
      assert.equal(
        uncertain.has(index),
        false,
        `uncertain item ${index} must stay explicit`,
      );
      assert.equal(
        item.residentTokens,
        undefined,
        `resized resident ${index} must stay explicit`,
      );
      assert.notEqual(
        item.definitionInContext,
        false,
        `definition-absent item ${index} must stay explicit`,
      );
      residentCount += 1;
      residentTokens += item.tokens;
      continue;
    }

    if (uncertain.has(index)) {
      uncertainItemIndexes.push(items.length);
    }
    items.push(item);
  }

  return {
    ...initial,
    items,
    uncertainItemIndexes,
    residentCount,
    residentTokens,
  };
}

/**
 * Scores one prefix directly with calculateLoadScore for both retention
 * endpoints without relying on compareRetentionUncertainty.
 */
function directPrefixEndpoints(initial, items) {
  const uncertain = new Set(initial.uncertainItemIndexes ?? []);
  const scoreAt = (retained) =>
    calculateLoadScore({
      ...initial,
      items: items.map((item, index) =>
        uncertain.has(index) ? { ...item, inContext: retained } : item,
      ),
    });
  return {
    noneRetained: scoreAt(false),
    allRetained: scoreAt(true),
  };
}

function assertComparisonMatchesDirect(actual, expected) {
  for (const endpoint of ["noneRetained", "allRetained"]) {
    assert.equal(actual[endpoint].itemCount, expected[endpoint].itemCount);
    assert.equal(actual[endpoint].tokensUsed, expected[endpoint].tokensUsed);
    assert.equal(
      actual[endpoint].contextCapacity,
      expected[endpoint].contextCapacity,
    );
    assert.equal(actual[endpoint].display, expected[endpoint].display);
    assert.equal(actual[endpoint].level, expected[endpoint].level);
    assert.deepEqual(actual[endpoint], expected[endpoint]);
  }
}

function assertSequenceMatchesDirect(actual, initial, groups) {
  const initialDirect = directPrefixEndpoints(initial, initial.items);
  assertComparisonMatchesDirect(actual.initial, initialDirect);

  const prefixItems = [...initial.items];
  const expectedOutcomes = [
    initialDirect.noneRetained.level === null ||
    initialDirect.allRetained.level === null
      ? "unknown-context"
      : initialDirect.noneRetained.level !== initialDirect.allRetained.level
        ? "disagree"
        : "agree",
  ];
  assert.equal(actual.initial.outcome, expectedOutcomes[0]);

  for (let index = 0; index < groups.length; index += 1) {
    for (const item of groups[index]) {
      prefixItems.push({ ...item, resident: false });
    }
    const direct = directPrefixEndpoints(initial, prefixItems);
    const step = actual.steps[index];
    assert.equal(step.step, index + 1);
    assertComparisonMatchesDirect(step.comparison, direct);

    const outcome =
      direct.noneRetained.level === null || direct.allRetained.level === null
        ? "unknown-context"
        : direct.noneRetained.level !== direct.allRetained.level
          ? "disagree"
          : "agree";
    expectedOutcomes.push(outcome);
    assert.equal(step.comparison.outcome, outcome);
    assert.equal(
      step.comparison.levelsDiffer,
      direct.noneRetained.level !== direct.allRetained.level,
    );
  }

  const firstDisagreement = expectedOutcomes.indexOf("disagree");
  assert.equal(
    actual.firstDisagreementStep,
    firstDisagreement === -1 ? null : firstDisagreement,
  );
  assert.equal(
    actual.hasUnknownContext,
    expectedOutcomes.includes("unknown-context"),
  );
}

test("matches direct scores across compacted subsets as endpoints diverge, converge, and diverge again", () => {
  const expandedInitial = {
    items: [
      // Compactible fixed residents (indexes 0..3): 4 items, 2_000 tokens
      skill(1_000, { loaded: false, resident: true }),
      tool(600, { loaded: true, resident: true }),
      skill(0, { loaded: false, resident: true }),
      tool(400, { loaded: false, resident: true }),
      // Growing measured resident (must stay explicit): measured 300, now 900
      skill(900, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      }),
      // Definition-absent measured resident (must stay explicit): measured 500
      tool(1_400, {
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 500,
      }),
      // Uncertain unloaded items (indexes 6..8): 2 counted items, 2_000 tokens
      skill(800, { loaded: false }),
      tool(1_200, { loaded: false }),
      tool(1_500, { loaded: false, definitionInContext: false }),
    ],
    // Measured resident occupancy = 2_000 + 300 + 500 = 2_800, so capacity = 100_000
    freeContext: 97_200,
    uncertainItemIndexes: [6, 7, 8],
  };

  const groups = [
    [],
    // Step 2: diverge (good 22.8 vs warning 28.8) -> firstDisagreementStep = 2
    [tool(2_400), tool(2_400)],
    // Step 3: converge back to warning (28.3 vs 34.3)
    [skill(2_000)],
    // Step 4: diverge again (warning 45.3 vs slow-down 51.3)
    [tool(3_200), tool(3_200), tool(1_000, { definitionInContext: false })],
    // Step 5: converge back to slow-down (50.8 vs 56.8)
    [tool(2_000)],
    // Step 6: diverge again (slow-down 71.8 vs strong-warning 77.8)
    [tool(4_000), tool(4_000)],
  ];

  const expandedResult = scoreUncertainLoadSequence({
    initial: expandedInitial,
    groups,
  });
  assertSequenceMatchesDirect(expandedResult, expandedInitial, groups);
  assert.deepEqual(
    [
      expandedResult.initial.outcome,
      ...expandedResult.steps.map(({ comparison }) => comparison.outcome),
    ],
    ["agree", "agree", "disagree", "agree", "disagree", "agree", "disagree"],
  );
  assert.equal(expandedResult.firstDisagreementStep, 2);
  assert.equal(expandedResult.hasUnknownContext, false);

  // Confirm definition-absent uncertain tool changes neither endpoint count nor tokens
  for (const comparison of [
    expandedResult.initial,
    ...expandedResult.steps.map((step) => step.comparison),
  ]) {
    assert.equal(comparison.noneRetained.contextCapacity, 100_000);
    assert.equal(comparison.allRetained.contextCapacity, 100_000);
    assert.equal(
      comparison.allRetained.itemCount - comparison.noneRetained.itemCount,
      2,
    );
    assert.equal(
      comparison.allRetained.tokensUsed - comparison.noneRetained.tokensUsed,
      2_000,
    );
  }

  const subsets = [[0], [0, 2], [1, 3], [0, 2, 3], [0, 1, 2, 3]];
  for (const subset of subsets) {
    const compactedInitial = compactFixedResidents(expandedInitial, subset);
    const compactedSnapshot = structuredClone(compactedInitial);
    const groupsSnapshot = structuredClone(groups);

    const compactedResult = scoreUncertainLoadSequence({
      initial: compactedInitial,
      groups,
    });

    assert.deepEqual(compactedResult, expandedResult);
    assertSequenceMatchesDirect(compactedResult, compactedInitial, groups);
    assert.deepEqual(compactedInitial, compactedSnapshot);
    assert.deepEqual(groups, groupsSnapshot);
  }
});

test("keeps growing measured resident explicit because summarizing current tokens shifts capacity", () => {
  const expandedInitial = {
    items: [
      skill(500, { loaded: false, resident: true }),
      // Measured at 300 tokens, grew to 900 tokens after measurement
      skill(900, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      }),
      tool(1_000, { loaded: false }),
    ],
    freeContext: 10_000,
    uncertainItemIndexes: [2],
  };
  const groups = [[tool(400)]];

  const expandedResult = scoreUncertainLoadSequence({
    initial: expandedInitial,
    groups,
  });
  const properlyCompacted = compactFixedResidents(expandedInitial, [0]);
  const properlyResult = scoreUncertainLoadSequence({
    initial: properlyCompacted,
    groups,
  });

  assert.deepEqual(properlyResult, expandedResult);
  assert.equal(properlyResult.initial.noneRetained.contextCapacity, 10_800);
  assert.equal(properlyResult.initial.allRetained.contextCapacity, 10_800);

  // Summarizing the grown resident using its current tokens would inflate capacity by 600
  const improperlyCompacted = {
    items: [expandedInitial.items[2]],
    freeContext: expandedInitial.freeContext,
    residentCount: 2,
    residentTokens: 500 + 900,
    uncertainItemIndexes: [0],
  };
  const improperResult = scoreUncertainLoadSequence({
    initial: improperlyCompacted,
    groups,
  });
  assert.equal(improperResult.initial.noneRetained.contextCapacity, 11_400);
  assert.notEqual(
    improperResult.initial.noneRetained.contextCapacity,
    expandedResult.initial.noneRetained.contextCapacity,
  );
});

test("preserves unknown-context outcomes across compacted resident subsets", () => {
  for (const window of [{}, { totalContext: 0 }]) {
    const expandedInitial = {
      items: [
        skill(700, { loaded: false, resident: true }),
        tool(300, { loaded: true, resident: true }),
        // Growing resident stays explicit even when the window is unknown
        skill(800, {
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 250,
        }),
        // Definition-absent tool stays explicit
        tool(1_100, { loaded: false, definitionInContext: false }),
        // Uncertain unloaded skill
        skill(450, { loaded: false }),
      ],
      uncertainItemIndexes: [3, 4],
      ...window,
    };
    const groups = [[], [tool(200)]];

    const expandedResult = scoreUncertainLoadSequence({
      initial: expandedInitial,
      groups,
    });
    assertSequenceMatchesDirect(expandedResult, expandedInitial, groups);
    assert.equal(expandedResult.firstDisagreementStep, null);
    assert.equal(expandedResult.hasUnknownContext, true);

    for (const subset of [[0], [1], [0, 1]]) {
      const compactedInitial = compactFixedResidents(expandedInitial, subset);
      const compactedResult = scoreUncertainLoadSequence({
        initial: compactedInitial,
        groups,
      });

      assert.deepEqual(compactedResult, expandedResult);
      assertSequenceMatchesDirect(compactedResult, compactedInitial, groups);
      assert.equal(compactedResult.initial.outcome, "unknown-context");
      assert.equal(compactedResult.initial.noneRetained.display, "unknown");
      assert.equal(compactedResult.initial.allRetained.display, "unknown");
      assert.equal(compactedResult.initial.noneRetained.level, null);
      assert.equal(compactedResult.initial.allRetained.level, null);
      assert.equal(
        compactedResult.initial.noneRetained.contextCapacity,
        window.totalContext ?? null,
      );
      assert.equal(
        compactedResult.initial.allRetained.contextCapacity,
        window.totalContext ?? null,
      );
    }
  }
});
