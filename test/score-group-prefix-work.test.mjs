import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function prefixScore(initial, groups, order, length) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const items = order
    .slice(0, length)
    .flatMap((id) =>
      byId.get(id).items.map((item) => ({ ...item, resident: false })),
    );
  return calculateLoadScore({
    ...initial,
    items: [...initial.items, ...items],
  });
}

function firstPrefix(initial, groups, order, threshold) {
  for (let length = 0; length <= order.length; length += 1) {
    if (
      Number(prefixScore(initial, groups, order, length).display) >= threshold
    ) {
      return length;
    }
  }
  return null;
}

function assertCrossingAdjacent(initial, groups, bound) {
  assert.equal(bound.status, "possible");
  for (const side of [bound.earliest, bound.latest]) {
    assert.ok(side !== null);
    assert.equal(side.order.length, groups.length);
    const at = prefixScore(initial, groups, side.order, side.prefixLength);
    assert.ok(
      Number(at.display) >= bound.threshold,
      `expected prefix ${side.prefixLength} (${at.display}) >= ${bound.threshold}`,
    );
    if (side.prefixLength > 0) {
      const before = prefixScore(
        initial,
        groups,
        side.order,
        side.prefixLength - 1,
      );
      assert.ok(
        Number(before.display) < bound.threshold,
        `expected prefix ${side.prefixLength - 1} (${before.display}) < ${bound.threshold}`,
      );
    }
  }
}

test("matches exhaustive permutations and adjacent prefix checks", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groups = [
    { id: "c", items: [tool(160)] },
    { id: "a", items: [tool(70), tool(30)] },
    { id: "b", items: [tool(120)] },
    { id: "d", items: [tool(5)] },
  ];
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  for (const bound of bounds) {
    const outcomes = permutations(groups.map(({ id }) => id))
      .map((order) => ({
        order,
        prefix: firstPrefix(initial, groups, order, bound.threshold),
      }))
      .filter(({ prefix }) => prefix !== null);
    if (!outcomes.length) {
      assert.equal(bound.status, "impossible");
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      continue;
    }
    const earliest = Math.min(...outcomes.map(({ prefix }) => prefix));
    const latest = Math.max(...outcomes.map(({ prefix }) => prefix));
    assert.equal(bound.earliest.prefixLength, earliest);
    assert.equal(bound.latest.prefixLength, latest);
    assertCrossingAdjacent(initial, groups, bound);
  }
});

test("reuses the five documented score examples", () => {
  const cases = [
    [900, 1_000_000, "14.5"],
    [300, 200_000, "17.5"],
    [900, 200_000, "32.5"],
    [300, 32_000, "56.9"],
    [900, 60_000, "85"],
  ];
  for (const [tokens, capacity, display] of cases) {
    const initial = { items: [], totalContext: capacity };
    const groups = Array.from({ length: 20 }, (_, index) => ({
      id: `g${String(index).padStart(2, "0")}`,
      items: [tool(tokens)],
    }));
    const bounds = calculateScoreGroupOrderBounds(initial, groups);
    assert.equal(
      calculateLoadScore({
        ...initial,
        items: groups.flatMap((group) => group.items),
      }).display,
      display,
    );
    for (const bound of bounds) {
      const expected = firstPrefix(
        initial,
        groups,
        groups.map(({ id }) => id),
        bound.threshold,
      );
      if (expected === null) {
        assert.equal(bound.status, "impossible");
        assert.equal(bound.earliest, null);
        assert.equal(bound.latest, null);
      } else {
        assert.equal(bound.earliest.prefixLength, expected);
        assert.equal(bound.latest.prefixLength, expected);
        assertCrossingAdjacent(initial, groups, bound);
      }
    }
  }
});

test("handles long runs of tied groups separated by tiny decimal contributions", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groups = [];
  for (let i = 0; i < 60; i += 1) {
    groups.push({ id: `tie-${String(i).padStart(3, "0")}`, items: [tool(1)] });
  }
  groups.push({ id: "tiny-above-a", items: [tool(1.0000000000000002)] });
  groups.push({ id: "tiny-above-b", items: [tool(1.0000000000000002)] });
  groups.push({ id: "tiny-below-a", items: [tool(0.9999999999999998)] });
  groups.push({ id: "tiny-below-b", items: [tool(0.9999999999999998)] });
  for (let i = 60; i < 120; i += 1) {
    groups.push({ id: `tie-${String(i).padStart(3, "0")}`, items: [tool(1)] });
  }
  // Also add a large batch with identical contributions and tiny decimal offsets
  // that pushes scores across 25, 50, and 75.
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  for (const bound of bounds) {
    assertCrossingAdjacent(initial, groups, bound);
  }
  // Descending puts tiny-above-* first (reverse id order on ties); ascending puts tiny-below-* first.
  assert.deepEqual(bounds[0].earliest.order.slice(0, 2), [
    "tiny-above-b",
    "tiny-above-a",
  ]);
  assert.deepEqual(bounds[0].latest.order.slice(0, 2), [
    "tiny-below-a",
    "tiny-below-b",
  ]);
  // Tied groups keep ascending id order in ascending sort and reverse id order in descending sort.
  const ascTies = bounds[0].latest.order.filter((id) => id.startsWith("tie-"));
  const descTies = bounds[0].earliest.order.filter((id) =>
    id.startsWith("tie-"),
  );
  const sortedIds = [...ascTies].sort();
  assert.deepEqual(ascTies, sortedIds);
  assert.deepEqual(descTies, [...sortedIds].reverse());
});

test("preserves exact half-up rounding, initial crossings, and resident baseline", () => {
  // With totalContext=2000 and multiplier=5, each token contributes 0.125 to score.
  // 24.95 = 499/20. With 47 resident + 2 loaded group tools (count=49), 49 * 0.5 = 24.5.
  // Need 0.45 more => 3.6 tokens (3.6 * 0.125 = 0.45).
  const initial = {
    items: [],
    totalContext: 2_000,
    residentCount: 47,
    residentTokens: 0,
  };
  const groups = [
    { id: "below-half-up", items: [tool(3.5999)] },
    { id: "tiny-push", items: [tool(0.0001)] },
  ];
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  const oneGroupScore = calculateLoadScore({
    ...initial,
    items: groups[0].items,
  });
  const exactHalfUp = calculateLoadScore({
    ...initial,
    items: [...groups[0].items, ...groups[1].items],
  });
  assert.equal(oneGroupScore.display, "24.4");
  assert.equal(exactHalfUp.display, "25");
  assert.equal(bounds[0].status, "possible");
  assert.equal(bounds[0].earliest.prefixLength, 2);
  assert.equal(bounds[0].latest.prefixLength, 2);
  assertCrossingAdjacent(initial, groups, bounds[0]);

  // Single group landing exactly on 24.9499875 vs 24.95 (half-up boundary).
  const singleInitial = {
    items: [],
    totalContext: 2_000,
    residentCount: 48,
    residentTokens: 0,
  };
  const justBelow = calculateScoreGroupOrderBounds(singleInitial, [
    { id: "below", items: [tool(3.5999)] },
  ]);
  const justAt = calculateScoreGroupOrderBounds(singleInitial, [
    { id: "at", items: [tool(3.6)] },
  ]);
  assert.equal(
    calculateLoadScore({ ...singleInitial, items: [tool(3.5999)] }).display,
    "24.9",
  );
  assert.equal(
    calculateLoadScore({ ...singleInitial, items: [tool(3.6)] }).display,
    "25",
  );
  assert.equal(justBelow[0].status, "impossible");
  assert.equal(justAt[0].status, "possible");
  assert.equal(justAt[0].earliest.prefixLength, 1);
  assert.equal(justAt[0].latest.prefixLength, 1);

  // Initial crossing already above 25 and 50, below 75.
  const highInitial = {
    items: [tool(0)],
    totalContext: 1_000,
    residentCount: 100,
    residentTokens: 0,
  };
  const smallGroups = [{ id: "one", items: [tool(0)] }];
  const highBounds = calculateScoreGroupOrderBounds(highInitial, smallGroups);
  assert.deepEqual(highBounds[0], {
    threshold: 25,
    status: "possible",
    earliest: { prefixLength: 0, order: [] },
    latest: { prefixLength: 0, order: [] },
  });
  assert.deepEqual(highBounds[1], {
    threshold: 50,
    status: "possible",
    earliest: { prefixLength: 0, order: [] },
    latest: { prefixLength: 0, order: [] },
  });
  assert.deepEqual(highBounds[2], {
    threshold: 75,
    status: "impossible",
    earliest: null,
    latest: null,
  });
});

test("processes large mostly-invisible groups with deterministic linear work counts", () => {
  const counts = {
    idReads: 0,
    itemsReads: 0,
    tokenReads: 0,
    loadedReads: 0,
  };

  function trackedGroup(id, itemSpec) {
    const trackedItem = { kind: itemSpec.kind };
    if (itemSpec.inContext !== undefined) {
      trackedItem.inContext = itemSpec.inContext;
    }
    if (itemSpec.definitionInContext !== undefined) {
      trackedItem.definitionInContext = itemSpec.definitionInContext;
    }
    if (itemSpec.resident !== undefined) {
      trackedItem.resident = itemSpec.resident;
    }
    Object.defineProperty(trackedItem, "tokens", {
      enumerable: true,
      get() {
        counts.tokenReads += 1;
        return itemSpec.tokens;
      },
    });
    Object.defineProperty(trackedItem, "loaded", {
      enumerable: true,
      get() {
        counts.loadedReads += 1;
        return itemSpec.loaded;
      },
    });
    const items = [trackedItem];
    const group = {};
    Object.defineProperty(group, "id", {
      enumerable: true,
      get() {
        counts.idReads += 1;
        return id;
      },
    });
    Object.defineProperty(group, "items", {
      enumerable: true,
      get() {
        counts.itemsReads += 1;
        return items;
      },
    });
    return group;
  }

  const totalGroups = 2_000;
  const visibleCount = 60;
  const groups = [];
  for (let i = 0; i < totalGroups; i += 1) {
    if (i < visibleCount) {
      groups.push(trackedGroup(`v-${String(i).padStart(4, "0")}`, tool(10)));
    } else if (i % 3 === 0) {
      groups.push(
        trackedGroup(
          `h-${String(i).padStart(4, "0")}`,
          tool(500, { definitionInContext: false }),
        ),
      );
    } else if (i % 3 === 1) {
      groups.push(
        trackedGroup(
          `h-${String(i).padStart(4, "0")}`,
          tool(500, { inContext: false }),
        ),
      );
    } else {
      groups.push(
        trackedGroup(
          `h-${String(i).padStart(4, "0")}`,
          tool(500, { loaded: false }),
        ),
      );
    }
  }

  const initial = { items: [], totalContext: 10_000 };
  const bounds = calculateScoreGroupOrderBounds(initial, groups);

  // Deterministic linear work bounds: every item is inspected exactly once,
  // every group's items array once, and every group id once during validation.
  assert.equal(counts.idReads, totalGroups);
  assert.equal(counts.itemsReads, totalGroups);
  assert.equal(counts.tokenReads, totalGroups);
  assert.ok(counts.loadedReads <= totalGroups);

  // Verify correctness: 60 visible tools * 10 tokens in 10_000 capacity:
  // raw = (60 + 5 * 600 / 10_000 * 100) / 2 = (60 + 30) / 2 = 45.
  // So 25 is possible, 50 and 75 are impossible.
  assert.equal(bounds[0].status, "possible");
  assert.equal(bounds[0].earliest.prefixLength, 34);
  assert.equal(bounds[0].latest.prefixLength, 1940 + 34);
  assertCrossingAdjacent(initial, groups, bounds[0]);
  assert.equal(bounds[1].status, "impossible");
  assert.equal(bounds[2].status, "impossible");
});

test("skips reading group items when initial score already meets all thresholds", () => {
  let tokenReads = 0;
  const groups = Array.from({ length: 100 }, (_, i) => {
    const item = { kind: "tool", loaded: true };
    Object.defineProperty(item, "tokens", {
      enumerable: true,
      get() {
        tokenReads += 1;
        return 10;
      },
    });
    return { id: `g-${i}`, items: [item] };
  });
  const initial = {
    items: [],
    totalContext: 1_000,
    residentCount: 200,
    residentTokens: 0,
  };
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  assert.equal(tokenReads, 0);
  for (const bound of bounds) {
    assert.equal(bound.status, "possible");
    assert.equal(bound.earliest.prefixLength, 0);
    assert.equal(bound.latest.prefixLength, 0);
    assert.deepEqual(bound.earliest.order, []);
    assert.deepEqual(bound.latest.order, []);
  }
});

test("validates unknown capacity, duplicate ids, and negative tokens", () => {
  const unknown = calculateScoreGroupOrderBounds({ items: [] }, [
    { id: "a", items: [tool(10)] },
  ]);
  assert.ok(unknown.every((b) => b.status === "unknown"));

  assert.throws(
    () =>
      calculateScoreGroupOrderBounds({ items: [], totalContext: 1_000 }, [
        { id: "dup", items: [tool(10)] },
        { id: "dup", items: [tool(20)] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreGroupOrderBounds({ items: [], totalContext: 1_000 }, [
        { id: "neg", items: [tool(-1, { loaded: false })] },
      ]),
    RangeError,
  );
});
