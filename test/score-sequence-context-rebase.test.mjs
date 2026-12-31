import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const signature = (score) => ({
  itemCount: score.itemCount,
  tokensUsed: score.tokensUsed,
  contextCapacity: score.contextCapacity,
  percentUsed: score.percentUsed,
  rawScore: score.rawScore,
  display: score.display,
  level: score.level,
});

function firstReachedIncludingStart(initial, steps) {
  const result = { warning: null, slowDown: null, strongWarning: null };
  const ranks = { good: 0, warning: 1, "slow-down": 2, "strong-warning": 3 };
  const scores = [initial, ...steps.map(({ score }) => score)];
  for (const [step, score] of scores.entries()) {
    if (score.level === null) continue;
    const rank = ranks[score.level];
    if (rank >= 1 && result.warning === null) result.warning = step;
    if (rank >= 2 && result.slowDown === null) result.slowDown = step;
    if (rank >= 3 && result.strongWarning === null) result.strongWarning = step;
  }
  return result;
}

test("every suffix of each documented example survives a fresh measurement", () => {
  const examples = [
    { name: "1M, 20 × 900", capacity: 1_000_000, tokens: 900, display: "14.5" },
    { name: "200K, 20 × 300", capacity: 200_000, tokens: 300, display: "17.5" },
    { name: "200K, 20 × 900", capacity: 200_000, tokens: 900, display: "32.5" },
    { name: "32K, 20 × 300", capacity: 32_000, tokens: 300, display: "56.9" },
    {
      name: "60K free, 20 × 900",
      capacity: 60_000,
      tokens: 900,
      display: "85",
    },
  ];

  for (const example of examples) {
    const originalInitial = {
      items: [],
      ...(example.name.startsWith("60K")
        ? { freeContext: example.capacity }
        : { totalContext: example.capacity }),
    };
    const groups = Array.from({ length: 20 }, () => [tool(example.tokens)]);
    const original = calculateLoadScoreSequence({
      initial: originalInitial,
      groups,
    });
    assert.equal(
      original.steps.at(-1).score.display,
      example.display,
      example.name,
    );

    for (
      let prefixLength = 0;
      prefixLength <= groups.length;
      prefixLength += 1
    ) {
      const prefix = Array.from({ length: prefixLength }, () =>
        tool(example.tokens),
      );
      const residentTokens = prefixLength * example.tokens;
      // Free space is derived from the original capacity and completed items,
      // independently of the score result.
      const measuredFreeSpace = example.capacity - residentTokens;

      for (const representation of ["listed", "summarized"]) {
        const initial = {
          items:
            representation === "listed"
              ? prefix.map((item) => ({ ...item, resident: true }))
              : [],
          freeContext: measuredFreeSpace,
          ...(representation === "summarized"
            ? { residentTokens, residentCount: prefixLength }
            : {}),
        };
        const suffix = groups.slice(prefixLength);
        const rebased = calculateLoadScoreSequence({ initial, groups: suffix });
        const expectedScores = [
          original.steps[prefixLength - 1]?.score ?? original.initial,
          ...original.steps.slice(prefixLength).map(({ score }) => score),
        ];

        assert.deepEqual(
          [
            signature(rebased.initial),
            ...rebased.steps.map(({ score }) => signature(score)),
          ],
          expectedScores.map(signature),
          `${example.name}, prefix ${prefixLength}, ${representation}`,
        );
        assert.equal(
          rebased.initial.contextCapacity,
          measuredFreeSpace + residentTokens,
          `${example.name}, prefix ${prefixLength}: independently restored capacity`,
        );
        assert.deepEqual(
          rebased.firstReached,
          firstReachedIncludingStart(rebased.initial, rebased.steps),
          `${example.name}, prefix ${prefixLength}: crossings include step zero`,
        );
      }
    }
  }
});

test("rebases preserve retained text, invisible definitions, and unknown capacity", () => {
  const retained = tool(900, {
    loaded: false,
    resident: true,
    inContext: true,
  });
  const hidden = tool(1_200, { definitionInContext: false });
  const rebased = calculateLoadScoreSequence({
    initial: { items: [retained], freeContext: 9_100 },
    groups: [[hidden], [tool(100)]],
  });
  assert.deepEqual(
    [rebased.initial, ...rebased.steps.map(({ score }) => score)].map(
      signature,
    ),
    [
      {
        itemCount: 1,
        tokensUsed: 900,
        contextCapacity: 10_000,
        percentUsed: 9,
        rawScore: 23,
        display: "23",
        level: "good",
      },
      {
        itemCount: 1,
        tokensUsed: 900,
        contextCapacity: 10_000,
        percentUsed: 9,
        rawScore: 23,
        display: "23",
        level: "good",
      },
      {
        itemCount: 2,
        tokensUsed: 1_000,
        contextCapacity: 10_000,
        percentUsed: 10,
        rawScore: 26,
        display: "26",
        level: "warning",
      },
    ],
  );
  assert.deepEqual(rebased.firstReached, {
    warning: 2,
    slowDown: null,
    strongWarning: null,
  });

  const unknown = calculateLoadScoreSequence({
    initial: { items: [tool(300, { resident: true })] },
    groups: [[tool(300)]],
  });
  assert.equal(unknown.initial.display, "unknown");
  assert.equal(unknown.steps[0].score.display, "unknown");
  assert.equal(unknown.initial.contextCapacity, null);

  const noMeasurement = calculateLoadScoreSequence({
    initial: { items: [tool(300, { resident: true })] },
    groups: [[tool(300)]],
  });
  assert.equal(noMeasurement.initial.display, "unknown");
  assert.equal(noMeasurement.steps[0].score.level, null);
});

test("chat consumption before remeasurement reduces independently derived capacity", () => {
  const capacityBeforeChat = 10_000;
  const chatTokens = 2_000;
  const residentTokens = 900;
  const measuredFreeSpace = capacityBeforeChat - chatTokens - residentTokens;
  const result = calculateLoadScoreSequence({
    initial: {
      items: [tool(residentTokens, { resident: true })],
      freeContext: measuredFreeSpace,
    },
    groups: [[tool(900)]],
  });

  assert.equal(measuredFreeSpace, 7_100);
  assert.equal(result.initial.contextCapacity, 8_000);
  assert.deepEqual(signature(result.steps[0].score), {
    itemCount: 2,
    tokensUsed: 1_800,
    contextCapacity: 8_000,
    percentUsed: 22.5,
    rawScore: 57.25,
    display: "57.3",
    level: "slow-down",
  });
});

test("half-up warning boundaries remain crossings at rebased step zero", () => {
  const cases = [
    { tokens: 489, threshold: "25", level: "warning" },
    { tokens: 989, threshold: "50", level: "slow-down" },
    { tokens: 1_489, threshold: "75", level: "strong-warning" },
  ];

  for (const boundary of cases) {
    const resident = tool(boundary.tokens, { resident: true });
    const tied = calculateLoadScoreSequence({
      initial: { items: [resident], freeContext: 5_000 - boundary.tokens },
      groups: [[tool(1)]],
    });
    assert.equal(tied.initial.rawScore, Number(boundary.threshold) - 0.05);
    assert.equal(tied.initial.display, boundary.threshold);
    assert.equal(tied.initial.level, boundary.level);
    const levelKey =
      boundary.threshold === "25"
        ? "warning"
        : boundary.threshold === "50"
          ? "slowDown"
          : "strongWarning";
    assert.equal(tied.firstReached[levelKey], 0);

    const belowTie = calculateLoadScoreSequence({
      initial: { items: [resident], freeContext: 5_001 - boundary.tokens },
      groups: [],
    });
    assert.equal(
      belowTie.initial.display,
      boundary.threshold === "25"
        ? "24.9"
        : boundary.threshold === "50"
          ? "49.9"
          : "74.9",
    );
    assert.equal(
      belowTie.initial.level,
      boundary.level === "warning"
        ? "good"
        : boundary.level === "slow-down"
          ? "warning"
          : "slow-down",
    );
    assert.equal(belowTie.firstReached[levelKey], null);
  }
});

test("a changed multiplier is carried through the remeasurement forecast", () => {
  const result = calculateLoadScoreSequence({
    initial: {
      items: [tool(1_000, { resident: true })],
      freeContext: 9_000,
      multiplier: 10,
    },
    groups: [[tool(1_000)]],
  });
  assert.equal(result.initial.contextCapacity, 10_000);
  assert.equal(result.initial.rawScore, 50.5);
  assert.equal(result.steps[0].score.rawScore, 101);
  assert.equal(result.steps[0].score.display, "101");
  assert.equal(result.steps[0].score.level, "strong-warning");
  assert.deepEqual(result.firstReached, {
    warning: 0,
    slowDown: 0,
    strongWarning: 1,
  });
});
