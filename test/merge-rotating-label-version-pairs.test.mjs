import assert from "node:assert/strict";
import test from "node:test";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { explainMergeLabelVersionCorrelation } from "../packages/core/src/merge-label-version-correlation.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const repo = "github.com/example/skills";
const target = "skills/check";
const namesake = "examples/check";
const shared = "https://catalog.example/check";
const mirror = "https://mirror.example/check";

function row(source, listingUrl, name, sourceVersion, path = target) {
  return Object.freeze({
    repo,
    path,
    source,
    listingUrl,
    name,
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
  });
}

function rotation(alpha, beta, gamma) {
  return [
    row("alpha", shared, alpha, "1.0.0"),
    row("beta", shared, beta, "2.0.0"),
    row("gamma", mirror, gamma, "3.0.0"),
    row("gamma", mirror, gamma),
    row("delta", shared, "review", "9.0.0", namesake),
  ];
}

function distinct(rows, field) {
  return [...new Set(rows.map((row) => row[field]))].sort();
}

function checkEvidence(rows) {
  const merged = mergeListings(rows);
  const provenance = collectAlternateNameProvenance(merged);
  const correlation = explainMergeLabelVersionCorrelation(rows, merged);
  assert.equal(merged.length, 2);
  assert.notEqual(merged[0].id, merged[1].id);
  assert.equal(provenance.length, 2);
  assert.equal(correlation.length, 2);

  for (const path of [target, namesake]) {
    const originals = rows.filter((row) => row.path === path);
    const index = merged.findIndex((group) => group.origin?.path === path);
    assert.notEqual(index, -1, path);
    const { id, name, origin, foundOn, listings } = merged[index];
    const { witnesses, ...header } = correlation[index];
    assert.deepEqual(origin, { repo, path });
    assert.deepEqual(foundOn, distinct(originals, "source"));
    assert.deepEqual(header, { id, primaryName: name, origin, foundOn });

    // A URL, even together with its source and name, can identify several rows.
    assert.equal(listings.length, originals.length);
    assert.equal(name, listings[0].name);
    assert.equal(witnesses.length, originals.length);
    for (const original of originals) {
      const position = listings.indexOf(original);
      assert.notEqual(position, -1);
      const witness = witnesses[position];
      assert.equal(witness.listing, original);
      assert.deepEqual(witness, {
        listing: original,
        source: original.source,
        listingUrl: original.listingUrl,
        name: original.name,
        sourceVersion: original.sourceVersion ?? null,
        connectedThrough: [],
        evidence: originals
          .filter((other) => other !== original)
          .map((other) => other.listingUrl)
          .sort()
          .map((listingUrl) => ({ listingUrl, kind: "repository-folder" })),
      });
    }

    assert.deepEqual(provenance[index], {
      id,
      name,
      origin,
      foundOn,
      names: distinct(originals, "name").map((label) => {
        const matches = originals.filter((row) => row.name === label);
        return {
          name: label,
          isCanonical: label === name,
          sources: distinct(matches, "source"),
          listingUrls: distinct(matches, "listingUrl"),
          listingCount: matches.length,
        };
      }),
    });
  }
  return { merged, provenance, correlation };
}

function checkBothOrders(rows) {
  const forward = checkEvidence(rows);
  assert.deepEqual(checkEvidence(rows.toReversed()), forward);
  return forward.correlation.find((group) => group.origin.path === target)
    .witnesses;
}

function reviewVersions(witnesses) {
  return distinct(
    witnesses.filter((witness) => witness.name === "review"),
    "sourceVersion",
  );
}

test("three sites rotate labels while each keeps its own versions and addresses", () => {
  const rounds = [
    rotation("review", "audit", "check"),
    rotation("check", "review", "audit"),
    rotation("audit", "check", "review"),
  ].map(checkBothOrders);

  for (const witnesses of rounds) {
    assert.deepEqual(distinct(witnesses, "name"), ["audit", "check", "review"]);
    assert.deepEqual(distinct(witnesses, "sourceVersion"), [
      "1.0.0",
      "2.0.0",
      "3.0.0",
      null,
    ]);
  }
  assert.deepEqual(rounds.map(reviewVersions), [
    ["1.0.0"],
    ["2.0.0"],
    ["3.0.0", null],
  ]);
});

test("losing beta removes the last review at 2.0.0 even though both values survive", () => {
  const rows = [
    ...rotation("check", "review", "audit"),
    row("alpha", mirror, "review", "1.0.0"),
    row("gamma", mirror, "check", "2.0.0"),
  ];
  const before = checkBothOrders(rows);
  const after = checkBothOrders(rows.filter((row) => row.source !== "beta"));

  assert.deepEqual(distinct(after, "source"), ["alpha", "gamma"]);
  assert.deepEqual(distinct(after, "name"), distinct(before, "name"));
  assert.deepEqual(
    distinct(after, "sourceVersion"),
    distinct(before, "sourceVersion"),
  );
  assert.deepEqual(reviewVersions(before), ["1.0.0", "2.0.0"]);
  assert.deepEqual(reviewVersions(after), ["1.0.0"]);
});
