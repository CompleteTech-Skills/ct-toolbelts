import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergeOriginLabelConflicts } from "../packages/core/src/merge-origin-label-conflicts.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";

const SHARED_REPO = "github.com/example/shared-skills";
const SHARED_PATH = "skills/primary";
const AMBIGUOUS_HASH = "synthetic-shared-hash";

function listing(source, name, listingUrl, extra = {}) {
  return { source, name, listingUrl, ...extra };
}

function fixture() {
  const alpha = [
    listing("alpha", "primary", "https://alpha.example/primary", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
    listing("alpha", "hash-one", "https://alpha.example/hash-one", {
      repo: "github.com/example/one",
      path: "skills/one",
      contentHash: AMBIGUOUS_HASH,
    }),
  ];
  const beta = [
    listing("beta", "repeat-alias", "https://beta.example/reused-address", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
    listing("beta", "repeat-alias", "https://beta.example/repeat-copy", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
    listing("beta", "hash-two", "https://beta.example/hash-two", {
      repo: "github.com/example/two",
      path: "skills/two",
      contentHash: AMBIGUOUS_HASH,
    }),
  ];
  const gamma = [
    listing("gamma", "repeat-alias", "https://beta.example/reused-address", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
    listing("gamma", "primary", "https://gamma.example/other-primary", {
      repo: "github.com/example/other",
      path: "skills/other-primary",
    }),
    listing("gamma", "hash-only-alias", "https://gamma.example/hash-only", {
      contentHash: AMBIGUOUS_HASH,
    }),
  ];
  return { alpha, beta, gamma };
}

function byOrigin(merged, repo, path) {
  const matches = merged.filter(
    (item) => item.origin?.repo === repo && item.origin.path === path,
  );
  assert.equal(matches.length, 1);
  return matches[0];
}

function aliasEvidenceFromCrosswalk(entry) {
  const aliases = new Map();
  const ambiguous = [];
  for (const site of entry.sites) {
    for (const occurrence of site.occurrences) {
      if (occurrence.evidence !== "explicit-origin") {
        ambiguous.push(occurrence);
        continue;
      }
      if (occurrence.name === entry.name) continue;
      const refs = aliases.get(occurrence.name) ?? [];
      refs.push({
        source: occurrence.source,
        listingUrl: occurrence.listingUrl,
      });
      aliases.set(occurrence.name, refs);
    }
  }
  return { aliases, ambiguous };
}

function summarizeExpectedAliases(aliasMap) {
  return [...aliasMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, refs]) => {
      const perSite = new Map();
      for (const ref of refs) {
        perSite.set(ref.source, (perSite.get(ref.source) ?? 0) + 1);
      }
      return {
        name,
        sources: [...perSite.keys()].sort(),
        siteCount: perSite.size,
        listingCount: refs.length,
        repeatedWithinSite: [...perSite.values()].some((count) => count > 1),
        listings: [...refs].sort(
          (a, b) =>
            a.source.localeCompare(b.source) ||
            a.listingUrl.localeCompare(b.listingUrl),
        ),
      };
    });
}

function run(ordered) {
  const merged = mergeListings(ordered);
  const labels = merged.map(describeMergeOriginLabelConflicts);
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  const target = byOrigin(merged, SHARED_REPO, SHARED_PATH);
  const label = labels.find((item) => item.id === target.id);
  const entry = crosswalk.entries.find((item) => item.id === target.id);
  assert.ok(label && entry);

  const { aliases, ambiguous } = aliasEvidenceFromCrosswalk(entry);
  assert.deepEqual(
    label.aliases.map(
      ({
        name,
        sources,
        siteCount,
        listingCount,
        repeatedWithinSite,
        listings,
      }) => ({
        name,
        sources,
        siteCount,
        listingCount,
        repeatedWithinSite,
        listings,
      }),
    ),
    summarizeExpectedAliases(aliases),
  );
  assert.deepEqual(label.foundOn, ["alpha", "beta", "gamma"]);
  assert.equal(entry.attribution.status, "resolved");
  assert.equal(crosswalk.summary.allPositionsAccountedOnce, true);

  const ambiguousEntry = crosswalk.entries.find((item) =>
    item.sites.some((site) =>
      site.occurrences.some(
        (occurrence) => occurrence.evidence === "ambiguous-content-hash",
      ),
    ),
  );
  assert.ok(ambiguousEntry);
  assert.equal(ambiguousEntry.attribution.status, "absent");
  const ambiguousHashOnly = ambiguousEntry.sites
    .flatMap((site) => site.occurrences)
    .filter((occurrence) => occurrence.evidence === "ambiguous-content-hash");
  assert.deepEqual(
    ambiguousHashOnly.map(({ source, name, listingUrl }) => ({
      source,
      name,
      listingUrl,
    })),
    [
      {
        source: "gamma",
        name: "hash-only-alias",
        listingUrl: "https://gamma.example/hash-only",
      },
    ],
  );

  const repeatAlias = label.aliases.find(
    (alias) => alias.name === "repeat-alias",
  );
  assert.deepEqual(
    {
      sources: repeatAlias.sources,
      siteCount: repeatAlias.siteCount,
      listingCount: repeatAlias.listingCount,
      repeatedWithinSite: repeatAlias.repeatedWithinSite,
    },
    {
      sources: ["beta", "gamma"],
      siteCount: 2,
      listingCount: 3,
      repeatedWithinSite: true,
    },
  );
  assert.equal(
    merged.filter((item) => item.name === "primary").length,
    2,
    "the other repository keeps its identical primary name in a separate result",
  );

  return { merged, labels, crosswalk };
}

test("alias site counts and repetitions agree with uniquely resolved source positions", () => {
  const { alpha, beta, gamma } = fixture();
  const grouped = run([...alpha, ...beta, ...gamma]);
  const interleaved = run([
    alpha[0],
    beta[0],
    gamma[0],
    alpha[1],
    beta[1],
    gamma[1],
    beta[2],
    gamma[2],
  ]);

  assert.deepEqual(interleaved.labels, grouped.labels);
  assert.deepEqual(
    interleaved.crosswalk.entries.map((entry) => ({
      id: entry.id,
      sites: entry.sites.map(
        ({ source, positions, occurrenceCount, hasRepeatedOccurrences }) => ({
          source,
          positions,
          occurrenceCount,
          hasRepeatedOccurrences,
        }),
      ),
    })),
    grouped.crosswalk.entries.map((entry) => ({
      id: entry.id,
      sites: entry.sites.map(
        ({ source, positions, occurrenceCount, hasRepeatedOccurrences }) => ({
          source,
          positions,
          occurrenceCount,
          hasRepeatedOccurrences,
        }),
      ),
    })),
  );
});
