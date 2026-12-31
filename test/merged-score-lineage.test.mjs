import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  collectMergedScoreLineage,
  projectMergedScoreLineage,
} from "../packages/core/src/merged-score-lineage.ts";

const sharedRepo = "github.com/example/shared";
const sharedHash = "sha256:shared-content";

function permute(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permute([...items.slice(0, index), ...items.slice(index + 1)]).map(
      (tail) => [item, ...tail],
    ),
  );
}

test("projects distinct score observations and missing evidence from merged listings", async (t) => {
  const listings = [
    {
      source: "alpha",
      name: "shared",
      listingUrl: "https://alpha.example/a",
      repo: sharedRepo,
      path: "skills/shared",
      scores: [
        { label: "rating", value: 0, max: 5 },
        { label: "rating", value: "A" },
      ],
    },
    {
      source: "alpha",
      name: "shared",
      listingUrl: "https://alpha.example/b",
      repo: sharedRepo,
      path: "skills/shared",
      scores: [{ label: "rating", value: 4, max: 5 }],
    },
    {
      source: "beta",
      name: "shared",
      listingUrl: "https://beta.example/shared",
      repo: sharedRepo,
      path: "skills/shared",
      scores: [],
    },
  ];
  const [merged] = mergeListings(listings);
  const lineage = projectMergedScoreLineage(merged);

  await t.test(
    "preserves each source, URL, label, raw value and optional maximum",
    () => {
      assert.deepEqual(lineage.observations, [
        {
          source: "alpha",
          listingUrl: "https://alpha.example/a",
          label: "rating",
          value: 0,
          max: 5,
        },
        {
          source: "alpha",
          listingUrl: "https://alpha.example/a",
          label: "rating",
          value: "A",
        },
        {
          source: "alpha",
          listingUrl: "https://alpha.example/b",
          label: "rating",
          value: 4,
          max: 5,
        },
      ]);
      assert.deepEqual(lineage.missing, [
        { source: "beta", listingUrl: "https://beta.example/shared" },
      ]);
    },
  );

  await t.test(
    "retains score and missing attribution when listings are permuted",
    () => {
      for (const permutation of permute(listings)) {
        const [result] = mergeListings(permutation);
        assert.deepEqual(projectMergedScoreLineage(result), lineage);
      }
    },
  );

  await t.test("removes only the disappeared listing's evidence", () => {
    const withoutSecond = mergeListings(
      listings.filter((item) => !item.listingUrl.endsWith("/b")),
    );
    const after = projectMergedScoreLineage(withoutSecond[0]);
    assert.deepEqual(
      after.observations,
      lineage.observations.filter(
        (item) => item.listingUrl !== "https://alpha.example/b",
      ),
    );
    assert.deepEqual(after.missing, lineage.missing);
  });
});

test("tracks content-only matches without inventing a shared origin", () => {
  const [merged] = mergeListings([
    {
      source: "repo-site",
      name: "known",
      listingUrl: "https://repo.example/known",
      repo: sharedRepo,
      path: "skills/known",
      contentHash: sharedHash,
      scores: [{ label: "quality", value: 7 }],
    },
    {
      source: "content-site",
      name: "anonymous",
      listingUrl: "https://content.example/item",
      contentHash: sharedHash,
      scores: [{ label: "quality", value: 0 }],
    },
  ]);
  assert.equal(merged.listings.length, 2);
  assert.deepEqual(
    projectMergedScoreLineage(merged).observations.map(
      ({ source, listingUrl, value }) => ({ source, listingUrl, value }),
    ),
    [
      {
        source: "content-site",
        listingUrl: "https://content.example/item",
        value: 0,
      },
      {
        source: "repo-site",
        listingUrl: "https://repo.example/known",
        value: 7,
      },
    ],
  );
});

test("keeps ambiguous content origins and same-name unrelated skills separate", async (t) => {
  const ambiguous = mergeListings([
    {
      source: "one",
      name: "duplicate",
      listingUrl: "https://one.example/a",
      repo: "github.com/one/a",
      path: "skill",
      contentHash: sharedHash,
      scores: [{ label: "score", value: 1 }],
    },
    {
      source: "two",
      name: "duplicate",
      listingUrl: "https://two.example/b",
      repo: "github.com/two/b",
      path: "skill",
      contentHash: sharedHash,
      scores: [{ label: "score", value: 2 }],
    },
    {
      source: "anonymous",
      name: "duplicate",
      listingUrl: "https://anon.example/c",
      contentHash: sharedHash,
      scores: [{ label: "score", value: 3 }],
    },
    {
      source: "other",
      name: "duplicate",
      listingUrl: "https://other.example/d",
      repo: "github.com/other/d",
      path: "different",
      scores: [{ label: "score", value: 4 }],
    },
  ]);

  await t.test(
    "does not resolve ambiguous anonymous evidence to an origin",
    () => {
      const ambiguousGroup = ambiguous.find((group) =>
        group.listings.some((item) => item.source === "anonymous"),
      );
      assert.ok(ambiguousGroup);
      assert.equal(ambiguousGroup.origin, null);
      assert.deepEqual(
        projectMergedScoreLineage(ambiguousGroup).observations.map(
          (item) => item.source,
        ),
        ["anonymous"],
      );
    },
  );

  await t.test(
    "does not merge unrelated skills because their names match",
    () => {
      assert.equal(ambiguous.length, 4);
      assert.ok(ambiguous.every((group) => group.name === "duplicate"));
      assert.deepEqual(
        collectMergedScoreLineage(ambiguous).map((item) => item.id),
        ambiguous.map((item) => item.id),
      );
    },
  );
});
