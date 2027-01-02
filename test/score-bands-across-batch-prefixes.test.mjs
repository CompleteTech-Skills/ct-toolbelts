import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const tools = (count, tokens, extra = {}) =>
  Array.from({ length: count }, () => tool(tokens, extra));

function toDecimalFraction(value) {
  const [mantissa, exponentText] = String(value).toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addFractions(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

/**
 * Independent half-up tenths calculation using exact BigInt arithmetic.
 * Does not delegate to the scoring module.
 */
function independentTenthsForInput(input, capacityOverride) {
  const totalContext =
    capacityOverride === undefined
      ? input.totalContext
      : input.freeContext === undefined
        ? capacityOverride
        : undefined;
  const freeContext =
    capacityOverride === undefined
      ? input.freeContext
      : input.freeContext === undefined
        ? undefined
        : capacityOverride;

  const multiplier = toDecimalFraction(input.multiplier ?? 5);
  let itemCount = BigInt(input.residentCount ?? 0);
  let tokensUsed = toDecimalFraction(input.residentTokens ?? 0);
  let residentTokens = tokensUsed;

  for (const item of input.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      itemCount += 1n;
      tokensUsed = addFractions(tokensUsed, toDecimalFraction(item.tokens));
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      residentTokens = addFractions(
        residentTokens,
        toDecimalFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  let effectiveCapacity = null;
  if (freeContext !== undefined) {
    effectiveCapacity = addFractions(
      toDecimalFraction(freeContext),
      residentTokens,
    );
  } else if (totalContext !== undefined) {
    effectiveCapacity = toDecimalFraction(totalContext);
  }

  if (effectiveCapacity === null || effectiveCapacity.num === 0n) {
    return { display: "unknown", tenths: null, level: null };
  }

  const scale = multiplier.den * tokensUsed.den * effectiveCapacity.num;
  const rawNum =
    itemCount * scale +
    100n * multiplier.num * tokensUsed.num * effectiveCapacity.den;
  const rawDen = 2n * scale;
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const whole = tenths / 10n;
  const fractional = tenths % 10n;
  const display = fractional === 0n ? `${whole}` : `${whole}.${fractional}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return { display, tenths, level };
}

function inputAtCapacity(input, capacity) {
  return {
    ...input,
    totalContext: input.freeContext === undefined ? capacity : undefined,
    freeContext: input.freeContext === undefined ? undefined : capacity,
  };
}

function prefixInputs(initial, groups) {
  const result = [{ step: 0, input: initial }];
  let items = [...initial.items];
  for (let index = 0; index < groups.length; index += 1) {
    const added = groups[index].map((item) => ({ ...item, resident: false }));
    items = [...items, ...added];
    result.push({ step: index + 1, input: { ...initial, items } });
  }
  return result;
}

function assertBandEdges(input, band, documentedCapacity) {
  const expected = independentTenthsForInput(input, documentedCapacity);
  assert.equal(band.display, expected.display);

  if (band.status === "bounded") {
    assert.ok(Number.isSafeInteger(band.lowerCapacity));
    assert.ok(Number.isSafeInteger(band.upperCapacity));
    assert.ok(band.lowerCapacity >= 1);
    assert.ok(band.lowerCapacity <= band.upperCapacity);

    if (documentedCapacity !== undefined) {
      assert.ok(band.lowerCapacity <= documentedCapacity);
      assert.ok(documentedCapacity <= band.upperCapacity);
    }

    // Inside edges match independently and in the scorer.
    for (const edge of [band.lowerCapacity, band.upperCapacity]) {
      assert.equal(
        independentTenthsForInput(input, edge).display,
        band.display,
        `expected capacity ${edge} to match ${band.display}`,
      );
      assert.equal(
        calculateLoadScore(inputAtCapacity(input, edge)).display,
        band.display,
      );
    }

    // Positive outside neighbor below lowerCapacity.
    if (band.lowerCapacity > 1) {
      const below = band.lowerCapacity - 1;
      assert.notEqual(
        independentTenthsForInput(input, below).display,
        band.display,
        `expected below-edge capacity ${below} to differ from ${band.display}`,
      );
      assert.notEqual(
        calculateLoadScore(inputAtCapacity(input, below)).display,
        band.display,
      );
    }

    // Positive outside neighbor above upperCapacity.
    const above = band.upperCapacity + 1;
    assert.notEqual(
      independentTenthsForInput(input, above).display,
      band.display,
      `expected above-edge capacity ${above} to differ from ${band.display}`,
    );
    assert.notEqual(
      calculateLoadScore(inputAtCapacity(input, above)).display,
      band.display,
    );
  } else if (band.status === "unbounded") {
    assert.ok(Number.isSafeInteger(band.lowerCapacity));
    assert.ok(band.lowerCapacity >= 1);
    assert.equal(band.upperCapacity, null);

    if (documentedCapacity !== undefined) {
      assert.ok(band.lowerCapacity <= documentedCapacity);
    }

    assert.equal(
      independentTenthsForInput(input, band.lowerCapacity).display,
      band.display,
    );
    assert.equal(
      calculateLoadScore(inputAtCapacity(input, band.lowerCapacity)).display,
      band.display,
    );

    if (band.lowerCapacity > 1) {
      const below = band.lowerCapacity - 1;
      assert.notEqual(
        independentTenthsForInput(input, below).display,
        band.display,
      );
      assert.notEqual(
        calculateLoadScore(inputAtCapacity(input, below)).display,
        band.display,
      );
    }

    for (const far of [band.lowerCapacity + 1, band.lowerCapacity * 10 + 7]) {
      assert.equal(independentTenthsForInput(input, far).display, band.display);
    }
  }
}

function exhaustiveBandForSmallCapacities(input, maxScan = 5000) {
  const target = independentTenthsForInput(input).display;
  if (target === "unknown") {
    return {
      status:
        input.totalContext === undefined && input.freeContext === undefined
          ? "unknown-capacity"
          : "no-whole-capacity",
      display: "unknown",
      lowerCapacity: null,
      upperCapacity: null,
    };
  }

  let lower = null;
  let upper = null;
  for (let capacity = 1; capacity <= maxScan; capacity += 1) {
    const candidate = independentTenthsForInput(input, capacity).display;
    if (candidate === target) {
      if (lower === null) lower = capacity;
      upper = capacity;
    } else if (lower !== null) {
      return {
        status: "bounded",
        display: target,
        lowerCapacity: lower,
        upperCapacity: upper,
      };
    }
  }

  if (lower !== null) {
    return {
      status: "unbounded",
      display: target,
      lowerCapacity: lower,
      upperCapacity: null,
    };
  }
  return {
    status: "no-whole-capacity",
    display: target,
    lowerCapacity: null,
    upperCapacity: null,
  };
}

test("all five decision examples keep exact capacity bands at every prefix", () => {
  const examples = [
    { totalContext: 1_000_000, tokens: 900, expectedFinal: "14.5" },
    { totalContext: 200_000, tokens: 300, expectedFinal: "17.5" },
    { totalContext: 200_000, tokens: 900, expectedFinal: "32.5" },
    { freeContext: 32_000, tokens: 300, expectedFinal: "56.9" },
    { freeContext: 60_000, tokens: 900, expectedFinal: "85" },
  ];

  for (const example of examples) {
    const initial = {
      items: [],
      totalContext: example.totalContext,
      freeContext: example.freeContext,
    };
    const groups = [tools(7, example.tokens), tools(13, example.tokens)];
    const sequence = calculateLoadScoreSequence({ initial, groups });
    const prefixes = prefixInputs(initial, groups);
    const documented = example.totalContext ?? example.freeContext;

    for (const { step, input } of prefixes) {
      const score =
        step === 0 ? sequence.initial : sequence.steps[step - 1].score;
      const band = calculateScoreDisplayCapacityBand(input);
      assert.equal(band.display, score.display);
      assertBandEdges(input, band, documented);
    }

    assert.equal(sequence.steps.at(-1).score.display, example.expectedFinal);
  }
});

test("varying batch boundaries and inserting empty groups preserves prefix bands", () => {
  const partitions = [
    [20],
    [7, 13],
    [0, 5, 0, 5, 0, 10, 0],
    Array.from({ length: 20 }, () => 1),
  ];

  const examples = [
    { totalContext: 200_000, tokens: 900, expectedFinal: "32.5" },
    { freeContext: 32_000, tokens: 300, expectedFinal: "56.9" },
    { freeContext: 60_000, tokens: 900, expectedFinal: "85" },
  ];

  for (const example of examples) {
    const initial = {
      items: [],
      totalContext: example.totalContext,
      freeContext: example.freeContext,
    };
    const documented = example.totalContext ?? example.freeContext;
    let referenceFinalBand = null;

    for (const counts of partitions) {
      const groups = counts.map((count) => tools(count, example.tokens));
      const sequence = calculateLoadScoreSequence({ initial, groups });
      const prefixes = prefixInputs(initial, groups);
      let previousBand = null;

      for (const { step, input } of prefixes) {
        const score =
          step === 0 ? sequence.initial : sequence.steps[step - 1].score;
        const band = calculateScoreDisplayCapacityBand(input);
        assert.equal(band.display, score.display);
        assertBandEdges(input, band, documented);

        if (step > 0 && groups[step - 1].length === 0) {
          assert.deepEqual(band, previousBand);
        }
        previousBand = band;
      }

      assert.equal(previousBand.display, example.expectedFinal);
      if (referenceFinalBand === null) {
        referenceFinalBand = previousBand;
      } else {
        assert.deepEqual(previousBand, referenceFinalBand);
      }
    }
  }
});

test("independent small-capacity scan matches bands at every prefix including residents", () => {
  const initial = {
    items: [tool(12, { resident: true, loaded: false, inContext: true })],
    freeContext: 100,
  };
  const groups = [[], [tool(15)], [tool(20), tool(8)], []];
  const sequence = calculateLoadScoreSequence({ initial, groups });
  const prefixes = prefixInputs(initial, groups);

  for (const { step, input } of prefixes) {
    const score =
      step === 0 ? sequence.initial : sequence.steps[step - 1].score;
    const band = calculateScoreDisplayCapacityBand(input);
    const expectedBand = exhaustiveBandForSmallCapacities(input, 5000);

    assert.equal(band.display, score.display);
    assert.deepEqual(band, expectedBand);
    assertBandEdges(input, band, 100);
  }
});

test("custom multipliers including zero match independent integer tenths across prefixes", () => {
  const multipliers = [0, 1, 2, 2.5, 10];
  for (const multiplier of multipliers) {
    const initial = { items: [], totalContext: 400, multiplier };
    const groups = [tools(2, 10), [], tools(3, 15)];
    const sequence = calculateLoadScoreSequence({ initial, groups });
    const prefixes = prefixInputs(initial, groups);

    for (const { step, input } of prefixes) {
      const score =
        step === 0 ? sequence.initial : sequence.steps[step - 1].score;
      const band = calculateScoreDisplayCapacityBand(input);
      assert.equal(band.display, score.display);

      if (multiplier === 0) {
        assert.equal(band.status, "unbounded");
        assert.equal(band.lowerCapacity, 1);
        assert.equal(band.upperCapacity, null);
      } else if (step > 0) {
        assert.equal(band.status, "bounded");
      }

      assertBandEdges(input, band, 400);
      if (step > 0 || multiplier === 0) {
        assert.deepEqual(band, exhaustiveBandForSmallCapacities(input, 60_000));
      }
    }
  }
});

test("skipped tenths produce single-point jumps and no-whole-capacity when unreachable", () => {
  // For 1 tool of 1 token at multiplier 5, adjacent whole capacities jump across many tenths.
  const input = { items: [tool(1)], totalContext: 2 };
  const band = calculateScoreDisplayCapacityBand(input);
  assert.deepEqual(band, {
    status: "bounded",
    display: "125.5",
    lowerCapacity: 2,
    upperCapacity: 2,
  });
  assertBandEdges(input, band, 2);

  // Confirm tenths between neighbors are skipped.
  const belowTenths = independentTenthsForInput(input, 1).tenths;
  const atTenths = independentTenthsForInput(input, 2).tenths;
  const aboveTenths = independentTenthsForInput(input, 3).tenths;
  assert.ok(belowTenths - atTenths > 1n);
  assert.ok(atTenths - aboveTenths > 1n);

  // A fractional capacity lands strictly inside that skipped gap: no whole capacity matches.
  const unreachable = { items: [tool(1)], totalContext: 1.5 };
  const unreachableScore = calculateLoadScore(unreachable);
  assert.equal(unreachableScore.display, "167.2");
  assert.deepEqual(calculateScoreDisplayCapacityBand(unreachable), {
    status: "no-whole-capacity",
    display: "167.2",
    lowerCapacity: null,
    upperCapacity: null,
  });
});

test("unbounded ranges cover empty load, zero tokens, zero multiplier, and floor rounding", () => {
  const cases = [
    {
      label: "empty items",
      input: { items: [], totalContext: 50 },
      expected: {
        status: "unbounded",
        display: "0",
        lowerCapacity: 1,
        upperCapacity: null,
      },
    },
    {
      label: "zero tokens",
      input: { items: tools(3, 0), totalContext: 50 },
      expected: {
        status: "unbounded",
        display: "1.5",
        lowerCapacity: 1,
        upperCapacity: null,
      },
    },
    {
      label: "zero multiplier",
      input: { items: tools(2, 25), totalContext: 50, multiplier: 0 },
      expected: {
        status: "unbounded",
        display: "1",
        lowerCapacity: 1,
        upperCapacity: null,
      },
    },
    {
      label: "floor rounding with finite lower edge above 1",
      // 1 tool, 1 token, multiplier 5: score = 0.5 + 250 / c.
      // Rounds to "0.5" iff 250 / c < 0.05 iff c > 5000, so lowerCapacity = 5001.
      input: { items: [tool(1)], totalContext: 6000 },
      expected: {
        status: "unbounded",
        display: "0.5",
        lowerCapacity: 5001,
        upperCapacity: null,
      },
    },
  ];

  for (const { label, input, expected } of cases) {
    const band = calculateScoreDisplayCapacityBand(input);
    assert.deepEqual(band, expected, label);
    assertBandEdges(input, band, input.totalContext);
  }
});

test("unknown capacity and zero capacity report cleanly across sequence prefixes", () => {
  const unknownInitial = { items: [] };
  const unknownGroups = [[tool(50)], [], [tool(100)]];
  const unknownSeq = calculateLoadScoreSequence({
    initial: unknownInitial,
    groups: unknownGroups,
  });

  assert.equal(unknownSeq.initial.display, "unknown");
  assert.deepEqual(unknownSeq.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });
  for (const { step, input } of prefixInputs(unknownInitial, unknownGroups)) {
    const score =
      step === 0 ? unknownSeq.initial : unknownSeq.steps[step - 1].score;
    assert.equal(score.display, "unknown");
    assert.equal(score.level, null);
    assert.deepEqual(calculateScoreDisplayCapacityBand(input), {
      status: "unknown-capacity",
      display: "unknown",
      lowerCapacity: null,
      upperCapacity: null,
    });
  }

  const zeroInitial = { items: [tool(10)], totalContext: 0 };
  const zeroGroups = [[tool(10)]];
  const zeroSeq = calculateLoadScoreSequence({
    initial: zeroInitial,
    groups: zeroGroups,
  });
  assert.deepEqual(zeroSeq.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });
  for (const { input } of prefixInputs(zeroInitial, zeroGroups)) {
    assert.deepEqual(calculateScoreDisplayCapacityBand(input), {
      status: "no-whole-capacity",
      display: "unknown",
      lowerCapacity: null,
      upperCapacity: null,
    });
  }
});

test("first warning steps follow half-up display values even when a batch jumps two levels", () => {
  // capacity = 1000, multiplier = 5 => score = (count + tokens / 2) / 2 = count/2 + tokens/4.
  // Jump from good ("24.9") directly to strong-warning ("75") at the exact half-up edge.
  // With 1 item: raw 24.9 => 0.5 + t/4 = 24.9 => t = 97.6. Using capacity = 10_000 keeps tokens integer.
  // At capacity = 10_000, multiplier = 5 => score = count/2 + tokens/40.
  const initial = { items: [tool(976)], totalContext: 10_000 };
  // initial: 0.5 + 976/40 = 24.9 (good)
  const groups = [
    // Jump good -> strong-warning directly at exact half-up 74.95 -> "75":
    // count=2: 1 + tokens/40 = 74.95 => tokens = 2958 => add 1982.
    [tool(1982)],
  ];
  const jumpTwo = calculateLoadScoreSequence({ initial, groups });
  assert.equal(jumpTwo.initial.display, "24.9");
  assert.equal(jumpTwo.initial.level, "good");
  assert.equal(jumpTwo.steps[0].score.display, "75");
  assert.equal(jumpTwo.steps[0].score.level, "strong-warning");
  assert.deepEqual(jumpTwo.firstReached, {
    warning: 1,
    slowDown: 1,
    strongWarning: 1,
  });

  // Verify the capacity band at the half-up "75" step and its exact neighbor.
  const jumpPrefixes = prefixInputs(initial, groups);
  const jumpBand = calculateScoreDisplayCapacityBand(jumpPrefixes[1].input);
  assert.equal(jumpBand.display, "75");
  assertBandEdges(jumpPrefixes[1].input, jumpBand, 10_000);

  // Start at exact half-up warning boundary 24.95 -> "25" (step 0),
  // then jump two levels to slow-down? (warning -> strong-warning is +2 levels).
  const halfUpInitial = { items: [tool(978)], totalContext: 10_000 };
  const halfUpGroups = [[tool(1980)]]; // count=2, tokens=2958 => raw 74.95 -> "75"
  const halfUpSeq = calculateLoadScoreSequence({
    initial: halfUpInitial,
    groups: halfUpGroups,
  });
  assert.equal(halfUpSeq.initial.display, "25");
  assert.equal(halfUpSeq.initial.level, "warning");
  assert.equal(halfUpSeq.steps[0].score.display, "75");
  assert.equal(halfUpSeq.steps[0].score.level, "strong-warning");
  assert.deepEqual(halfUpSeq.firstReached, {
    warning: 0,
    slowDown: 1,
    strongWarning: 1,
  });

  // Verify half-up slow-down boundary 49.95 -> "50" jumped straight from good ("24.9").
  const slowDownInitial = { items: [tool(976)], totalContext: 10_000 };
  const slowDownGroups = [[tool(982)]]; // count=2, tokens=1958 => raw 49.95 -> "50"
  const slowDownSeq = calculateLoadScoreSequence({
    initial: slowDownInitial,
    groups: slowDownGroups,
  });
  assert.equal(slowDownSeq.initial.display, "24.9");
  assert.equal(slowDownSeq.steps[0].score.display, "50");
  assert.equal(slowDownSeq.steps[0].score.level, "slow-down");
  assert.deepEqual(slowDownSeq.firstReached, {
    warning: 1,
    slowDown: 1,
    strongWarning: null,
  });
});
