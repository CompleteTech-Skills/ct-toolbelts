import assert from "node:assert/strict";
import test from "node:test";
import { mapSkillsDirectoryRegistryResponse } from "../packages/connectors/src/skills-directory-response.ts";

function registryPayload(skills, pagination = undefined) {
  return {
    registry: "skillsdirectory",
    version: "1.0.0",
    skills,
    ...(pagination === undefined ? {} : { pagination }),
  };
}

function baseSkill(overrides = {}) {
  return {
    name: "sample-skill",
    slug: "example-org-sample-skill",
    description: "Synthetic skill for count quality tests.",
    repository: "Example-Org/example-skills",
    category: "testing-and-quality",
    tags: ["synthetic", "counts"],
    ...overrides,
  };
}

function assertNoInventedFields(listing) {
  assert.equal("official" in listing, false);
  assert.equal("grade" in listing, false);
  assert.equal("path" in listing, false);
  assert.equal("refAndPath" in listing, false);
  assert.equal("sourceVersion" in listing, false);
  assert.equal("contentHash" in listing, false);
  assert.equal("commit" in listing, false);
  assert.equal(
    listing.scores.some((score) =>
      /grade|security|official/i.test(score.label),
    ),
    false,
  );
}

test("keeps zero and safe integer star counts with full metadata and attribution", () => {
  const validCounts = [0, 1, 42, Number.MAX_SAFE_INTEGER];
  const skills = validCounts.map((stars, index) =>
    baseSkill({
      name: `valid-stars-${index}`,
      slug: `example-org-valid-stars-${index}`,
      stars,
      verified: true,
      grade: "A",
      securityGrade: "A",
    }),
  );

  const result = mapSkillsDirectoryRegistryResponse(
    registryPayload(skills, { total: 4, hasMore: true }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: 4, exact: false });
  assert.equal(result.results.length, validCounts.length);

  for (const [index, stars] of validCounts.entries()) {
    const listing = result.results[index];
    assert.deepEqual(listing, {
      source: "skills-directory",
      name: `valid-stars-${index}`,
      listingUrl: `https://www.skillsdirectory.com/skills/example-org-valid-stars-${index}`,
      description: "Synthetic skill for count quality tests.",
      provider: "example-org",
      repo: "github.com/example-org/example-skills",
      scores: [{ label: "GitHub stars", value: stars }],
      tags: ["synthetic", "counts"],
      categories: ["testing-and-quality"],
    });
    assertNoInventedFields(listing);
  }
});

test("omits fractional, unsafe, negative, non-finite, and non-numeric star counts without dropping rows", () => {
  const badCounts = [
    0.5,
    1.25,
    10.9,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MAX_SAFE_INTEGER + 2,
    2 ** 53,
    1e20,
    Number.MAX_VALUE,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    -0.5,
    -Number.MAX_SAFE_INTEGER,
    "10",
    "0",
    null,
    undefined,
    true,
    false,
    {},
    [],
    10n,
  ];

  const skills = badCounts.map((stars, index) =>
    baseSkill({
      name: `bad-stars-${index}`,
      slug: `example-org-bad-stars-${index}`,
      stars,
      verified: true,
      grade: "B",
    }),
  );

  const result = mapSkillsDirectoryRegistryResponse(
    registryPayload(skills, { total: badCounts.length, hasMore: true }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: badCounts.length, exact: false });
  assert.equal(result.results.length, badCounts.length);

  for (const [index, listing] of result.results.entries()) {
    assert.deepEqual(listing, {
      source: "skills-directory",
      name: `bad-stars-${index}`,
      listingUrl: `https://www.skillsdirectory.com/skills/example-org-bad-stars-${index}`,
      description: "Synthetic skill for count quality tests.",
      provider: "example-org",
      repo: "github.com/example-org/example-skills",
      scores: [],
      tags: ["synthetic", "counts"],
      categories: ["testing-and-quality"],
    });
    assertNoInventedFields(listing);
  }
});

test("applies safe integer check to pagination total while preserving inexact convention and hasMore", () => {
  const validTotals = [0, 1, 6, Number.MAX_SAFE_INTEGER];
  for (const total of validTotals) {
    for (const hasMore of [true, false]) {
      const result = mapSkillsDirectoryRegistryResponse(
        registryPayload([baseSkill({ stars: 3 })], { total, hasMore }),
      );
      assert.equal(result.ok, true);
      assert.equal(result.dropped, 0);
      assert.equal(result.more, hasMore);
      assert.deepEqual(result.total, { count: total, exact: false });
      assert.equal(result.results.length, 1);
    }
  }

  const invalidTotals = [
    0.1,
    6.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MAX_SAFE_INTEGER + 2,
    2 ** 53,
    1e20,
    Number.MAX_VALUE,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    -10,
    "6",
    null,
    undefined,
    true,
    false,
    {},
    [],
    6n,
  ];
  for (const total of invalidTotals) {
    for (const hasMore of [true, false]) {
      const result = mapSkillsDirectoryRegistryResponse(
        registryPayload([baseSkill({ stars: 3 })], { total, hasMore }),
      );
      assert.equal(result.ok, true);
      assert.equal(result.dropped, 0);
      assert.equal(result.more, hasMore);
      assert.equal("total" in result, false);
      assert.equal(result.results.length, 1);
      assert.deepEqual(result.results[0].scores, [
        { label: "GitHub stars", value: 3 },
      ]);
    }
  }
});

test("handles mixed rows with valid counts, malformed counts, and genuinely invalid rows", () => {
  const payload = registryPayload(
    [
      baseSkill({ name: "good-zero", slug: "good-zero", stars: 0 }),
      baseSkill({ name: "good-positive", slug: "good-positive", stars: 17 }),
      baseSkill({
        name: "fractional-stars",
        slug: "fractional-stars",
        stars: 4.5,
      }),
      baseSkill({
        name: "unsafe-stars",
        slug: "unsafe-stars",
        stars: Number.MAX_SAFE_INTEGER + 1,
      }),
      baseSkill({ name: "missing-stars", slug: "missing-stars" }),
      null,
      { name: "missing-slug" },
      { slug: "blank-name", name: "   " },
      { name: "bad-slug", slug: "org/skill", stars: 5 },
    ],
    { total: Number.MAX_SAFE_INTEGER + 1, hasMore: true },
  );

  const result = mapSkillsDirectoryRegistryResponse(payload);

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 4);
  assert.equal(result.more, true);
  assert.equal("total" in result, false);
  assert.equal(result.results.length, 5);

  assert.deepEqual(
    result.results.map((item) => ({ name: item.name, scores: item.scores })),
    [
      { name: "good-zero", scores: [{ label: "GitHub stars", value: 0 }] },
      {
        name: "good-positive",
        scores: [{ label: "GitHub stars", value: 17 }],
      },
      { name: "fractional-stars", scores: [] },
      { name: "unsafe-stars", scores: [] },
      { name: "missing-stars", scores: [] },
    ],
  );
  for (const listing of result.results) {
    assert.equal(listing.source, "skills-directory");
    assert.equal(listing.provider, "example-org");
    assert.equal(listing.repo, "github.com/example-org/example-skills");
    assert.deepEqual(listing.tags, ["synthetic", "counts"]);
    assert.deepEqual(listing.categories, ["testing-and-quality"]);
    assertNoInventedFields(listing);
  }
});

test("handles consecutive snapshots where star counts disappear and return", () => {
  const snapshots = [
    registryPayload([baseSkill({ stars: 25 })], { total: 10, hasMore: true }),
    registryPayload([baseSkill({ stars: 25.5 })], {
      total: 10.5,
      hasMore: true,
    }),
    registryPayload([baseSkill({ stars: Number.MAX_SAFE_INTEGER + 1 })], {
      total: Number.MAX_SAFE_INTEGER + 1,
      hasMore: false,
    }),
    registryPayload([baseSkill({})], { total: 10, hasMore: false }),
    registryPayload([baseSkill({ stars: 0 })], { total: 0, hasMore: false }),
    registryPayload([baseSkill({ stars: 31 })], { total: 12, hasMore: true }),
  ];

  const mapped = snapshots.map((snapshot) =>
    mapSkillsDirectoryRegistryResponse(snapshot),
  );

  assert.deepEqual(
    mapped.map((result) => ({
      ok: result.ok,
      dropped: result.dropped,
      more: result.more,
      total: result.total,
      scores: result.results[0].scores,
      listingUrl: result.results[0].listingUrl,
      source: result.results[0].source,
      provider: result.results[0].provider,
      tags: result.results[0].tags,
      categories: result.results[0].categories,
    })),
    [
      {
        ok: true,
        dropped: 0,
        more: true,
        total: { count: 10, exact: false },
        scores: [{ label: "GitHub stars", value: 25 }],
        listingUrl:
          "https://www.skillsdirectory.com/skills/example-org-sample-skill",
        source: "skills-directory",
        provider: "example-org",
        tags: ["synthetic", "counts"],
        categories: ["testing-and-quality"],
      },
      {
        ok: true,
        dropped: 0,
        more: true,
        total: undefined,
        scores: [],
        listingUrl:
          "https://www.skillsdirectory.com/skills/example-org-sample-skill",
        source: "skills-directory",
        provider: "example-org",
        tags: ["synthetic", "counts"],
        categories: ["testing-and-quality"],
      },
      {
        ok: true,
        dropped: 0,
        more: false,
        total: undefined,
        scores: [],
        listingUrl:
          "https://www.skillsdirectory.com/skills/example-org-sample-skill",
        source: "skills-directory",
        provider: "example-org",
        tags: ["synthetic", "counts"],
        categories: ["testing-and-quality"],
      },
      {
        ok: true,
        dropped: 0,
        more: false,
        total: { count: 10, exact: false },
        scores: [],
        listingUrl:
          "https://www.skillsdirectory.com/skills/example-org-sample-skill",
        source: "skills-directory",
        provider: "example-org",
        tags: ["synthetic", "counts"],
        categories: ["testing-and-quality"],
      },
      {
        ok: true,
        dropped: 0,
        more: false,
        total: { count: 0, exact: false },
        scores: [{ label: "GitHub stars", value: 0 }],
        listingUrl:
          "https://www.skillsdirectory.com/skills/example-org-sample-skill",
        source: "skills-directory",
        provider: "example-org",
        tags: ["synthetic", "counts"],
        categories: ["testing-and-quality"],
      },
      {
        ok: true,
        dropped: 0,
        more: true,
        total: { count: 12, exact: false },
        scores: [{ label: "GitHub stars", value: 31 }],
        listingUrl:
          "https://www.skillsdirectory.com/skills/example-org-sample-skill",
        source: "skills-directory",
        provider: "example-org",
        tags: ["synthetic", "counts"],
        categories: ["testing-and-quality"],
      },
    ],
  );
  for (const result of mapped) {
    assertNoInventedFields(result.results[0]);
  }
});
