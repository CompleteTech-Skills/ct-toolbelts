import assert from "node:assert/strict";
import test from "node:test";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";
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

const levelAt = (intervals, multiplier) =>
  intervals.levels.find(({ multipliers }) => multipliers.includes(multiplier))
    ?.level ?? null;

function independentlyMaterializeEndpoints(initial, prefixItems, multipliers) {
  const items = [
    ...initial.items,
    ...prefixItems.map((item) => ({ ...item, resident: false })),
  ];
  const uncertain = new Set(initial.uncertainItemIndexes ?? []);
  const makeEndpoint = (retained) => ({
    ...initial,
    items: items.map((item, index) =>
      uncertain.has(index)
        ? {
            ...item,
            inContext: retained,
            ...(item.resident && item.residentTokens === undefined
              ? { residentTokens: item.tokens }
              : {}),
          }
        : item,
    ),
  });
  return [makeEndpoint(false), makeEndpoint(true)].map((input) =>
    compareLoadScoreMultiplierDisplayIntervals(input, multipliers),
  );
}

test("replays retention endpoints at each prefix across multipliers", () => {
  const multipliers = [0, 2.5, 5, 10];
  const initial = {
    items: [
      // Current text grew after the fixed measurement; capacity uses 300.
      skill(1_200, {
        loaded: false,
        resident: true,
        residentTokens: 300,
      }),
      // Its unloaded text may remain, but this code-mode definition is hidden.
      tool(900, {
        loaded: false,
        definitionInContext: false,
      }),
      skill(600, { loaded: false }),
    ],
    freeContext: 5_000,
    uncertainItemIndexes: [1, 2],
  };
  const groups = [
    [tool(400), skill(250)],
    [tool(800, { definitionInContext: false })],
  ];
  const replays = new Map(
    multipliers.map((multiplier) => [
      multiplier,
      scoreUncertainLoadSequence({
        initial: { ...initial, multiplier },
        groups,
      }),
    ]),
  );
  const prefixes = [
    [],
    ...groups.map((_, index) =>
      groups.slice(0, index + 1).flatMap((group) => group),
    ),
  ];

  for (const [prefixIndex, prefixItems] of prefixes.entries()) {
    const [noneRetained, allRetained] = independentlyMaterializeEndpoints(
      initial,
      prefixItems,
      multipliers,
    );
    for (const multiplier of multipliers) {
      const noneLevel = levelAt(noneRetained, multiplier);
      const allLevel = levelAt(allRetained, multiplier);
      const replay = replays.get(multiplier);
      const comparison =
        prefixIndex === 0
          ? replay.initial
          : replay.steps[prefixIndex - 1].comparison;
      assert.equal(comparison.noneRetained.level, noneLevel);
      assert.equal(comparison.allRetained.level, allLevel);
      assert.equal(comparison.levelsDiffer, noneLevel !== allLevel);
    }
  }
});

test("anchors default multiplier replay to all five documented examples", () => {
  const examples = [
    {
      groups: [
        Array.from({ length: 7 }, () => tool(900)),
        Array.from({ length: 13 }, () => tool(900)),
      ],
      context: { totalContext: 1_000_000 },
      display: "14.5",
      level: "good",
    },
    {
      groups: [
        Array.from({ length: 10 }, () => tool(300)),
        Array.from({ length: 10 }, () => tool(300)),
      ],
      context: { totalContext: 200_000 },
      display: "17.5",
      level: "good",
    },
    {
      groups: [
        Array.from({ length: 12 }, () => tool(900)),
        Array.from({ length: 8 }, () => tool(900)),
      ],
      context: { totalContext: 200_000 },
      display: "32.5",
      level: "warning",
    },
    {
      groups: [
        Array.from({ length: 5 }, () => tool(300)),
        Array.from({ length: 15 }, () => tool(300)),
      ],
      context: { totalContext: 32_000 },
      display: "56.9",
      level: "slow-down",
    },
    {
      groups: [
        Array.from({ length: 10 }, () => tool(900)),
        Array.from({ length: 10 }, () => tool(900)),
      ],
      context: { freeContext: 60_000 },
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const replay = scoreUncertainLoadSequence({
      initial: { items: [], ...example.context },
      groups: example.groups,
    });
    const final = replay.steps.at(-1).comparison;
    assert.equal(final.noneRetained.display, example.display);
    assert.equal(final.noneRetained.level, example.level);
    assert.deepEqual(final.allRetained, final.noneRetained);
  }
});

test("disagreement disappears at multiplier five, then returns at a later prefix", () => {
  const multipliers = [0, 5];
  const initial = {
    items: [
      ...Array.from({ length: 48 }, () => tool(0)),
      tool(0, { loaded: false }),
      tool(800),
    ],
    totalContext: 10_000,
    uncertainItemIndexes: [48],
  };
  const groups = [[tool(180)]];
  const replayAtZero = scoreUncertainLoadSequence({
    initial: { ...initial, multiplier: 0 },
    groups,
  });
  const replayAtFive = scoreUncertainLoadSequence({
    initial: { ...initial, multiplier: 5 },
    groups,
  });

  assert.equal(replayAtZero.initial.noneRetained.display, "24.5");
  assert.equal(replayAtZero.initial.allRetained.display, "25");
  assert.equal(replayAtZero.initial.outcome, "disagree");
  assert.equal(replayAtZero.initial.noneRetained.level, "good");
  assert.equal(replayAtZero.initial.allRetained.level, "warning");
  assert.equal(replayAtFive.initial.outcome, "agree");
  assert.equal(replayAtFive.initial.noneRetained.level, "warning");
  assert.equal(replayAtFive.initial.allRetained.level, "warning");

  // The shared measured tokens move both endpoints into warning at multiplier 5.
  const [noneAtStart, allAtStart] = independentlyMaterializeEndpoints(
    initial,
    [],
    multipliers,
  );
  assert.equal(levelAt(noneAtStart, 5), "warning");
  assert.equal(levelAt(allAtStart, 5), "warning");
  assert.equal(replayAtZero.initial.outcome, "disagree");

  const [noneAtNextPrefix, allAtNextPrefix] = independentlyMaterializeEndpoints(
    initial,
    groups[0],
    multipliers,
  );
  assert.equal(levelAt(noneAtNextPrefix, 5), "warning");
  assert.equal(levelAt(allAtNextPrefix, 5), "slow-down");
  assert.equal(replayAtFive.steps[0].comparison.levelsDiffer, true);
});

test("covers half-up, zero multiplier, and unknown capacity", () => {
  const boundary = scoreUncertainLoadSequence({
    initial: {
      items: [tool(0, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [[tool(9_580)]],
  });
  assert.equal(boundary.steps[0].comparison.noneRetained.display, "24.5");
  assert.equal(boundary.steps[0].comparison.allRetained.display, "25");
  assert.equal(boundary.steps[0].comparison.outcome, "disagree");

  const zero = compareLoadScoreMultiplierDisplayIntervals(
    { items: [skill(0), skill(0)], totalContext: 1_000 },
    [0],
  );
  assert.equal(levelAt(zero, 0), "good");

  const unknown = scoreUncertainLoadSequence({
    initial: {
      items: [skill(100, { loaded: false })],
      uncertainItemIndexes: [0],
    },
    groups: [[tool(200)]],
  });
  assert.equal(unknown.initial.outcome, "unknown-context");
  assert.equal(unknown.steps[0].comparison.outcome, "unknown-context");
  const unknownIntervals = compareLoadScoreMultiplierDisplayIntervals(
    { items: [skill(100)] },
    [0, 5],
  );
  assert.deepEqual(unknownIntervals.unknownMultipliers, [0, 5]);
});
