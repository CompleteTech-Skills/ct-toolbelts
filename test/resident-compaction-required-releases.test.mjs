import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

const residents = [
  { id: "resident-a", measured: 30, current: 30 },
  { id: "resident-b", measured: 20, current: 20 },
  { id: "resident-c", measured: 10, current: 10 },
];

const variants = ["explicit", "partial", "summarized"];

function makeInput(residentSet, newItems, variant, freeContext) {
  const listed =
    variant === "explicit"
      ? residentSet
      : variant === "partial"
        ? residentSet.slice(0, 1)
        : [];
  const compacted = residentSet.slice(listed.length);
  const items = [
    ...listed.map((resident) => ({
      id: resident.id,
      kind: "tool",
      tokens: resident.current,
      loaded: true,
      resident: true,
      residentTokens: resident.measured,
    })),
    ...newItems.map((item) => ({
      id: item.id,
      kind: "tool",
      tokens: item.tokens,
      loaded: true,
    })),
  ];
  const input = { items, freeContext, multiplier: 5 };
  if (compacted.length > 0) {
    input.residentTokens = compacted.reduce(
      (sum, item) => sum + item.measured,
      0,
    );
    input.residentCount = compacted.length;
  }
  return {
    input,
    eligible: newItems.map((item) =>
      items.findIndex((entry) => entry.id === item.id),
    ),
    indexToId: new Map(items.map((item, index) => [index, item.id])),
  };
}

function scoreAfter(input, removed) {
  const removedSet = new Set(removed);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removedSet.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function subsets(indexes, size, start = 0, prefix = [], result = []) {
  if (prefix.length === size) {
    result.push(prefix);
    return result;
  }
  for (let i = start; i <= indexes.length - (size - prefix.length); i += 1) {
    subsets(indexes, size, i + 1, [...prefix, indexes[i]], result);
  }
  return result;
}

function bruteRequired(input, boundary, eligible) {
  const baseline = calculateLoadScore(input).display;
  if (baseline !== "unknown" && Number(baseline) < boundary) {
    return {
      status: "target-met",
      count: 0,
      required: [],
      interchangeable: [],
      excluded: [],
    };
  }
  for (let count = 1; count <= eligible.length; count += 1) {
    const successful = subsets(eligible, count).filter(
      (removed) => Number(scoreAfter(input, removed)) < boundary,
    );
    if (successful.length > 0) {
      const required = eligible.filter((index) =>
        successful.every((set) => set.includes(index)),
      );
      const excluded = eligible.filter((index) =>
        successful.every((set) => !set.includes(index)),
      );
      return {
        status: "possible",
        count,
        required,
        interchangeable: eligible.filter(
          (index) => !required.includes(index) && !excluded.includes(index),
        ),
        excluded,
      };
    }
  }
  return {
    status: "impossible",
    count: null,
    required: [],
    interchangeable: [],
    excluded: [],
  };
}

function bruteSubstitutes(input, boundary, eligible, removed) {
  return removed.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: eligible.filter(
      (candidate) =>
        !removed.includes(candidate) &&
        Number(
          scoreAfter(
            input,
            removed.map((index) =>
              index === removedIndex ? candidate : index,
            ),
          ),
        ) < boundary,
    ),
  }));
}

function ids(indexes, indexToId) {
  return indexes.map((index) => indexToId.get(index));
}

test("resident compaction preserves mandatory removals and replacement identities", async (t) => {
  const cases = [
    {
      name: "tied cutoff",
      residents,
      newItems: [
        { id: "new-a", tokens: 9 },
        { id: "new-b", tokens: 9 },
        { id: "new-c", tokens: 4 },
      ],
      freeContext: 100,
      boundary: 120,
    },
    {
      name: "unreachable boundary",
      residents,
      newItems: [
        { id: "new-a", tokens: 8 },
        { id: "new-b", tokens: 3 },
      ],
      freeContext: 100,
      boundary: 0,
    },
    {
      name: "mandatory removal has no single replacement",
      residents,
      newItems: [
        { id: "required", tokens: 20 },
        { id: "new-a", tokens: 9 },
        { id: "new-b", tokens: 9 },
        { id: "new-c", tokens: 4 },
      ],
      freeContext: 100,
      boundary: 140,
    },
    {
      name: "zero free space with resident capacity",
      residents,
      newItems: [
        { id: "new-a", tokens: 12 },
        { id: "new-b", tokens: 5 },
        { id: "new-c", tokens: 2 },
      ],
      freeContext: 0,
      boundary: 25,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async (st) => {
      const results = new Map();
      for (const variant of variants) {
        await st.test(variant, () => {
          const { input, eligible, indexToId } = makeInput(
            scenario.residents,
            scenario.newItems,
            variant,
            scenario.freeContext,
          );
          const oracle = bruteRequired(input, scenario.boundary, eligible);
          const actual = calculateUnavoidableRemovals(
            input,
            scenario.boundary,
            eligible,
          );
          assert.equal(actual.status, oracle.status);
          assert.equal(actual.count, oracle.count);
          assert.deepEqual(
            ids(actual.requiredIndexes, indexToId),
            ids(oracle.required, indexToId),
          );
          assert.deepEqual(
            ids(actual.interchangeableIndexes, indexToId),
            ids(oracle.interchangeable, indexToId),
          );
          assert.deepEqual(
            ids(actual.excludedIndexes, indexToId),
            ids(oracle.excluded, indexToId),
          );
          results.set(variant, { actual, input, eligible, indexToId, oracle });
        });
      }
      const reference = results.get("explicit");
      if (scenario.name === "tied cutoff") {
        assert.equal(reference.oracle.status, "possible");
        assert.equal(reference.oracle.count, 1);
        assert.deepEqual(
          ids(reference.oracle.interchangeable, reference.indexToId),
          ["new-a", "new-b"],
        );
      }
      if (scenario.name === "unreachable boundary") {
        assert.equal(reference.oracle.status, "impossible");
      }
      if (scenario.name === "mandatory removal has no single replacement") {
        assert.deepEqual(ids(reference.oracle.required, reference.indexToId), [
          "required",
        ]);
      }
      if (scenario.name === "zero free space with resident capacity") {
        assert.equal(reference.input.freeContext, 0);
      }
      for (const variant of variants.slice(1)) {
        const current = results.get(variant);
        assert.equal(current.actual.status, reference.actual.status);
        assert.equal(current.actual.count, reference.actual.count);
        assert.deepEqual(
          ids(current.actual.requiredIndexes, current.indexToId),
          ids(reference.actual.requiredIndexes, reference.indexToId),
        );
        assert.deepEqual(
          ids(current.actual.interchangeableIndexes, current.indexToId),
          ids(reference.actual.interchangeableIndexes, reference.indexToId),
        );
        assert.deepEqual(
          ids(current.actual.excludedIndexes, current.indexToId),
          ids(reference.actual.excludedIndexes, reference.indexToId),
        );
      }

      if (reference.oracle.status === "possible") {
        const removed =
          reference.oracle.required.length > 0
            ? reference.oracle.required
            : reference.oracle.interchangeable.slice(0, reference.oracle.count);
        const requiredIds = new Set(
          ids(reference.oracle.required, reference.indexToId),
        );
        for (const variant of variants) {
          const current = results.get(variant);
          const mappedRemoved = removed.map(
            (index) => current.eligible[reference.eligible.indexOf(index)],
          );
          const substitutes = calculateRemovalSubstitutes(
            current.input,
            scenario.boundary,
            current.eligible,
            mappedRemoved,
          );
          assert.equal(substitutes.status, "possible");
          assert.deepEqual(
            substitutes.substitutes.map((entry) => ({
              removedIndex: current.indexToId.get(entry.removedIndex),
              replacementIds: ids(entry.replacementIndexes, current.indexToId),
            })),
            bruteSubstitutes(
              current.input,
              scenario.boundary,
              current.eligible,
              mappedRemoved,
            ).map((entry) => ({
              removedIndex: current.indexToId.get(entry.removedIndex),
              replacementIds: ids(entry.replacementIndexes, current.indexToId),
            })),
          );
          for (const entry of substitutes.substitutes) {
            assert.ok(
              entry.replacementIndexes.every((index) =>
                current.eligible.includes(index),
              ),
            );
            assert.ok(
              entry.replacementIndexes.every(
                (index) => !current.input.items[index].resident,
              ),
            );
            if (requiredIds.has(current.indexToId.get(entry.removedIndex))) {
              assert.deepEqual(entry.replacementIndexes, []);
            }
          }
        }
      }
    });
  }
});

test("expanded resident items retain separate measured and current sizes", () => {
  const residentSet = [
    { id: "expanded-a", measured: 40, current: 400 },
    { id: "expanded-b", measured: 25, current: 250 },
  ];
  const { input, eligible } = makeInput(
    residentSet,
    [{ id: "new", tokens: 12 }],
    "explicit",
    80,
  );
  assert.deepEqual(
    input.items.slice(0, 2).map((item) => [item.tokens, item.residentTokens]),
    [
      [400, 40],
      [250, 25],
    ],
  );
  assert.equal(calculateLoadScore(input).contextCapacity, 145);
  assert.equal(
    calculateUnavoidableRemovals(input, 60, eligible).status,
    "impossible",
  );
});

test("twenty resident tools score 56.9 in explicit and compacted forms", () => {
  const residentSet = Array.from({ length: 20 }, (_, index) => ({
    id: `tool-${index}`,
    measured: 300,
    current: 300,
  }));
  const explicit = makeInput(residentSet, [], "explicit", 26_000).input;
  const summarized = makeInput(residentSet, [], "summarized", 26_000).input;
  for (const input of [explicit, summarized]) {
    const score = calculateLoadScore(input);
    assert.equal(score.itemCount, 20);
    assert.equal(score.tokensUsed, 6_000);
    assert.equal(score.contextCapacity, 32_000);
    assert.equal(score.display, "56.9");
  }
});
