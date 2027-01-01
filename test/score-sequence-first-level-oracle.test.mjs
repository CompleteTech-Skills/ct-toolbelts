import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const thresholds = [
  ["warning", 250],
  ["slowDown", 500],
  ["strongWarning", 750],
];

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

// The oracle uses the displayed score in tenths, rounded half up with BigInt.
// Its calculation does not call production score code or inspect its output.
function oracleTenths(count, tokens, capacity) {
  const numerator =
    5n * BigInt(count) * BigInt(capacity) + 2_500n * BigInt(tokens);
  const denominator = BigInt(capacity);
  return (2n * numerator + denominator) / (2n * denominator);
}

function oracleDisplay(count, tokens, capacity) {
  const tenths = oracleTenths(count, tokens, capacity);
  const ones = tenths / 10n;
  const decimal = tenths % 10n;
  return `${ones}${decimal === 0n ? "" : `.${decimal}`}`;
}

function qualifies(item) {
  return (
    item.kind === "tool" &&
    (item.loaded || item.resident || item.inContext === true) &&
    item.inContext !== false &&
    item.definitionInContext !== false
  );
}

function expectedSequence(initial, orderedItems, groups, capacity) {
  const initialItems = initial.items.filter(qualifies);
  let count = initialItems.length;
  let tokens = initialItems.reduce((sum, item) => sum + item.tokens, 0);
  const initialDisplay = oracleDisplay(count, tokens, capacity);
  const firstReached = Object.fromEntries(
    thresholds.map(([name, tenths]) => [
      name,
      oracleTenths(count, tokens, capacity) >= BigInt(tenths) ? 0 : null,
    ]),
  );

  const qualifyingPrefixes = [];
  let prefixCount = count;
  let prefixTokens = tokens;
  for (let index = 0; index < orderedItems.length; index += 1) {
    if (qualifies(orderedItems[index])) {
      prefixCount += 1;
      prefixTokens += orderedItems[index].tokens;
    }
    qualifyingPrefixes.push({
      index: index + 1,
      tenths: oracleTenths(prefixCount, prefixTokens, capacity),
    });
  }

  const groupEnds = [];
  let end = 0;
  for (const group of groups) {
    end += group.length;
    groupEnds.push(end);
  }
  for (const [name, threshold] of thresholds) {
    if (firstReached[name] !== null) continue;
    const qualifyingPrefix = qualifyingPrefixes.find(
      ({ tenths }) => tenths >= BigInt(threshold),
    );
    if (!qualifyingPrefix) continue;
    firstReached[name] =
      groupEnds.findIndex((groupEnd) => groupEnd >= qualifyingPrefix.index) + 1;
  }

  const checkpoints = [];
  let consumed = 0;
  count = initialItems.length;
  tokens = initialItems.reduce((sum, item) => sum + item.tokens, 0);
  for (const group of groups) {
    for (const item of group) {
      consumed += 1;
      if (qualifies(item)) {
        count += 1;
        tokens += item.tokens;
      }
    }
    checkpoints.push(oracleDisplay(count, tokens, capacity));
  }
  return { initialDisplay, firstReached, checkpoints };
}

function everyContiguousGrouping(items) {
  const groupings = [];
  for (let cuts = 0; cuts < 2 ** (items.length - 1); cuts += 1) {
    const groups = [];
    let start = 0;
    for (let boundary = 0; boundary < items.length - 1; boundary += 1) {
      if (cuts & (1 << boundary)) {
        groups.push(items.slice(start, boundary + 1));
        start = boundary + 1;
      }
    }
    groups.push(items.slice(start));
    groupings.push(groups);
  }
  return groupings;
}

function assertMatchesOracle(initial, items, groups, capacity, label) {
  const expected = expectedSequence(initial, items, groups, capacity);
  const actual = calculateLoadScoreSequence({ initial, groups });
  assert.equal(
    actual.initial.display,
    expected.initialDisplay,
    `${label}: initial`,
  );
  assert.deepEqual(
    actual.firstReached,
    expected.firstReached,
    `${label}: firstReached`,
  );
  assert.deepEqual(
    actual.steps.map(({ score }) => score.display),
    expected.checkpoints,
    `${label}: checkpoint displays`,
  );
}

test("merging adjacent batches only remaps first threshold steps", () => {
  const retained = tool(147, {
    resident: true,
    loaded: false,
    inContext: true,
  });
  const items = [
    tool(19),
    tool(43, { definitionInContext: false }),
    tool(71),
    tool(163),
    tool(307),
    tool(521),
  ];
  const initial = { items: [retained], freeContext: 1_853 };
  const capacity = 2_000;

  for (const groups of everyContiguousGrouping(items)) {
    const label = groups.map((group) => group.length).join("+");
    assertMatchesOracle(initial, items, groups, capacity, label);
  }
});

test("the five documented loads match the independent oracle across different cuts", () => {
  const examples = [
    {
      capacity: 1_000_000,
      tokens: 900,
      final: "14.5",
      reached: [null, null, null],
    },
    {
      capacity: 200_000,
      tokens: 300,
      final: "17.5",
      reached: [null, null, null],
    },
    { capacity: 200_000, tokens: 900, final: "32.5", reached: [2, null, null] },
    { capacity: 32_000, tokens: 300, final: "56.9", reached: [2, 2, null] },
    { freeContext: 60_000, tokens: 900, final: "85", reached: [1, 2, 2] },
  ];
  const cuts = [
    [1, 19],
    [4, 16],
    [7, 13],
    [10, 10],
    [2, 5, 13],
    [3, 7, 10],
    [6, 6, 8],
  ];

  for (const [exampleIndex, example] of examples.entries()) {
    const items = Array.from({ length: 20 }, () => tool(example.tokens));
    const initial = {
      items: [],
      totalContext: example.capacity,
      freeContext: example.freeContext,
    };
    for (const sizes of cuts) {
      let offset = 0;
      const groups = sizes.map((size) => {
        const group = items.slice(offset, offset + size);
        offset += size;
        return group;
      });
      const label = `example ${exampleIndex + 1}, ${sizes.join("+")}`;
      assertMatchesOracle(
        initial,
        items,
        groups,
        example.capacity ?? example.freeContext,
        label,
      );
      const actual = calculateLoadScoreSequence({ initial, groups });
      assert.equal(
        actual.steps.at(-1).score.display,
        example.final,
        `${label}: final`,
      );
      if (sizes.join(",") === "7,13") {
        assert.deepEqual(
          [
            actual.firstReached.warning,
            actual.firstReached.slowDown,
            actual.firstReached.strongWarning,
          ],
          example.reached,
          `${label}: documented thresholds`,
        );
      }
    }
  }
});

test("step-zero thresholds and unknown capacity stay explicit", () => {
  const alreadyReached = {
    items: [tool(9_780)],
    totalContext: 100_000,
  };
  const additions = [tool(16), tool(900)];
  assertMatchesOracle(
    alreadyReached,
    additions,
    [[additions[0]], [additions[1]]],
    100_000,
    "step-zero threshold",
  );

  const unknownItems = [tool(900), tool(300)];
  const unknownGroups = [[unknownItems[0]], [unknownItems[1]]];
  const unknown = calculateLoadScoreSequence({
    initial: { items: [] },
    groups: unknownGroups,
  });
  assert.equal(unknown.initial.display, "unknown");
  assert.ok(unknown.steps.every(({ score }) => score.display === "unknown"));
  assert.deepEqual(unknown.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });
});
