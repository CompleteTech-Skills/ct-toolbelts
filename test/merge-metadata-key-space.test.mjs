import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

function permutations(items) {
  if (items.length < 2) return [items.slice()];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
      (tail) => [item, ...tail],
    ),
  );
}

function nestedScore(score, reverse = false) {
  const records = [
    ["scale", { max: 100, unit: "points" }],
    ["score", score],
  ];
  if (reverse) records.reverse();
  return {
    scoreCard: Object.fromEntries(records),
    rubric: {
      sections: [
        { name: "quality", weights: { correctness: 3, clarity: 2 } },
        { name: "maintenance", weights: { tests: 4, docs: 1 } },
      ],
    },
  };
}

function listing(source, repo, score, reverse = false) {
  return {
    source,
    name: "deep-score",
    listingUrl: `https://${source}.example/deep-score`,
    repo,
    path: "skills/deep-score",
    scoreMetadata: nestedScore(score, reverse),
  };
}

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, normalize(value[key])]),
  );
}

test("deep listing metadata sorts compactly across permutations", () => {
  const sameSkill = [
    listing("alpha", "github.com/example/shared", 81),
    listing("alpha", "github.com/example/shared", 82, true),
    listing("gamma", "github.com/example/shared", 83),
  ];
  const namesake = listing("delta", "github.com/other/shared", 82, true);
  const inputs = [...sameSkill, namesake];

  // 4! input orders and a fixed, modest nested score tree bound the exercise.
  assert.equal(permutations(inputs).length, 24);
  let baseline;
  for (const input of permutations(inputs)) {
    const merged = mergeListings(input);
    const canonical = normalize(merged);
    if (baseline === undefined) baseline = canonical;
    else assert.deepEqual(canonical, baseline);

    assert.equal(merged.length, 2);
    const primary = merged.find(
      (group) => group.origin?.repo === "github.com/example/shared",
    );
    const separate = merged.find(
      (group) => group.origin?.repo === "github.com/other/shared",
    );
    assert.ok(primary);
    assert.ok(separate);
    assert.deepEqual(primary.foundOn, ["alpha", "gamma"]);
    assert.deepEqual(primary.listings.map(({ source }) => source).sort(), [
      "alpha",
      "alpha",
      "gamma",
    ]);
    assert.deepEqual(separate.foundOn, ["delta"]);
    assert.equal(separate.listings.length, 1);
    assert.equal(separate.listings[0].repo, "github.com/other/shared");
    assert.deepEqual(
      primary.listings
        .map((entry) => entry.scoreMetadata.scoreCard.score)
        .sort(),
      [81, 82, 83],
    );
  }
});
