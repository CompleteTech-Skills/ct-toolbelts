import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import {
  calculateFirstWarningCapacities,
  DEFAULT_WARNING_THRESHOLDS,
} from "../packages/core/src/score-first-warning-capacity.ts";

const THRESHOLD_KEYS = [
  [25, "warning"],
  [50, "slowDown"],
  [75, "strongWarning"],
];

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function withCapacity(input, capacity) {
  if (input.freeContext !== undefined) {
    return { ...input, freeContext: capacity };
  }
  return { ...input, totalContext: capacity };
}

function buildPrefixes(initial, groups) {
  const prefixes = [[...initial.items]];
  const running = [...initial.items];
  for (const group of groups) {
    // Match calculateLoadScoreSequence: additions never become measured residents.
    running.push(...group.map((item) => ({ ...item, resident: false })));
    prefixes.push([...running]);
  }
  return prefixes;
}

function assertSequenceMatchesCapacities(initial, groups) {
  const sequence = calculateLoadScoreSequence({ initial, groups });
  const prefixes = buildPrefixes(initial, groups);
  const scores = [sequence.initial, ...sequence.steps.map((s) => s.score)];
  const hasCapacity =
    initial.freeContext !== undefined || initial.totalContext !== undefined;
  const givenCapacity =
    initial.freeContext !== undefined
      ? initial.freeContext
      : initial.totalContext;

  assert.equal(scores.length, prefixes.length);

  const predictedFirstReached = {
    warning: null,
    slowDown: null,
    strongWarning: null,
  };

  for (let step = 0; step < prefixes.length; step++) {
    const prefixInput = { ...initial, items: prefixes[step] };
    const capacities = calculateFirstWarningCapacities(prefixInput);
    const score = scores[step];

    assert.deepEqual(
      capacities.map((c) => c.threshold),
      [...DEFAULT_WARNING_THRESHOLDS],
    );

    for (const [threshold, key] of THRESHOLD_KEYS) {
      const entry = capacities.find((c) => c.threshold === threshold);
      assert.ok(entry);

      if (entry.status === "impossible") {
        assert.equal(entry.availableContext, null);
        assert.ok(
          score.itemCount / 2 >= threshold,
          `step ${step} threshold ${threshold}: item count ${score.itemCount} alone must reach limit`,
        );
        if (hasCapacity && score.display !== "unknown") {
          assert.ok(Number(score.display) >= threshold);
          if (predictedFirstReached[key] === null) {
            predictedFirstReached[key] = step;
          }
        }
        continue;
      }

      if (entry.status === "unknown") {
        assert.equal(entry.availableContext, null);
        assert.equal(hasCapacity, false);
        assert.equal(score.display, "unknown");
        assert.equal(score.level, null);
        continue;
      }

      assert.equal(entry.status, "possible");
      assert.equal(hasCapacity, true);
      const boundary = entry.availableContext;
      assert.ok(Number.isSafeInteger(boundary) && boundary >= 0);

      // Vary whole available space immediately around this prefix boundary.
      const atBoundary = calculateLoadScoreSequence({
        initial: withCapacity(initial, boundary),
        groups,
      });
      const atBoundaryScore =
        step === 0 ? atBoundary.initial : atBoundary.steps[step - 1].score;
      assert.notEqual(atBoundaryScore.display, "unknown");
      assert.ok(
        Number(atBoundaryScore.display) < threshold,
        `step ${step} threshold ${threshold}: capacity ${boundary} should stay below limit (got ${atBoundaryScore.display})`,
      );
      const atBoundaryReached = atBoundary.firstReached[key];
      assert.ok(
        atBoundaryReached === null || atBoundaryReached > step,
        `step ${step} threshold ${threshold}: capacity ${boundary} should not trigger at or before step ${step} (got ${atBoundaryReached})`,
      );

      if (boundary > 0) {
        const belowBoundary = calculateLoadScoreSequence({
          initial: withCapacity(initial, boundary - 1),
          groups,
        });
        const belowBoundaryScore =
          step === 0
            ? belowBoundary.initial
            : belowBoundary.steps[step - 1].score;
        if (belowBoundaryScore.display === "unknown") {
          assert.equal(boundary - 1, 0);
          assert.equal(belowBoundaryScore.contextCapacity, 0);
          assert.equal(belowBoundaryScore.level, null);
        } else {
          assert.ok(
            Number(belowBoundaryScore.display) >= threshold,
            `step ${step} threshold ${threshold}: capacity ${boundary - 1} should reach limit (got ${belowBoundaryScore.display})`,
          );
          const belowBoundaryReached = belowBoundary.firstReached[key];
          assert.ok(
            belowBoundaryReached !== null && belowBoundaryReached <= step,
            `step ${step} threshold ${threshold}: capacity ${boundary - 1} should trigger at or before step ${step} (got ${belowBoundaryReached})`,
          );
        }
      }

      if (score.display !== "unknown") {
        const reachedAtStep = givenCapacity < boundary;
        assert.equal(Number(score.display) >= threshold, reachedAtStep);
        if (reachedAtStep && predictedFirstReached[key] === null) {
          predictedFirstReached[key] = step;
        }
      }
    }
  }

  assert.deepEqual(sequence.firstReached, predictedFirstReached);
  return sequence;
}

test("cross-checks all five documented examples across planned prefixes", () => {
  const examples = [
    {
      name: "20 tools x 900 in 1M total",
      initial: { items: [], totalContext: 1_000_000 },
      tokens: 900,
      expectedRaw: 14.5,
      expectedDisplay: "14.5",
      expectedReached: { warning: null, slowDown: null, strongWarning: null },
    },
    {
      name: "20 tools x 300 in 200k total",
      initial: { items: [], totalContext: 200_000 },
      tokens: 300,
      expectedRaw: 17.5,
      expectedDisplay: "17.5",
      expectedReached: { warning: null, slowDown: null, strongWarning: null },
    },
    {
      name: "20 tools x 900 in 200k total",
      initial: { items: [], totalContext: 200_000 },
      tokens: 900,
      expectedRaw: 32.5,
      expectedDisplay: "32.5",
      expectedReached: { warning: 2, slowDown: null, strongWarning: null },
    },
    {
      name: "20 tools x 300 in 32k free",
      initial: { items: [], freeContext: 32_000 },
      tokens: 300,
      expectedRaw: 56.875,
      expectedDisplay: "56.9",
      expectedReached: { warning: 2, slowDown: 2, strongWarning: null },
    },
    {
      name: "20 tools x 900 in 60k free",
      initial: { items: [], freeContext: 60_000 },
      tokens: 900,
      expectedRaw: 85,
      expectedDisplay: "85",
      expectedReached: { warning: 1, slowDown: 2, strongWarning: 2 },
    },
  ];

  for (const example of examples) {
    const groups = [
      Array.from({ length: 7 }, () => tool(example.tokens)),
      Array.from({ length: 13 }, () => tool(example.tokens)),
    ];
    const sequence = assertSequenceMatchesCapacities(example.initial, groups);
    const finalScore = sequence.steps.at(-1).score;

    assert.equal(finalScore.rawScore, example.expectedRaw, example.name);
    assert.equal(finalScore.display, example.expectedDisplay, example.name);
    assert.deepEqual(
      sequence.firstReached,
      example.expectedReached,
      example.name,
    );
  }
});

test("cross-checks a single group crossing all three warning levels", () => {
  const initial = { items: [tool(100)], totalContext: 10_000 };
  const groups = [Array.from({ length: 10 }, () => tool(300)), [tool(100)]];
  const sequence = assertSequenceMatchesCapacities(initial, groups);

  assert.equal(sequence.initial.level, "good");
  assert.equal(sequence.steps[0].score.level, "strong-warning");
  assert.deepEqual(sequence.firstReached, {
    warning: 1,
    slowDown: 1,
    strongWarning: 1,
  });
});

test("cross-checks count-only unavoidable limits at 50, 100, and 150 items", () => {
  const initial = { items: [], totalContext: 10_000 };
  const groups = [
    Array.from({ length: 49 }, () => tool(0)),
    [tool(0)],
    Array.from({ length: 50 }, () => tool(0)),
    Array.from({ length: 50 }, () => tool(0)),
  ];
  const sequence = assertSequenceMatchesCapacities(initial, groups);

  assert.deepEqual(sequence.firstReached, {
    warning: 2,
    slowDown: 3,
    strongWarning: 4,
  });

  // Verify statuses at each prefix directly.
  const prefixes = buildPrefixes(initial, groups);
  const statusesAt = (step) =>
    calculateFirstWarningCapacities({ ...initial, items: prefixes[step] }).map(
      (c) => c.status,
    );

  assert.deepEqual(statusesAt(1), ["possible", "possible", "possible"]);
  assert.deepEqual(statusesAt(2), ["impossible", "possible", "possible"]);
  assert.deepEqual(statusesAt(3), ["impossible", "impossible", "possible"]);
  assert.deepEqual(statusesAt(4), ["impossible", "impossible", "impossible"]);
});

test("cross-checks hidden code-mode definitions across prefixes", () => {
  const initial = {
    items: [tool(1_000, { definitionInContext: false })],
    totalContext: 10_000,
  };
  const groups = [
    [tool(5_000, { definitionInContext: false })],
    [tool(900)],
    [tool(2_000, { definitionInContext: false })],
    [tool(900)],
  ];
  const sequence = assertSequenceMatchesCapacities(initial, groups);

  assert.equal(sequence.initial.itemCount, 0);
  assert.equal(sequence.steps[0].score.itemCount, 0);
  assert.equal(sequence.steps[0].score.tokensUsed, 0);
  assert.equal(sequence.steps[1].score.itemCount, 1);
  assert.equal(sequence.steps[2].score.itemCount, 1);
  assert.equal(sequence.steps[3].score.itemCount, 2);

  // Hidden definition group must not alter capacity boundaries.
  const prefixes = buildPrefixes(initial, groups);
  assert.deepEqual(
    calculateFirstWarningCapacities({ ...initial, items: prefixes[2] }),
    calculateFirstWarningCapacities({ ...initial, items: prefixes[3] }),
  );
});

test("holds measured free space and original residents fixed across mid-session prefixes", () => {
  const retainedUnloaded = tool(250, {
    loaded: false,
    resident: true,
    inContext: true,
    residentTokens: 400,
  });
  const activeResident = tool(500, {
    loaded: true,
    resident: true,
  });
  const initial = {
    items: [retainedUnloaded, activeResident],
    freeContext: 10_000,
  };
  // Deliberately mark added items as resident: true to confirm the sequence treats them as post-measurement additions.
  const groups = [
    [tool(600, { resident: true }), tool(400, { resident: true })],
    [tool(1_200, { resident: true })],
  ];
  const sequence = assertSequenceMatchesCapacities(initial, groups);

  const expectedCapacity = 10_000 + 400 + 500;
  assert.equal(sequence.initial.contextCapacity, expectedCapacity);
  assert.equal(sequence.initial.itemCount, 2);
  assert.equal(sequence.initial.tokensUsed, 750);

  for (const step of sequence.steps) {
    assert.equal(step.score.contextCapacity, expectedCapacity);
  }
  assert.equal(sequence.steps[0].score.itemCount, 4);
  assert.equal(sequence.steps[0].score.tokensUsed, 1_750);
  assert.equal(sequence.steps[1].score.itemCount, 5);
  assert.equal(sequence.steps[1].score.tokensUsed, 2_950);

  // Confirm boundary variation preserves the fixed resident token sum (900).
  const finalPrefix = buildPrefixes(initial, groups).at(-1);
  const capacities = calculateFirstWarningCapacities({
    ...initial,
    items: finalPrefix,
  });
  for (const entry of capacities) {
    assert.equal(entry.status, "possible");
    const varied = calculateLoadScoreSequence({
      initial: { ...initial, freeContext: entry.availableContext },
      groups,
    });
    assert.equal(
      varied.steps.at(-1).score.contextCapacity,
      entry.availableContext + 900,
    );
  }
});

test("cross-checks unknown capacity including count-only impossibility", () => {
  const initial = { items: [] };
  const groups = [[tool(900)], Array.from({ length: 49 }, () => tool(0))];
  const sequence = assertSequenceMatchesCapacities(initial, groups);

  assert.equal(sequence.initial.display, "unknown");
  assert.ok(sequence.steps.every(({ score }) => score.display === "unknown"));
  assert.deepEqual(sequence.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });

  const prefixes = buildPrefixes(initial, groups);
  assert.deepEqual(
    calculateFirstWarningCapacities({ ...initial, items: prefixes[1] }).map(
      (c) => c.status,
    ),
    ["unknown", "unknown", "unknown"],
  );
  assert.deepEqual(
    calculateFirstWarningCapacities({ ...initial, items: prefixes[2] }).map(
      (c) => c.status,
    ),
    ["impossible", "unknown", "unknown"],
  );
});

test("checks exact half-up ties at 25, 50, and 75 with independent expected numbers", () => {
  // With 1 item and default multiplier 5:
  // rawScore = (1 + 500 * tokens / capacity) / 2
  // capacity = 5000 gives exact .95 ties:
  //   489 -> (1 + 48.9) / 2 = 24.95 -> displays "25" (warning)
  //   989 -> (1 + 98.9) / 2 = 49.95 -> displays "50" (slow-down)
  //  1489 -> (1 + 148.9) / 2 = 74.95 -> displays "75" (strong-warning)
  // At capacity = 5001 each score drops just below the half-up tie (.945/.940/.935).
  const cases = [
    {
      tokens: 489,
      threshold: 25,
      key: "warning",
      expectedRaw: 24.95,
      expectedDisplayAtTie: "25",
      expectedDisplayAbove: "24.9",
      expectedLevelAtTie: "warning",
      expectedLevelAbove: "good",
    },
    {
      tokens: 989,
      threshold: 50,
      key: "slowDown",
      expectedRaw: 49.95,
      expectedDisplayAtTie: "50",
      expectedDisplayAbove: "49.9",
      expectedLevelAtTie: "slow-down",
      expectedLevelAbove: "warning",
    },
    {
      tokens: 1489,
      threshold: 75,
      key: "strongWarning",
      expectedRaw: 74.95,
      expectedDisplayAtTie: "75",
      expectedDisplayAbove: "74.9",
      expectedLevelAtTie: "strong-warning",
      expectedLevelAbove: "slow-down",
    },
  ];

  for (const tie of cases) {
    const initial = { items: [], totalContext: 5_000 };
    const groups = [[tool(tie.tokens)]];
    const atTie = assertSequenceMatchesCapacities(initial, groups);

    assert.equal(atTie.steps[0].score.rawScore, tie.expectedRaw);
    assert.equal(atTie.steps[0].score.display, tie.expectedDisplayAtTie);
    assert.equal(atTie.steps[0].score.level, tie.expectedLevelAtTie);
    assert.equal(atTie.firstReached[tie.key], 1);

    const capacities = calculateFirstWarningCapacities({
      ...initial,
      items: [tool(tie.tokens)],
    });
    const entry = capacities.find((c) => c.threshold === tie.threshold);
    assert.equal(entry.status, "possible");
    assert.equal(entry.availableContext, 5_001);

    const aboveTie = calculateLoadScoreSequence({
      initial: { items: [], totalContext: 5_001 },
      groups,
    });
    assert.equal(aboveTie.steps[0].score.display, tie.expectedDisplayAbove);
    assert.equal(aboveTie.steps[0].score.level, tie.expectedLevelAbove);
    assert.equal(aboveTie.firstReached[tie.key], null);
  }
});
