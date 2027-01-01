import assert from "node:assert/strict";
import test from "node:test";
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

function classify(comparison) {
  const outcome =
    comparison.noneRetained.level === null ||
    comparison.allRetained.level === null
      ? "unknown-context"
      : comparison.levelsDiffer
        ? "disagree"
        : "agree";
  return { ...comparison, outcome };
}

function fullPrefixReference(input) {
  let firstDisagreementStep = null;
  let hasUnknownContext = false;
  const record = (comparison, step) => {
    if (comparison.outcome === "unknown-context") {
      hasUnknownContext = true;
    } else if (
      comparison.outcome === "disagree" &&
      firstDisagreementStep === null
    ) {
      firstDisagreementStep = step;
    }
  };

  const initial = classify(compareRetentionUncertainty(input.initial));
  record(initial, 0);

  const items = [...input.initial.items];
  const steps = [];
  for (let index = 0; index < input.groups.length; index += 1) {
    for (const item of input.groups[index]) {
      items.push({ ...item, resident: false });
    }
    const comparison = classify(
      compareRetentionUncertainty({ ...input.initial, items }),
    );
    const step = index + 1;
    record(comparison, step);
    steps.push({ step, comparison });
  }

  return { initial, steps, firstDisagreementStep, hasUnknownContext };
}

test("matches full-prefix scoring across all five decisions.md examples", () => {
  const examples = [
    {
      context: { totalContext: 1_000_000 },
      groups: [
        Array.from({ length: 5 }, () => tool(900)),
        [],
        Array.from({ length: 15 }, () => tool(900)),
      ],
      display: "14.5",
      level: "good",
    },
    {
      context: { totalContext: 200_000 },
      groups: [
        Array.from({ length: 10 }, () => tool(300)),
        Array.from({ length: 10 }, () => tool(300)),
      ],
      display: "17.5",
      level: "good",
    },
    {
      context: { totalContext: 200_000 },
      groups: [
        Array.from({ length: 12 }, () => tool(900)),
        Array.from({ length: 8 }, () => tool(900)),
      ],
      display: "32.5",
      level: "warning",
    },
    {
      context: { totalContext: 32_000 },
      groups: [
        Array.from({ length: 8 }, () => tool(300)),
        Array.from({ length: 12 }, () => tool(300)),
      ],
      display: "56.9",
      level: "slow-down",
    },
    {
      context: { freeContext: 60_000 },
      groups: [
        Array.from({ length: 6 }, () => tool(900)),
        Array.from({ length: 14 }, () => tool(900)),
      ],
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const input = {
      initial: { items: [], ...example.context },
      groups: example.groups,
    };
    const actual = scoreUncertainLoadSequence(input);
    const expected = fullPrefixReference(input);
    assert.deepEqual(actual, expected);

    const last = actual.steps.at(-1).comparison;
    assert.equal(last.noneRetained.display, example.display);
    assert.equal(last.allRetained.display, example.display);
    assert.equal(last.noneRetained.level, example.level);
  }
});

test("matches full-prefix scoring with hidden definitions, retained unloaded skills, empty groups, and resized residents", () => {
  const input = {
    initial: {
      items: [
        skill(1_200, {
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 300,
        }),
        tool(400, {
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 700,
        }),
        skill(800, { loaded: false }),
        tool(1_500, { loaded: false, definitionInContext: false }),
      ],
      freeContext: 12_000,
      uncertainItemIndexes: [2, 3],
    },
    groups: [
      [],
      [
        tool(900, { definitionInContext: false }),
        skill(600, { loaded: false, inContext: true }),
      ],
      [
        tool(500, { resident: true, residentTokens: 2_000 }),
        skill(400, { loaded: false, inContext: false }),
      ],
      [],
      [tool(750), skill(0, { loaded: false, inContext: true })],
    ],
  };

  const actual = scoreUncertainLoadSequence(input);
  const expected = fullPrefixReference(input);
  assert.deepEqual(actual, expected);

  // Resident capacity stays fixed at freeContext + 300 + 700 across all steps.
  assert.equal(actual.initial.noneRetained.contextCapacity, 13_000);
  assert.equal(actual.initial.allRetained.contextCapacity, 13_000);
  for (const step of actual.steps) {
    assert.equal(step.comparison.noneRetained.contextCapacity, 13_000);
    assert.equal(step.comparison.allRetained.contextCapacity, 13_000);
  }
});

test("matches full-prefix scoring with custom multipliers including zero and fractional values", () => {
  for (const multiplier of [0, 3, 2.5, 10]) {
    const input = {
      initial: {
        items: [
          skill(400, { loaded: true }),
          tool(600, { loaded: false }),
          tool(800, { loaded: false, definitionInContext: false }),
        ],
        totalContext: 10_000,
        multiplier,
        uncertainItemIndexes: [1, 2],
      },
      groups: [
        [skill(300, { loaded: false, inContext: true })],
        [],
        [tool(1_000)],
      ],
    };

    assert.deepEqual(
      scoreUncertainLoadSequence(input),
      fullPrefixReference(input),
    );
  }
});

test("keeps unknown capacity distinct from agreement at every step", () => {
  for (const context of [{}, { totalContext: 0 }, { freeContext: 0 }]) {
    const input = {
      initial: {
        items: [skill(500, { loaded: false })],
        uncertainItemIndexes: [0],
        ...context,
      },
      groups: [
        [],
        [tool(300)],
        [skill(200, { loaded: false, inContext: true })],
      ],
    };

    const actual = scoreUncertainLoadSequence(input);
    const expected = fullPrefixReference(input);
    assert.deepEqual(actual, expected);
    assert.equal(actual.hasUnknownContext, true);
    assert.equal(actual.firstDisagreementStep, null);
    assert.equal(actual.initial.outcome, "unknown-context");
    for (const step of actual.steps) {
      assert.equal(step.comparison.outcome, "unknown-context");
      assert.equal(step.comparison.noneRetained.display, "unknown");
      assert.equal(step.comparison.allRetained.display, "unknown");
    }
  }
});

test("tracks half-up rounding disagreement followed by convergence", () => {
  const input = {
    initial: {
      items: [tool(0, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [[], [tool(9_580)], [tool(200)]],
  };

  const actual = scoreUncertainLoadSequence(input);
  const expected = fullPrefixReference(input);
  assert.deepEqual(actual, expected);

  assert.equal(actual.initial.outcome, "agree");
  assert.equal(actual.steps[0].comparison.outcome, "agree");
  assert.equal(actual.steps[1].comparison.noneRetained.display, "24.5");
  assert.equal(actual.steps[1].comparison.noneRetained.level, "good");
  assert.equal(actual.steps[1].comparison.allRetained.display, "25");
  assert.equal(actual.steps[1].comparison.allRetained.level, "warning");
  assert.equal(actual.steps[1].comparison.outcome, "disagree");
  assert.equal(actual.steps[2].comparison.outcome, "agree");
  assert.equal(actual.firstDisagreementStep, 2);
});

test("retains exact fallback equivalence for fractional inputs and safe-integer boundaries", () => {
  const cases = [
    {
      initial: {
        items: [skill(0.1, { loaded: true }), tool(0.2, { loaded: false })],
        totalContext: 10,
        uncertainItemIndexes: [1],
      },
      groups: [[tool(0.3)], [skill(0.4)]],
    },
    {
      initial: {
        items: [tool(100, { loaded: false })],
        freeContext: 10_000.5,
        uncertainItemIndexes: [0],
      },
      groups: [[tool(200)], [tool(300)]],
    },
    {
      initial: {
        items: [tool(100, { loaded: false })],
        totalContext: 10_000,
        uncertainItemIndexes: [0],
      },
      groups: [[tool(200)], [tool(0.1)], [tool(0.2)], [tool(300)]],
    },
    {
      initial: {
        items: [tool(Number.MAX_SAFE_INTEGER - 10, { loaded: true })],
        totalContext: Number.MAX_SAFE_INTEGER,
      },
      groups: [[tool(5)], [tool(20)], [tool(100)]],
    },
  ];

  for (const input of cases) {
    assert.deepEqual(
      scoreUncertainLoadSequence(input),
      fullPrefixReference(input),
    );
  }
});

test("bounds repeated work on a long sequence using deterministic property read counts", () => {
  const groupCount = 250;
  let initialTokenReads = 0;
  let groupTokenReads = 0;

  const makeCountedItem = (kind, tokens, extra, onRead) => {
    const item = { kind, loaded: true, ...extra };
    Object.defineProperty(item, "tokens", {
      enumerable: true,
      get() {
        onRead();
        return tokens;
      },
    });
    return item;
  };

  const initialItems = [
    makeCountedItem(
      "skill",
      500,
      { loaded: true, resident: true },
      () => (initialTokenReads += 1),
    ),
    makeCountedItem(
      "tool",
      300,
      { loaded: false },
      () => (initialTokenReads += 1),
    ),
  ];

  const groups = Array.from({ length: groupCount }, (_, index) =>
    index % 10 === 0
      ? []
      : [
          makeCountedItem(
            "tool",
            200,
            { definitionInContext: true },
            () => (groupTokenReads += 1),
          ),
          makeCountedItem(
            "tool",
            400,
            { definitionInContext: false },
            () => (groupTokenReads += 1),
          ),
        ],
  );

  const nonEmptyGroupItems = groups.reduce((sum, g) => sum + g.length, 0);
  const input = {
    initial: {
      items: initialItems,
      freeContext: 200_000,
      uncertainItemIndexes: [1],
    },
    groups,
  };

  const result = scoreUncertainLoadSequence(input);
  assert.equal(result.steps.length, groupCount);
  assert.equal(groupTokenReads, nonEmptyGroupItems);
  // Each initial item is read a constant number of times independent of groupCount.
  assert.ok(initialTokenReads <= initialItems.length * 6);
  // Spot-check final step against an independent full-prefix calculation.
  const finalPrefixItems = [
    { kind: "skill", tokens: 500, loaded: true, resident: true },
    { kind: "tool", tokens: 300, loaded: false },
  ];
  for (const group of groups) {
    for (const item of group) {
      finalPrefixItems.push({
        kind: item.kind,
        tokens: item.definitionInContext ? 200 : 400,
        loaded: item.loaded,
        definitionInContext: item.definitionInContext,
        resident: false,
      });
    }
  }
  const expectedFinal = classify(
    compareRetentionUncertainty({ ...input.initial, items: finalPrefixItems }),
  );
  assert.deepEqual(result.steps.at(-1).comparison, expectedFinal);
});

test("rejects missing groups, missing items, and negative tokens without mutating inputs", () => {
  const initialItems = [tool(100, { loaded: false })];
  const groups = [[tool(50)]];
  const initialSnapshot = structuredClone(initialItems);
  const groupsSnapshot = structuredClone(groups);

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

  assert.throws(
    () =>
      scoreUncertainLoadSequence({
        initial: {
          items: initialItems,
          totalContext: 10_000,
          uncertainItemIndexes: [0],
        },
        groups: [new Array(1)],
      }),
    TypeError,
  );

  assert.throws(
    () =>
      scoreUncertainLoadSequence({
        initial: {
          items: initialItems,
          totalContext: 10_000,
          uncertainItemIndexes: [0],
        },
        groups: [[tool(-1)]],
      }),
    RangeError,
  );

  assert.deepEqual(initialItems, initialSnapshot);
  assert.deepEqual(groups, groupsSnapshot);
});
