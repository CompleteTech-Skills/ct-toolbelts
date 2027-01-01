import assert from "node:assert/strict";
import test from "node:test";
import { collectAliasListingPairs } from "../packages/core/src/merge-alias-listing-pairs.ts";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  makeEvidenceLossStages,
  membershipByFixturePosition,
} from "../packages/core/src/merge-origin-evidence-loss.ts";

const repo = "github.com/example-org/checks";
const repeatedPosition = 5;

function fixture(withContent) {
  const skill = {
    repo,
    path: "skills/link-check",
    ...(withContent && { contentHash: "sha256:synthetic-link-check" }),
  };
  const beta = {
    ...skill,
    source: "beta",
    name: "Link-Check",
    listingUrl: "https://beta.example/items/42",
  };
  const sharedUrl = "https://gamma.example/link-check";
  return [
    {
      ...skill,
      source: "alpha",
      name: "link-check",
      listingUrl: "https://alpha.example/links",
    },
    beta,
    // Two sites share one address, and beta lists both spellings at its own address.
    { ...beta, source: "gamma", listingUrl: sharedUrl },
    { ...beta, listingUrl: sharedUrl },
    { ...beta, name: "link-check" },
    { ...beta },
    {
      repo,
      path: "legacy/link-check",
      source: "gamma",
      name: beta.name,
      listingUrl: "https://gamma.example/legacy",
      ...(withContent && { contentHash: "sha256:synthetic-legacy" }),
    },
  ].map((row, fixturePosition) => ({ ...row, fixturePosition }));
}

function distinct(rows, field) {
  return [...new Set(rows.map((row) => row[field]))].sort();
}

function expectedPairs(rows) {
  const pairs = [];
  for (const source of distinct(rows, "source")) {
    const site = rows.filter((row) => row.source === source);
    for (const listingUrl of distinct(site, "listingUrl")) {
      const count = site.filter((row) => row.listingUrl === listingUrl).length;
      pairs.push({ source, listingUrl, count });
    }
  }
  return pairs;
}

function checkCounts(groups, label) {
  const pairs = collectAliasListingPairs(groups);
  const provenance = collectAlternateNameProvenance(groups);
  assert.equal(pairs.length, groups.length, label);
  assert.equal(provenance.length, groups.length, label);

  for (const [index, group] of groups.entries()) {
    const { listings, ...identity } = group;
    const folder = listings.find((row) => row.path !== undefined);
    if (folder) {
      assert.deepEqual(group.origin, { repo, path: folder.path }, label);
    } else {
      assert.deepEqual(group.origin, listings[0].repo ? { repo } : null, label);
    }
    assert.deepEqual(group.foundOn, distinct(listings, "source"), label);
    const names = distinct(listings, "name").map((name) => {
      const rows = listings.filter((row) => row.name === name);
      return {
        name,
        isCanonical: name === group.name,
        sources: distinct(rows, "source"),
        listingCount: rows.length,
        listingUrls: distinct(rows, "listingUrl"),
        listingPairs: expectedPairs(rows),
      };
    });
    assert.deepEqual(pairs[index], { ...identity, names }, label);
    assert.deepEqual(
      provenance[index],
      {
        ...identity,
        names: names.map(({ listingPairs, ...spelling }) => spelling),
      },
      label,
    );
  }
  return pairs;
}

const together = [[0, 1, 2, 3, 4, 5], [6]];
const apart = [[0, 1, 2, 3, 4], [5], [6]];

function replay(input, withContent) {
  const stages = makeEvidenceLossStages(
    structuredClone(input),
    repeatedPosition,
  );
  const expected = {
    original: together,
    // Both folders have this spelling. Only a repo-less row can use the unique content match.
    "path lost": apart,
    "repository lost": withContent ? together : apart,
    restored: together,
  };
  assert.deepEqual(
    stages.map((stage) => stage.label),
    Object.keys(expected),
  );

  return stages.map(({ label, listings, changedPosition }) => {
    const rows = structuredClone(input);
    const repeat = rows.find((row) => row.fixturePosition === repeatedPosition);
    const lostPath = label === "path lost" || label === "repository lost";
    assert.equal(changedPosition, lostPath ? repeatedPosition : null, label);
    if (lostPath) delete repeat.path;
    if (label === "repository lost") delete repeat.repo;
    assert.deepEqual(listings, rows, label);

    const groups = mergeListings(listings);
    const pairs = checkCounts(groups, label);
    assert.deepEqual(
      membershipByFixturePosition(groups),
      expected[label],
      label,
    );
    const byPosition = (a, b) => a.fixturePosition - b.fixturePosition;
    assert.deepEqual(
      groups.flatMap((group) => group.listings).sort(byPosition),
      rows.sort(byPosition),
      label,
    );
    return { groups, pairs };
  });
}

for (const withContent of [true, false]) {
  test(`alias counts follow a repeated listing through evidence loss ${withContent ? "with" : "without"} matching content`, () => {
    const input = fixture(withContent);
    const forward = replay(input, withContent);
    const reversed = replay(input.toReversed(), withContent);
    assert.deepEqual(reversed, forward);
    assert.deepEqual(
      reversed.at(-1),
      forward[0],
      "restoration recovers all groups and counts",
    );
  });
}
