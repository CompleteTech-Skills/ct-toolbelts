import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

function exactExpectedLedger({
  itemCount,
  tokensUsed,
  contextCapacity,
  multiplier = 5,
}) {
  const count = BigInt(itemCount);
  const tokens = BigInt(tokensUsed);
  const capacity = BigInt(contextCapacity);
  const factor = BigInt(multiplier);

  // rawScore = (count + multiplier * (tokens / capacity) * 100) / 2
  const rawNum = count * capacity + 100n * factor * tokens;
  const rawDen = 2n * capacity;

  // Half-up rounding to tenths: floor(rawScore * 10 + 1/2)
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const whole = tenths / 10n;
  const fraction = tenths % 10n;
  const display = fraction === 0n ? String(whole) : `${whole}.${fraction}`;

  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return {
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed: (tokensUsed / contextCapacity) * 100,
    rawScoreNum: rawNum,
    rawScoreDen: rawDen,
    display,
    level,
  };
}

function assertLedgerMatches(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(
    actual.percentUsed,
    expected.percentUsed,
    `${label}: percentUsed`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function sumTokens(items) {
  return items.reduce((sum, item) => sum + item.tokens, 0);
}

function measuredResident(kind, tokens) {
  return {
    kind,
    tokens,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: tokens,
  };
}

function newArrival(kind, tokens) {
  return {
    kind,
    tokens,
    loaded: true,
  };
}

test("twenty 300-token residents agree across every listed-vs-omitted cut", () => {
  const residentItems = Array.from({ length: 20 }, () =>
    measuredResident("tool", 300),
  );
  const measuredTotal = sumTokens(residentItems);
  const freeContext = 26_000;
  const reconstructedCapacity = freeContext + measuredTotal;

  assert.equal(measuredTotal, 6_000);
  assert.equal(reconstructedCapacity, 32_000);

  const expected = exactExpectedLedger({
    itemCount: 20,
    tokensUsed: 6_000,
    contextCapacity: 32_000,
  });
  assert.equal(expected.display, "56.9");
  assert.equal(expected.level, "slow-down");

  // Baseline before loading: 32,000 free, zero resident items.
  const preLoad = calculateLoadScore({
    items: Array.from({ length: 20 }, () => newArrival("tool", 300)),
    freeContext: reconstructedCapacity,
  });
  assertLedgerMatches(preLoad, expected, "pre-load baseline");

  for (let listedCount = 0; listedCount <= 20; listedCount += 1) {
    const listed = residentItems.slice(0, listedCount);
    const omitted = residentItems.slice(listedCount);
    const input = {
      items: listed,
      freeContext,
      residentCount: omitted.length,
      residentTokens: sumTokens(omitted),
    };

    assert.equal(
      calculateResidentTokenTotal(input),
      measuredTotal,
      `listed=${listedCount}: resident token total`,
    );
    assertLedgerMatches(
      calculateLoadScore(input),
      expected,
      `listed=${listedCount}`,
    );
  }

  // Also verify omitting the aggregate pair altogether when all 20 are listed.
  const allListedWithoutAggregate = {
    items: residentItems,
    freeContext,
  };
  assert.equal(
    calculateResidentTokenTotal(allListedWithoutAggregate),
    measuredTotal,
  );
  assertLedgerMatches(
    calculateLoadScore(allListedWithoutAggregate),
    expected,
    "all 20 listed without aggregate pair",
  );
});

test("twenty 300-token residents with new arrivals preserve capacity and totals across every cut", () => {
  const residentItems = Array.from({ length: 20 }, () =>
    measuredResident("tool", 300),
  );
  const arrivals = [
    newArrival("skill", 0),
    newArrival("tool", 450),
    newArrival("skill", 1_050),
  ];
  const measuredTotal = sumTokens(residentItems);
  const arrivalTotal = sumTokens(arrivals);
  const freeContext = 26_000;
  const reconstructedCapacity = freeContext + measuredTotal;

  const expected = exactExpectedLedger({
    itemCount: residentItems.length + arrivals.length,
    tokensUsed: measuredTotal + arrivalTotal,
    contextCapacity: reconstructedCapacity,
  });

  for (let listedCount = 0; listedCount <= 20; listedCount += 1) {
    const listed = residentItems.slice(0, listedCount);
    const omitted = residentItems.slice(listedCount);
    const input = {
      items: [...listed, ...arrivals],
      freeContext,
      residentCount: omitted.length,
      residentTokens: sumTokens(omitted),
    };

    assert.equal(
      calculateResidentTokenTotal(input),
      measuredTotal,
      `with arrivals, listed=${listedCount}: resident token total`,
    );
    assertLedgerMatches(
      calculateLoadScore(input),
      expected,
      `with arrivals, listed=${listedCount}`,
    );
  }
});

test("uneven sizes including zero agree on every half-up level boundary and adjacent integer capacities", () => {
  // Eight uneven measured residents (including zero-token items at both ends
  // of the partition order) plus two new arrivals outside the measured subset.
  // Total itemCount = 10, exact boundary capacity = 10,000 (multiplier = 5):
  //   warning boundary (24.95):        500 * tokens / 10,000 = 39.9  => tokens = 798
  //   slow-down boundary (49.95):      500 * tokens / 10,000 = 89.9  => tokens = 1,798
  //   strong-warning boundary (74.95): 500 * tokens / 10,000 = 139.9 => tokens = 2,798
  const cases = [
    {
      name: "warning boundary (24.95)",
      residents: [
        measuredResident("skill", 0),
        measuredResident("tool", 17),
        measuredResident("tool", 41),
        measuredResident("skill", 60),
        measuredResident("tool", 95),
        measuredResident("tool", 120),
        measuredResident("skill", 180),
        measuredResident("tool", 0),
      ],
      arrivals: [newArrival("tool", 185), newArrival("skill", 100)],
      expectedTokens: 798,
      below: { display: "24.9", level: "good" },
      exact: { display: "25", level: "warning" },
      above: { display: "25", level: "warning" },
    },
    {
      name: "slow-down boundary (49.95)",
      residents: [
        measuredResident("skill", 0),
        measuredResident("tool", 45),
        measuredResident("tool", 98),
        measuredResident("skill", 155),
        measuredResident("tool", 210),
        measuredResident("tool", 300),
        measuredResident("skill", 440),
        measuredResident("tool", 0),
      ],
      arrivals: [newArrival("tool", 350), newArrival("skill", 200)],
      expectedTokens: 1_798,
      below: { display: "49.9", level: "warning" },
      exact: { display: "50", level: "slow-down" },
      above: { display: "50", level: "slow-down" },
    },
    {
      name: "strong-warning boundary (74.95)",
      residents: [
        measuredResident("skill", 0),
        measuredResident("tool", 85),
        measuredResident("tool", 163),
        measuredResident("skill", 240),
        measuredResident("tool", 320),
        measuredResident("tool", 490),
        measuredResident("skill", 700),
        measuredResident("tool", 0),
      ],
      arrivals: [newArrival("tool", 500), newArrival("skill", 300)],
      expectedTokens: 2_798,
      below: { display: "74.9", level: "slow-down" },
      exact: { display: "75", level: "strong-warning" },
      above: { display: "75", level: "strong-warning" },
    },
  ];

  const boundaryCapacity = 10_000;
  const offsets = [
    { delta: 1, key: "below" },
    { delta: 0, key: "exact" },
    { delta: -1, key: "above" },
  ];

  for (const scenario of cases) {
    const measuredTotal = sumTokens(scenario.residents);
    const totalTokens = measuredTotal + sumTokens(scenario.arrivals);
    const totalCount = scenario.residents.length + scenario.arrivals.length;

    assert.equal(totalCount, 10, `${scenario.name}: totalCount`);
    assert.equal(
      totalTokens,
      scenario.expectedTokens,
      `${scenario.name}: totalTokens`,
    );

    for (const offset of offsets) {
      const targetCapacity = boundaryCapacity + offset.delta;
      const freeContext = targetCapacity - measuredTotal;
      const expected = exactExpectedLedger({
        itemCount: totalCount,
        tokensUsed: totalTokens,
        contextCapacity: targetCapacity,
      });

      assert.equal(
        expected.display,
        scenario[offset.key].display,
        `${scenario.name} (${offset.key}): expected display`,
      );
      assert.equal(
        expected.level,
        scenario[offset.key].level,
        `${scenario.name} (${offset.key}): expected level`,
      );

      for (
        let listedCount = 0;
        listedCount <= scenario.residents.length;
        listedCount += 1
      ) {
        const listed = scenario.residents.slice(0, listedCount);
        const omitted = scenario.residents.slice(listedCount);
        const omittedTokens = sumTokens(omitted);
        const input = {
          items: [...listed, ...scenario.arrivals],
          freeContext,
          residentCount: omitted.length,
          residentTokens: omittedTokens,
        };

        // When only the trailing zero-token resident is omitted, residentCount
        // is 1 and residentTokens is 0.
        if (listedCount === scenario.residents.length - 1) {
          assert.equal(omitted.length, 1);
          assert.equal(omittedTokens, 0);
        }

        const label = `${scenario.name} (${offset.key}), listed=${listedCount}`;
        assert.equal(
          calculateResidentTokenTotal(input),
          measuredTotal,
          `${label}: resident token total`,
        );
        assertLedgerMatches(calculateLoadScore(input), expected, label);
      }
    }
  }
});

test("uneven resident-only load with zero-size items matches across every cut on an exact tie", () => {
  // Pure resident load (no new arrivals): 10 uneven items summing to 1,798
  // tokens in 10,000 reconstructed capacity hits rawScore = 49.95 exactly.
  const residents = [
    measuredResident("skill", 0),
    measuredResident("tool", 13),
    measuredResident("tool", 85),
    measuredResident("skill", 120),
    measuredResident("tool", 0),
    measuredResident("tool", 180),
    measuredResident("skill", 250),
    measuredResident("tool", 320),
    measuredResident("tool", 830),
    measuredResident("skill", 0),
  ];
  const measuredTotal = sumTokens(residents);
  assert.equal(residents.length, 10);
  assert.equal(measuredTotal, 1_798);

  for (const [label, capacity, wantDisplay, wantLevel] of [
    ["just below", 10_001, "49.9", "warning"],
    ["exact tie", 10_000, "50", "slow-down"],
    ["just above", 9_999, "50", "slow-down"],
  ]) {
    const freeContext = capacity - measuredTotal;
    const expected = exactExpectedLedger({
      itemCount: 10,
      tokensUsed: measuredTotal,
      contextCapacity: capacity,
    });
    assert.equal(expected.display, wantDisplay, `${label}: expected display`);
    assert.equal(expected.level, wantLevel, `${label}: expected level`);

    for (
      let listedCount = 0;
      listedCount <= residents.length;
      listedCount += 1
    ) {
      const listed = residents.slice(0, listedCount);
      const omitted = residents.slice(listedCount);
      const input = {
        items: listed,
        freeContext,
        residentCount: omitted.length,
        residentTokens: sumTokens(omitted),
      };

      assert.equal(
        calculateResidentTokenTotal(input),
        measuredTotal,
        `${label}, listed=${listedCount}: resident token total`,
      );
      assertLedgerMatches(
        calculateLoadScore(input),
        expected,
        `${label}, listed=${listedCount}`,
      );
    }
  }
});
