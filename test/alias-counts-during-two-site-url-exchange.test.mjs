import assert from "node:assert/strict";
import test from "node:test";
import { collectAliasListingPairs } from "../packages/core/src/merge-alias-listing-pairs.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";

const repo = "github.com/example-org/skills";
const shared = "skills/check-links";
const sibling = "skills/check-links-legacy";

function listings(alphaName, betaName) {
  const alpha = {
    repo,
    path: shared,
    source: "alpha",
    name: alphaName,
    listingUrl: "https://alpha.example/items/10",
  };
  return [
    alpha,
    {
      repo,
      path: shared,
      source: "beta",
      name: betaName,
      listingUrl: "https://beta.example/catalog/20",
    },
    { ...alpha },
    { ...alpha, listingUrl: "https://alpha.example/items/11" },
    {
      repo,
      path: sibling,
      source: "beta",
      name: "link-check",
      listingUrl: "https://beta.example/catalog/21",
    },
  ];
}

function distinct(rows, field) {
  return [...new Set(rows.map((row) => row[field]))].sort();
}

function expectedNames(rows, primary) {
  return distinct(rows, "name").map((name) => {
    const matches = rows.filter((row) => row.name === name);
    const sources = distinct(matches, "source");
    const listingPairs = sources.flatMap((source) => {
      const site = matches.filter((row) => row.source === source);
      return distinct(site, "listingUrl").map((listingUrl) => ({
        source,
        listingUrl,
        count: site.filter((row) => row.listingUrl === listingUrl).length,
      }));
    });
    return {
      name,
      isCanonical: name === primary,
      sources,
      listingCount: matches.length,
      listingUrls: distinct(matches, "listingUrl"),
      listingPairs,
    };
  });
}

function checkSnapshot(rows) {
  const merged = mergeListings(structuredClone(rows));
  const aliases = collectAliasListingPairs(merged);
  assert.equal(merged.length, 2);
  assert.notEqual(merged[0].id, merged[1].id);
  assert.equal(aliases.length, 2);

  for (const path of [shared, sibling]) {
    const group = merged.find((item) => item.origin?.path === path);
    assert.ok(group, path);
    const original = rows.filter(
      (row) => row.repo === repo && row.path === path,
    );
    const foundOn = distinct(original, "source");
    assert.deepEqual(group.origin, { repo, path });
    assert.deepEqual(group.foundOn, foundOn);
    assert.ok(original.some((row) => row.name === group.name));
    assert.deepEqual(
      aliases.find((entry) => entry.id === group.id),
      {
        id: group.id,
        name: group.name,
        origin: { repo, path },
        foundOn,
        names: expectedNames(original, group.name),
      },
    );
  }
  return merged;
}

function singleFolder(source) {
  return {
    paths: [{ path: shared, sources: [source] }],
    sourcesWithoutPath: [],
    sourcesWithMultipleFolders: [],
    disagreeingSources: [],
    disagrees: false,
  };
}

for (const order of ["original", "reversed"]) {
  test(`listing URLs and counts stay with each site when aliases swap (${order} order)`, () => {
    const before = listings("link-check", "linkcheck");
    const after = listings("linkcheck", "link-check");
    if (order === "reversed") {
      before.reverse();
      after.reverse();
    }
    const previous = checkSnapshot(before);
    const refreshed = checkSnapshot(after);
    const report = compareSourcePathsAcrossSnapshots(previous, refreshed);

    // Only beta lists the sibling. After the swap it uses link-check for both folders.
    assert.deepEqual(report.comparisons, [
      {
        repo,
        name: "link-check",
        previous: {
          paths: [
            { path: shared, sources: ["alpha"] },
            { path: sibling, sources: ["beta"] },
          ],
          sourcesWithoutPath: [],
          sourcesWithMultipleFolders: [],
          disagreeingSources: ["alpha", "beta"],
          disagrees: true,
        },
        refreshed: {
          paths: [
            { path: shared, sources: ["beta"] },
            { path: sibling, sources: ["beta"] },
          ],
          sourcesWithoutPath: [],
          sourcesWithMultipleFolders: ["beta"],
          disagreeingSources: ["beta"],
          disagrees: true,
        },
        suppliedPreviouslyMissingFolder: [],
      },
      {
        repo,
        name: "linkcheck",
        previous: singleFolder("beta"),
        refreshed: singleFolder("alpha"),
        suppliedPreviouslyMissingFolder: [],
      },
    ]);
  });
}
