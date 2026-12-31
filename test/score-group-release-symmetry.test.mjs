import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function replayGroups(initial, groups, retainedIds) {
  const retainedSet = new Set(retainedIds);
  const addedItems = groups
    .filter((group) => retainedSet.has(group.id))
    .flatMap((group) =>
      group.items.map((item) => ({ ...item, resident: false })),
    );
  return calculateLoadScore({
    ...initial,
    items: [...initial.items, ...addedItems],
  });
}

function subsetsBySize(values) {
  const buckets = Array.from({ length: values.length + 1 }, () => []);
  const total = 1 << values.length;
  for (let mask = 0; mask < total; mask += 1) {
    const subset = [];
    for (let index = 0; index < values.length; index += 1) {
      if (mask & (1 << index)) subset.push(values[index]);
    }
    buckets[subset.length].push(subset);
  }
  return buckets;
}

function verifyExhaustiveSymmetry(initial, groups) {
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  const buckets = subsetsBySize(groups.map((group) => group.id));
  const fullScore = replayGroups(
    initial,
    groups,
    groups.map((group) => group.id),
  );
  const initialScore = calculateLoadScore(initial);

  for (const bound of bounds) {
    if (fullScore.contextCapacity === null || fullScore.contextCapacity === 0) {
      assert.equal(bound.status, "unknown");
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      continue;
    }

    const perSize = buckets.map((subsets) =>
      subsets.map((ids) => ({
        ids,
        display: Number(replayGroups(initial, groups, ids).display),
      })),
    );

    let expectedEarliest = null;
    let expectedLatest = null;
    for (let size = 0; size <= groups.length; size += 1) {
      const displays = perSize[size].map((entry) => entry.display);
      if (
        expectedEarliest === null &&
        displays.some((value) => value >= bound.threshold)
      ) {
        expectedEarliest = size;
      }
      if (
        expectedLatest === null &&
        displays.every((value) => value >= bound.threshold)
      ) {
        expectedLatest = size;
      }
    }

    if (expectedEarliest === null) {
      assert.equal(bound.status, "impossible");
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      assert.equal(Number(fullScore.display) < bound.threshold, true);
      continue;
    }

    assert.equal(bound.status, "possible");
    assert.equal(bound.earliest.prefixLength, expectedEarliest);
    assert.equal(bound.latest.prefixLength, expectedLatest);

    if (expectedLatest === 0) {
      assert.equal(Number(initialScore.display) >= bound.threshold, true);
      assert.deepEqual(bound.earliest.order, []);
      assert.deepEqual(bound.latest.order, []);
      for (const size of perSize) {
        for (const entry of size) {
          assert.equal(entry.display >= bound.threshold, true);
        }
      }
      continue;
    }

    assert.deepEqual(bound.earliest.order, [...bound.latest.order].reverse());

    // Confirm both extreme crossing positions directly via calculateLoadScore.
    const earliestAt = replayGroups(
      initial,
      groups,
      bound.earliest.order.slice(0, expectedEarliest),
    );
    const earliestBefore = replayGroups(
      initial,
      groups,
      bound.earliest.order.slice(0, expectedEarliest - 1),
    );
    assert.equal(Number(earliestAt.display) >= bound.threshold, true);
    assert.equal(Number(earliestBefore.display) < bound.threshold, true);

    const latestAt = replayGroups(
      initial,
      groups,
      bound.latest.order.slice(0, expectedLatest),
    );
    const latestBefore = replayGroups(
      initial,
      groups,
      bound.latest.order.slice(0, expectedLatest - 1),
    );
    assert.equal(Number(latestAt.display) >= bound.threshold, true);
    assert.equal(Number(latestBefore.display) < bound.threshold, true);

    // Reversing latest.order omits the largest-contribution groups first.
    const reversed = [...bound.latest.order].reverse();
    const expectedMinOmit = groups.length - expectedLatest + 1;
    let firstBelow = null;
    for (let omit = 0; omit <= reversed.length; omit += 1) {
      const retained = reversed.slice(omit);
      const score = replayGroups(initial, groups, retained);
      if (Number(score.display) < bound.threshold) {
        firstBelow = { omit, display: score.display };
        break;
      }
    }
    assert.notEqual(firstBelow, null);
    assert.equal(firstBelow.omit, expectedMinOmit);
    assert.equal(firstBelow.display, latestBefore.display);

    // Compare against the exhaustive minimum omission count over all subsets.
    let bruteMinOmit = null;
    for (let size = groups.length; size >= 0; size -= 1) {
      if (perSize[size].some((entry) => entry.display < bound.threshold)) {
        bruteMinOmit = groups.length - size;
        break;
      }
    }
    assert.equal(firstBelow.omit, bruteMinOmit);
  }

  return bounds;
}

function verifySingletonReleaseAgreement(initial, groups) {
  const bounds = verifyExhaustiveSymmetry(initial, groups);
  const fullInput = {
    ...initial,
    items: [...initial.items, ...groups.flatMap((group) => group.items)],
  };
  const eligibleItemIndexes = groups.map(
    (_, index) => initial.items.length + index,
  );
  const initialScore = calculateLoadScore(initial);
  const fullScore = calculateLoadScore(fullInput);

  for (const bound of bounds) {
    const release = calculateMinimumReleaseCount(
      fullInput,
      bound.threshold,
      eligibleItemIndexes,
    );
    if (bound.status === "unknown") {
      assert.deepEqual(release, {
        status: "unknown",
        count: null,
        projectedScore: "unknown",
      });
    } else if (bound.status === "impossible") {
      assert.deepEqual(release, {
        status: "target-met",
        count: 0,
        projectedScore: fullScore.display,
      });
    } else if (bound.latest.prefixLength === 0) {
      assert.deepEqual(release, {
        status: "impossible",
        count: null,
        projectedScore: initialScore.display,
      });
    } else {
      const omitCount = groups.length - bound.latest.prefixLength + 1;
      const retainedIds = [...bound.latest.order].reverse().slice(omitCount);
      const projected = replayGroups(initial, groups, retainedIds);
      assert.deepEqual(release, {
        status: "possible",
        count: omitCount,
        projectedScore: projected.display,
      });
    }
  }
}

test("anchors all five decisions.md examples including 56.9", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens, 1M at the start",
      initial: { items: [], totalContext: 1_000_000 },
      tokens: 900,
      expectedDisplay: "14.5",
    },
    {
      label: "20 tools of 300 tokens, 200K at the start",
      initial: { items: [], totalContext: 200_000 },
      tokens: 300,
      expectedDisplay: "17.5",
    },
    {
      label: "20 tools of 900 tokens, 200K at the start",
      initial: { items: [], totalContext: 200_000 },
      tokens: 900,
      expectedDisplay: "32.5",
    },
    {
      label: "20 tools of 300 tokens, 32K at the start",
      initial: { items: [], totalContext: 32_000 },
      tokens: 300,
      expectedDisplay: "56.9",
    },
    {
      label: "20 tools of 900 tokens, 60K free later in a session",
      initial: { items: [], freeContext: 60_000 },
      tokens: 900,
      expectedDisplay: "85",
    },
  ];

  for (const example of examples) {
    const groups = Array.from({ length: 20 }, (_, index) => ({
      id: `g${String(index).padStart(2, "0")}`,
      items: [tool(example.tokens)],
    }));
    const fullInput = {
      ...example.initial,
      items: [...example.initial.items, ...groups.flatMap((g) => g.items)],
    };
    const fullScore = calculateLoadScore(fullInput);
    assert.equal(fullScore.display, example.expectedDisplay, example.label);

    const bounds = calculateScoreGroupOrderBounds(example.initial, groups);
    const eligibleIndexes = groups.map((_, index) => index);
    for (const bound of bounds) {
      const release = calculateMinimumReleaseCount(
        fullInput,
        bound.threshold,
        eligibleIndexes,
      );
      if (bound.status === "impossible") {
        assert.deepEqual(release, {
          status: "target-met",
          count: 0,
          projectedScore: example.expectedDisplay,
        });
      } else {
        const expectedOmit = groups.length - bound.latest.prefixLength + 1;
        const retained = [...bound.latest.order].reverse().slice(expectedOmit);
        const projected = replayGroups(example.initial, groups, retained);
        assert.equal(bound.earliest.prefixLength, bound.latest.prefixLength);
        assert.deepEqual(release, {
          status: "possible",
          count: expectedOmit,
          projectedScore: projected.display,
        });
        assert.equal(Number(projected.display) < bound.threshold, true);
      }
    }
  }
});

test("reversing latest order matches exhaustive minimum whole-group omissions", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groups = [
    { id: "bundle-large", items: [tool(180)] },
    { id: "bundle-pair", items: [tool(70), skill(40)] },
    { id: "bundle-mid", items: [tool(115)] },
    { id: "bundle-tiny", items: [tool(10)] },
    { id: "bundle-mixed", items: [skill(35), tool(35), tool(30)] },
  ];
  const bounds = verifyExhaustiveSymmetry(initial, groups);
  assert.deepEqual(
    bounds.map((bound) => [
      bound.threshold,
      bound.status,
      bound.earliest?.prefixLength ?? null,
      bound.latest?.prefixLength ?? null,
    ]),
    [
      [25, "possible", 1, 2],
      [50, "possible", 2, 3],
      [75, "possible", 3, 4],
    ],
  );
});

test("handles baseline already above threshold alongside higher crossings", () => {
  const initial = {
    items: [tool(200), skill(20)],
    totalContext: 1_000,
  };
  assert.equal(calculateLoadScore(initial).display, "56");

  const groups = [
    { id: "alpha", items: [tool(60)] },
    { id: "beta", items: [tool(20), skill(10)] },
    { id: "gamma", items: [tool(120)] },
    { id: "delta", items: [tool(5)] },
  ];
  const bounds = verifyExhaustiveSymmetry(initial, groups);
  assert.equal(bounds[0].threshold, 25);
  assert.equal(bounds[0].status, "possible");
  assert.equal(bounds[0].earliest.prefixLength, 0);
  assert.equal(bounds[0].latest.prefixLength, 0);

  assert.equal(bounds[1].threshold, 50);
  assert.equal(bounds[1].status, "possible");
  assert.equal(bounds[1].earliest.prefixLength, 0);
  assert.equal(bounds[1].latest.prefixLength, 0);

  assert.equal(bounds[2].threshold, 75);
  assert.equal(bounds[2].status, "possible");
  assert.equal(bounds[2].earliest.prefixLength > 0, true);
  assert.equal(
    bounds[2].latest.prefixLength >= bounds[2].earliest.prefixLength,
    true,
  );
});

test("singleton groups agree with calculateMinimumReleaseCount using only eligible additions", () => {
  const initial = {
    items: [
      { kind: "skill", tokens: 60, loaded: false, inContext: true },
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 40, loaded: true, resident: true },
    ],
    freeContext: 1_000,
  };
  const groups = [
    { id: "g-a", items: [tool(180)] },
    { id: "g-b", items: [skill(90)] },
    { id: "g-c", items: [tool(240)] },
    { id: "g-d", items: [tool(15)] },
    { id: "g-e", items: [skill(130)] },
  ];
  verifySingletonReleaseAgreement(initial, groups);

  const aboveBaseline = {
    items: [
      { kind: "tool", tokens: 120, loaded: true, resident: true },
      { kind: "skill", tokens: 40, loaded: false, inContext: true },
    ],
    freeContext: 800,
  };
  const moreSingletons = [
    { id: "s1", items: [tool(140)] },
    { id: "s2", items: [tool(20)] },
    { id: "s3", items: [skill(180)] },
    { id: "s4", items: [tool(75)] },
  ];
  verifySingletonReleaseAgreement(aboveBaseline, moreSingletons);
});

test("exercises half-up ties and exact near-equal decimal contributions", () => {
  // Single item yielding exact raw score 24.95 -> displayed 25.
  // (1 + 5 * 97.8 / 1000 * 100) / 2 = (1 + 48.9) / 2 = 24.95 -> "25".
  const tieInitial = { items: [], totalContext: 1_000 };
  const tieGroups = [
    { id: "exact-tie", items: [tool(97.8)] },
    { id: "just-below", items: [tool(97.4)] },
  ];
  assert.equal(
    replayGroups(tieInitial, tieGroups, ["exact-tie"]).display,
    "25",
  );
  assert.equal(
    replayGroups(tieInitial, tieGroups, ["just-below"]).display,
    "24.9",
  );
  verifySingletonReleaseAgreement(tieInitial, tieGroups);

  // Near-equal decimals that would collide in binary floating-point subtraction.
  const nearInitial = { items: [], totalContext: 17 };
  const nearGroups = [
    { id: "a", items: [tool(1.6626)] },
    { id: "z", items: [tool(1.6625999999999999)] },
  ];
  const nearBounds = verifyExhaustiveSymmetry(nearInitial, nearGroups);
  assert.equal(nearBounds[0].earliest.prefixLength, 1);
  assert.deepEqual(nearBounds[0].earliest.order, ["a", "z"]);
  assert.equal(nearBounds[0].latest.prefixLength, 2);
  assert.deepEqual(nearBounds[0].latest.order, ["z", "a"]);
});

test("exercises zero multiplier where item count alone sets the crossing", () => {
  const initial = { items: [], totalContext: 1_000, multiplier: 0 };
  const groups = [
    { id: "many-small", items: Array.from({ length: 30 }, () => tool(0)) },
    { id: "few-huge", items: [tool(900), tool(900)] },
    { id: "medium", items: Array.from({ length: 20 }, () => skill(10)) },
    { id: "empty", items: [] },
  ];
  const bounds = verifyExhaustiveSymmetry(initial, groups);
  // Total items = 52 -> max score with multiplier 0 is 26 (crosses 25 only).
  assert.deepEqual(
    bounds.map((bound) => [
      bound.threshold,
      bound.status,
      bound.earliest?.prefixLength ?? null,
      bound.latest?.prefixLength ?? null,
    ]),
    [
      [25, "possible", 2, 4],
      [50, "impossible", null, null],
      [75, "impossible", null, null],
    ],
  );
});

test("handles unseen definitions, retained text, and unloaded items", () => {
  const initial = {
    items: [
      { kind: "skill", tokens: 120, loaded: false, inContext: true },
      { kind: "tool", tokens: 800, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 400, loaded: false },
    ],
    totalContext: 1_000,
  };
  const groups = [
    {
      id: "hidden-only",
      items: [
        { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
        { kind: "tool", tokens: 300, loaded: false },
      ],
    },
    {
      id: "retained-and-visible",
      items: [
        { kind: "skill", tokens: 60, loaded: false, inContext: true },
        tool(80),
      ],
    },
    {
      id: "visible-heavy",
      items: [tool(140)],
    },
    {
      id: "mixed-with-hidden",
      items: [
        tool(50),
        { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
      ],
    },
  ];
  verifyExhaustiveSymmetry(initial, groups);
});

test("handles unknown capacity and zero capacity", () => {
  const groups = [
    { id: "g1", items: [tool(100)] },
    { id: "g2", items: [skill(50)] },
  ];
  verifySingletonReleaseAgreement({ items: [] }, groups);
  verifySingletonReleaseAgreement({ items: [], totalContext: 0 }, groups);
  verifySingletonReleaseAgreement({ items: [], freeContext: 0 }, groups);
});

test("keeps freeContext plus measured residents fixed across complements", () => {
  const initial = {
    items: [
      {
        kind: "tool",
        tokens: 100,
        loaded: true,
        resident: true,
        residentTokens: 150,
      },
      { kind: "skill", tokens: 50, loaded: false, resident: true },
    ],
    freeContext: 700,
    residentTokens: 100,
    residentCount: 1,
  };
  // Capacity = 700 free + (150 + 50 + 100) measured residents = 1000.
  assert.equal(calculateLoadScore(initial).contextCapacity, 1_000);

  const groups = [
    { id: "res-marked", items: [tool(120, { resident: true })] },
    { id: "pair", items: [tool(60), skill(40)] },
    { id: "small", items: [tool(30)] },
    { id: "large", items: [tool(200)] },
  ];
  const bounds = verifyExhaustiveSymmetry(initial, groups);
  assert.equal(bounds[0].status, "possible");
});
