import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";

const loadedTools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

function pinMeasuredResidents(input) {
  if (input.freeContext === undefined) return input;
  return {
    ...input,
    items: input.items.map((item) =>
      item.resident &&
      (item.residentTokens !== undefined ||
        (item.inContext !== false &&
          !(item.kind === "tool" && item.definitionInContext === false)))
        ? { ...item, residentTokens: item.residentTokens ?? item.tokens }
        : item,
    ),
  };
}

function withItemTokens(input, index, tokens) {
  const pinned = pinMeasuredResidents(input);
  return {
    ...pinned,
    items: pinned.items.map((item, i) =>
      i === index ? { ...item, tokens } : item,
    ),
  };
}

function capacityArg(input) {
  return input.freeContext === undefined
    ? input.totalContext
    : input.freeContext;
}

function withCapacityArg(input, capacity) {
  return {
    ...input,
    totalContext: input.freeContext === undefined ? capacity : undefined,
    freeContext: input.freeContext === undefined ? undefined : capacity,
  };
}

function assertHeadroomMatchesDirect(input, index, expectedDisplay) {
  const currentTokens = input.items[index].tokens;
  const baseCapacity = calculateLoadScore(input).contextCapacity;
  const headroom = calculateScoreRoundingHeadroom(input, index);

  if (headroom.status === "unknown") {
    assert.equal(expectedDisplay, "unknown");
    return headroom;
  }

  assert.equal(headroom.display, expectedDisplay);
  if (headroom.status === "constant") {
    assert.equal(
      calculateLoadScore(withItemTokens(input, index, 0)).display,
      expectedDisplay,
    );
    assert.equal(
      calculateLoadScore(withItemTokens(input, index, currentTokens + 1))
        .display,
      expectedDisplay,
    );
    return headroom;
  }

  assert.equal(headroom.status, "finite");
  assert.ok(headroom.minimumTokens <= currentTokens);
  assert.ok(headroom.maximumTokens >= currentTokens);

  for (const tokens of [headroom.minimumTokens, headroom.maximumTokens]) {
    const score = calculateLoadScore(withItemTokens(input, index, tokens));
    assert.equal(score.display, expectedDisplay);
    assert.equal(score.contextCapacity, baseCapacity);
  }
  if (headroom.minimumTokens > 0) {
    const below = calculateLoadScore(
      withItemTokens(input, index, headroom.minimumTokens - 1),
    );
    assert.notEqual(below.display, expectedDisplay);
    assert.equal(below.contextCapacity, baseCapacity);
  }
  const above = calculateLoadScore(
    withItemTokens(input, index, headroom.maximumTokens + 1),
  );
  assert.notEqual(above.display, expectedDisplay);
  assert.equal(above.contextCapacity, baseCapacity);

  return headroom;
}

function assertBandMatchesDirect(input, expectedDisplay) {
  const currentCap = capacityArg(input);
  const band = calculateScoreDisplayCapacityBand(input);

  if (
    band.status === "unknown-capacity" ||
    band.status === "no-whole-capacity"
  ) {
    assert.equal(band.display, "unknown");
    assert.equal(band.lowerCapacity, null);
    assert.equal(band.upperCapacity, null);
    return band;
  }

  assert.equal(band.display, expectedDisplay);
  assert.ok(band.lowerCapacity <= currentCap);
  assert.equal(
    calculateLoadScore(withCapacityArg(input, band.lowerCapacity)).display,
    expectedDisplay,
  );
  if (band.lowerCapacity > 1) {
    assert.notEqual(
      calculateLoadScore(withCapacityArg(input, band.lowerCapacity - 1))
        .display,
      expectedDisplay,
    );
  }

  if (band.status === "unbounded") {
    assert.equal(band.upperCapacity, null);
    assert.equal(
      calculateLoadScore(withCapacityArg(input, currentCap + 1000)).display,
      expectedDisplay,
    );
    return band;
  }

  assert.equal(band.status, "bounded");
  assert.ok(band.upperCapacity >= currentCap);
  assert.equal(
    calculateLoadScore(withCapacityArg(input, band.upperCapacity)).display,
    expectedDisplay,
  );
  assert.notEqual(
    calculateLoadScore(withCapacityArg(input, band.upperCapacity + 1)).display,
    expectedDisplay,
  );

  return band;
}

function assertTwoAxisAgreement(input, itemIndex) {
  const base = calculateLoadScore(input);
  const headroom = assertHeadroomMatchesDirect(input, itemIndex, base.display);
  const band = assertBandMatchesDirect(input, base.display);

  if (headroom.status === "finite") {
    for (const tokenEndpoint of [
      headroom.minimumTokens,
      headroom.maximumTokens,
    ]) {
      const moved = withItemTokens(input, itemIndex, tokenEndpoint);
      const movedScore = calculateLoadScore(moved);
      assert.equal(movedScore.display, base.display);
      assert.equal(movedScore.contextCapacity, base.contextCapacity);
      assertHeadroomMatchesDirect(moved, itemIndex, base.display);
      assertBandMatchesDirect(moved, base.display);
    }
  }

  if (band.status === "bounded") {
    for (const capEndpoint of [band.lowerCapacity, band.upperCapacity]) {
      const moved = withCapacityArg(input, capEndpoint);
      const movedScore = calculateLoadScore(moved);
      assert.equal(movedScore.display, base.display);
      assertBandMatchesDirect(moved, base.display);
      assertHeadroomMatchesDirect(moved, itemIndex, base.display);
    }
  }

  return { base, headroom, band };
}

// Independent BigInt half-up tenths calculation for integer inputs:
// score = (itemCount + 100 * (multNum / multDen) * totalTokens / capacity) / 2
function independentHalfUpDisplay(
  itemCount,
  totalTokens,
  capacity,
  multNum,
  multDen,
) {
  const c = BigInt(itemCount);
  const t = BigInt(totalTokens);
  const cap = BigInt(capacity);
  const mn = BigInt(multNum);
  const md = BigInt(multDen);
  const num = c * md * cap + 100n * mn * t;
  const den = 2n * md * cap;
  const tenths = (20n * num + den) / (2n * den);
  const fractional = tenths % 10n;
  return `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
}

test("token and capacity limits agree across all five documented examples", () => {
  const examples = [
    {
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
    },
    {
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
    },
    {
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
    },
    {
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
    },
    {
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      rawScore: 85,
      display: "85",
    },
  ];

  for (const example of examples) {
    const { base, headroom, band } = assertTwoAxisAgreement(example.input, 0);
    assert.equal(base.rawScore, example.rawScore);
    assert.equal(base.display, example.display);
    assert.equal(headroom.status, "finite");
    assert.equal(band.status, "bounded");
  }
});

test("matches independent half-up tenths grids near 25, 50 and 75", () => {
  // itemCount = 1, multiplier = 1/10 (0.1), capacity = 10 gives exact
  // integer half-up points: tokens = 20 * target - 11 -> 25, 50, 75.
  const grids = [
    { target: 25, centerTokens: 489, centerCapacity: 10 },
    { target: 50, centerTokens: 989, centerCapacity: 10 },
    { target: 75, centerTokens: 1489, centerCapacity: 10 },
  ];

  for (const grid of grids) {
    for (
      let tokens = grid.centerTokens - 2;
      tokens <= grid.centerTokens + 2;
      tokens += 1
    ) {
      for (
        let capacity = grid.centerCapacity - 1;
        capacity <= grid.centerCapacity + 1;
        capacity += 1
      ) {
        const expected = independentHalfUpDisplay(1, tokens, capacity, 1, 10);
        const input = {
          items: [{ kind: "tool", tokens, loaded: true }],
          totalContext: capacity,
          multiplier: 0.1,
        };
        assert.equal(calculateLoadScore(input).display, expected);

        const { headroom, band } = assertTwoAxisAgreement(input, 0);
        assert.equal(headroom.status, "finite");
        assert.equal(band.status, "bounded");

        // Verify token interval endpoints against independent oracle.
        assert.equal(
          independentHalfUpDisplay(1, headroom.minimumTokens, capacity, 1, 10),
          expected,
        );
        assert.notEqual(
          independentHalfUpDisplay(
            1,
            headroom.minimumTokens - 1,
            capacity,
            1,
            10,
          ),
          expected,
        );
        assert.equal(
          independentHalfUpDisplay(1, headroom.maximumTokens, capacity, 1, 10),
          expected,
        );
        assert.notEqual(
          independentHalfUpDisplay(
            1,
            headroom.maximumTokens + 1,
            capacity,
            1,
            10,
          ),
          expected,
        );

        // Verify capacity band endpoints against independent oracle.
        assert.equal(
          independentHalfUpDisplay(1, tokens, band.lowerCapacity, 1, 10),
          expected,
        );
        assert.notEqual(
          independentHalfUpDisplay(1, tokens, band.lowerCapacity - 1, 1, 10),
          expected,
        );
        assert.equal(
          independentHalfUpDisplay(1, tokens, band.upperCapacity, 1, 10),
          expected,
        );
        assert.notEqual(
          independentHalfUpDisplay(1, tokens, band.upperCapacity + 1, 1, 10),
          expected,
        );
      }
    }
  }
});

test("agrees with retained skill smaller than current size and unseen tool definition", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 500,
        loaded: false,
        resident: true,
        residentTokens: 200,
      },
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 1_800,
    multiplier: 5,
  };

  const { base, headroom, band } = assertTwoAxisAgreement(input, 0);
  assert.equal(base.itemCount, 1);
  assert.equal(base.tokensUsed, 500);
  assert.equal(base.contextCapacity, 2_000);
  assert.equal(headroom.status, "finite");
  assert.equal(band.status, "bounded");

  // Varying current tokens on the retained skill must keep measured capacity fixed.
  for (const tokens of [
    headroom.minimumTokens - 1,
    headroom.minimumTokens,
    headroom.maximumTokens,
    headroom.maximumTokens + 1,
  ]) {
    assert.equal(
      calculateLoadScore(withItemTokens(input, 0, tokens)).contextCapacity,
      2_000,
    );
  }

  // Varying freeContext changes capacity by the same delta while keeping residentTokens at 200.
  for (const free of [band.lowerCapacity, band.upperCapacity]) {
    assert.equal(
      calculateLoadScore(withCapacityArg(input, free)).contextCapacity,
      free + 200,
    );
  }

  // Unseen tool definition has no effect on score or either axis.
  const unseenHeadroom = calculateScoreRoundingHeadroom(input, 1);
  assert.deepEqual(unseenHeadroom, {
    status: "constant",
    display: base.display,
  });
  const withChangedUnseen = withItemTokens(input, 1, 50_000);
  assert.deepEqual(calculateScoreDisplayCapacityBand(withChangedUnseen), band);
  assert.deepEqual(
    calculateScoreRoundingHeadroom(withChangedUnseen, 0),
    headroom,
  );
});

test("agrees on unknown capacity and zero multiplier", () => {
  const unknown = {
    items: [{ kind: "skill", tokens: 100, loaded: true }],
  };
  assert.equal(calculateLoadScore(unknown).display, "unknown");
  assert.deepEqual(calculateScoreRoundingHeadroom(unknown, 0), {
    status: "unknown",
  });
  assert.deepEqual(calculateScoreDisplayCapacityBand(unknown), {
    status: "unknown-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });

  const zeroTotal = {
    items: [{ kind: "skill", tokens: 100, loaded: true }],
    totalContext: 0,
  };
  assert.equal(calculateLoadScore(zeroTotal).display, "unknown");
  assert.deepEqual(calculateScoreRoundingHeadroom(zeroTotal, 0), {
    status: "unknown",
  });
  assert.deepEqual(calculateScoreDisplayCapacityBand(zeroTotal), {
    status: "no-whole-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });

  const zeroMultiplier = {
    items: [{ kind: "skill", tokens: 100, loaded: true }],
    totalContext: 500,
    multiplier: 0,
  };
  const { base, headroom, band } = assertTwoAxisAgreement(zeroMultiplier, 0);
  assert.equal(base.display, "0.5");
  assert.deepEqual(headroom, { status: "constant", display: "0.5" });
  assert.deepEqual(band, {
    status: "unbounded",
    display: "0.5",
    lowerCapacity: 1,
    upperCapacity: null,
  });
});
