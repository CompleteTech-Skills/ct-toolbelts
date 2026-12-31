import assert from "node:assert/strict";
import test from "node:test";
import { describeMergeOriginLabelConflicts } from "../packages/core/src/merge-origin-label-conflicts.ts";
import { summarizeMergedResultSourceIntersections } from "../packages/core/src/merged-result-source-intersections.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_REPO = "github.com/fable-labs/field-skills";
const CONTENT_HASH = "sha256:fictional-unambiguous-content";

function listing(source, name, listingUrl, extra = {}) {
  return { source, name, listingUrl, ...extra };
}

function fixture() {
  return [
    listing("copper", "Aardvark", "https://copper.example/aardvark", {
      repo: SHARED_REPO,
      path: "skills/one",
    }),
    listing("copper", "Bee", "https://copper.example/bee-one", {
      repo: SHARED_REPO,
      path: "skills/one",
    }),
    listing("copper", "Bee", "https://copper.example/bee-two", {
      repo: SHARED_REPO,
      path: "skills/one",
    }),
    listing("indigo", "Bee", "https://indigo.example/bee", {
      repo: SHARED_REPO,
      path: "skills/one",
    }),
    listing("jade", "Cedar", "https://jade.example/cedar", {
      repo: SHARED_REPO,
      path: "skills/one",
    }),
    listing("indigo", "Bee", "https://indigo.example/other-bee", {
      repo: SHARED_REPO,
      path: "skills/two",
    }),
    listing("jade", "Zebra", "https://jade.example/zebra", {
      repo: SHARED_REPO,
      path: "skills/two",
    }),
    listing("copper", "Content copy", "https://copper.example/content", {
      contentHash: CONTENT_HASH,
    }),
    listing("jade", "Content duplicate", "https://jade.example/content", {
      contentHash: CONTENT_HASH,
    }),
  ];
}

function byListings(merged, expectedUrls) {
  return merged.find((record) =>
    expectedUrls.every((url) =>
      record.listings.some((item) => item.listingUrl === url),
    ),
  );
}

function assertAliasSummaryMatchesRecords(merged, summaries) {
  assert.equal(summaries.length, merged.length);
  for (const record of merged) {
    const summary = summaries.find((item) => item.id === record.id);
    assert.ok(summary);
    assert.deepEqual(
      summary.foundOn,
      [...new Set(record.listings.map((item) => item.source))].sort(),
    );
    const expectedAliases = new Map();
    for (const item of record.listings) {
      if (item.name === record.name) continue;
      const refs = expectedAliases.get(item.name) ?? [];
      refs.push({ source: item.source, listingUrl: item.listingUrl });
      expectedAliases.set(item.name, refs);
    }
    assert.deepEqual(
      summary.aliases.map((alias) => ({
        name: alias.name,
        sources: alias.sources,
        siteCount: alias.siteCount,
        listingCount: alias.listingCount,
        repeatedWithinSite: alias.repeatedWithinSite,
        listings: alias.listings,
      })),
      [...expectedAliases.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, refs]) => {
          const sources = [...new Set(refs.map((ref) => ref.source))].sort();
          return {
            name,
            sources,
            siteCount: sources.length,
            listingCount: refs.length,
            repeatedWithinSite: refs.length > sources.length,
            listings: refs.sort(
              (a, b) =>
                a.source.localeCompare(b.source) ||
                a.listingUrl.localeCompare(b.listingUrl),
            ),
          };
        }),
    );
  }
}

function assertIntersectionsMatchRecords(merged, summary) {
  const sourceCounts = new Map();
  const pairCounts = new Map();
  for (const record of merged) {
    const sources = [
      ...new Set(record.listings.map((item) => item.source)),
    ].sort();
    for (const source of sources) {
      const counts = sourceCounts.get(source) ?? {
        distinctResultCount: 0,
        exclusiveResultCount: 0,
      };
      counts.distinctResultCount += 1;
      if (sources.length === 1) counts.exclusiveResultCount += 1;
      sourceCounts.set(source, counts);
    }
    for (let i = 0; i < sources.length; i += 1) {
      for (let j = i + 1; j < sources.length; j += 1) {
        const key = `${sources[i]}\0${sources[j]}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
  }
  const names = [...sourceCounts.keys()].sort();
  assert.deepEqual(
    summary.sources,
    names.map((source) => ({ source, ...sourceCounts.get(source) })),
  );
  assert.deepEqual(
    summary.pairs,
    names.flatMap((leftSource, i) =>
      names.slice(i + 1).map((rightSource) => ({
        leftSource,
        rightSource,
        sharedResultCount: pairCounts.get(`${leftSource}\0${rightSource}`) ?? 0,
      })),
    ),
  );
}

test("alias counts and source intersections follow merged records across recurring names", () => {
  const input = fixture();
  const merged = mergeListings(input);
  const labels = merged.map(describeMergeOriginLabelConflicts);
  const intersections = summarizeMergedResultSourceIntersections(merged);

  assert.equal(merged.length, 3);
  const shared = byListings(merged, [
    "https://copper.example/aardvark",
    "https://jade.example/cedar",
  ]);
  const other = byListings(merged, [
    "https://indigo.example/other-bee",
    "https://jade.example/zebra",
  ]);
  const content = byListings(merged, [
    "https://copper.example/content",
    "https://jade.example/content",
  ]);
  assert.ok(shared && other && content);
  assert.deepEqual(shared.origin, { repo: SHARED_REPO, path: "skills/one" });
  assert.deepEqual(other.origin, { repo: SHARED_REPO, path: "skills/two" });
  assert.notEqual(shared.id, other.id);
  assert.equal(content.origin, null);
  assert.deepEqual(content.foundOn, ["copper", "jade"]);

  const sharedLabels = labels.find((item) => item.id === shared.id);
  assert.ok(sharedLabels);
  const beeAlias = sharedLabels.aliases.find((item) => item.name === "Bee");
  assert.deepEqual(
    {
      sources: beeAlias.sources,
      siteCount: beeAlias.siteCount,
      listingCount: beeAlias.listingCount,
      repeatedWithinSite: beeAlias.repeatedWithinSite,
    },
    {
      sources: ["copper", "indigo"],
      siteCount: 2,
      listingCount: 3,
      repeatedWithinSite: true,
    },
  );
  const otherLabels = labels.find((item) => item.id === other.id);
  assert.ok(otherLabels);
  assert.equal(otherLabels.primaryName, "Bee");
  assert.equal(otherLabels.origin.path, "skills/two");

  assertAliasSummaryMatchesRecords(merged, labels);
  assertIntersectionsMatchRecords(merged, intersections);
  assert.deepEqual(intersections, {
    sources: [
      { source: "copper", distinctResultCount: 2, exclusiveResultCount: 0 },
      { source: "indigo", distinctResultCount: 2, exclusiveResultCount: 0 },
      { source: "jade", distinctResultCount: 3, exclusiveResultCount: 0 },
    ],
    pairs: [
      { leftSource: "copper", rightSource: "indigo", sharedResultCount: 1 },
      { leftSource: "copper", rightSource: "jade", sharedResultCount: 2 },
      { leftSource: "indigo", rightSource: "jade", sharedResultCount: 2 },
    ],
  });
});

test("removing one site's repeated alternate leaves its primary and distinct-site count intact", () => {
  const input = fixture().filter(
    (item) => item.listingUrl !== "https://copper.example/bee-two",
  );
  const merged = mergeListings(input);
  const labels = merged.map(describeMergeOriginLabelConflicts);
  const intersections = summarizeMergedResultSourceIntersections(merged);
  const shared = byListings(merged, [
    "https://copper.example/aardvark",
    "https://copper.example/bee-one",
  ]);
  assert.ok(shared);
  assert.ok(
    shared.listings.some(
      (item) => item.listingUrl === "https://copper.example/aardvark",
    ),
  );
  const alias = labels
    .find((item) => item.id === shared.id)
    ?.aliases.find((item) => item.name === "Bee");
  assert.deepEqual(
    {
      sources: alias.sources,
      siteCount: alias.siteCount,
      listingCount: alias.listingCount,
      repeatedWithinSite: alias.repeatedWithinSite,
    },
    {
      sources: ["copper", "indigo"],
      siteCount: 2,
      listingCount: 2,
      repeatedWithinSite: false,
    },
  );
  assertAliasSummaryMatchesRecords(merged, labels);
  assertIntersectionsMatchRecords(merged, intersections);
  assert.deepEqual(intersections.sources, [
    { source: "copper", distinctResultCount: 2, exclusiveResultCount: 0 },
    { source: "indigo", distinctResultCount: 2, exclusiveResultCount: 0 },
    { source: "jade", distinctResultCount: 3, exclusiveResultCount: 0 },
  ]);
});
