import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/synthetic-skills";
const OTHER_REPO = "github.com/another-org/synthetic-skills";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    ...overrides,
  };
}

function permutations(items) {
  if (items.length < 2) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
      (rest) => [item, ...rest],
    ),
  );
}

function retainedFields(group) {
  return group.listings.map(
    ({ source, name, listingUrl, repo, path, refAndPath, contentHash }) => ({
      source,
      name,
      listingUrl,
      ...(repo === undefined ? {} : { repo }),
      ...(path === undefined ? {} : { path }),
      ...(refAndPath === undefined ? {} : { refAndPath }),
      ...(contentHash === undefined ? {} : { contentHash }),
    }),
  );
}

const unresolved = listing("ref-site", "shared", {
  repo: REPO,
  refAndPath: "release/skills/shared",
});
const candidateA = listing("path-a", "shared", {
  repo: REPO,
  path: "skills/shared",
});
const candidateB = listing("path-b", "shared", {
  repo: REPO,
  path: "shared",
});
const contentOnly = listing("content-site", "shared", {
  contentHash: "sha256:content-only-evidence",
});
const namesake = listing("namesake-site", "shared", {
  repo: OTHER_REPO,
  path: "skills/shared",
});
const laterExplicitA = listing("path-a", "shared", {
  listingUrl: "https://path-a.example/second-listing/shared",
  repo: REPO,
  path: "skills/shared",
});

function assertFixtureListings(group, expected) {
  assert.deepEqual(
    retainedFields(group),
    [...expected].sort(
      (left, right) =>
        left.source.localeCompare(right.source) ||
        left.listingUrl.localeCompare(right.listingUrl),
    ),
  );
  assert.deepEqual(
    group.foundOn,
    [...new Set(expected.map(({ source }) => source))].sort(),
  );
}

test("slash ref resolves to the only concrete path in every listing order", () => {
  const fixtures = [unresolved, candidateA, contentOnly, namesake];
  for (const input of permutations(fixtures)) {
    const merged = mergeListings(input);
    assert.equal(merged.length, 3);

    const resolved = merged.find(
      ({ origin }) => origin?.repo === REPO && origin.path === "skills/shared",
    );
    assert.ok(resolved);
    assertFixtureListings(resolved, [unresolved, candidateA]);

    const content = merged.find(({ foundOn }) =>
      foundOn.includes("content-site"),
    );
    assert.ok(content);
    assert.equal(content.origin, null);
    assertFixtureListings(content, [contentOnly]);

    const other = merged.find(({ origin }) => origin?.repo === OTHER_REPO);
    assert.ok(other);
    assert.deepEqual(other.origin, { repo: OTHER_REPO, path: "skills/shared" });
    assertFixtureListings(other, [namesake]);
  }
});

test("two possible path splits stay ambiguous with a later explicit path in every order", () => {
  const fixtures = [
    unresolved,
    candidateA,
    candidateB,
    contentOnly,
    namesake,
    laterExplicitA,
  ];
  for (const input of permutations(fixtures)) {
    const merged = mergeListings(input);
    assert.equal(merged.length, 5);

    const ambiguous = merged.find(({ listings }) =>
      listings.some(({ source }) => source === "ref-site"),
    );
    assert.ok(ambiguous);
    assert.deepEqual(ambiguous.origin, { repo: REPO });
    assertFixtureListings(ambiguous, [unresolved]);

    const firstPath = merged.find(
      ({ origin }) => origin?.repo === REPO && origin.path === "skills/shared",
    );
    assert.ok(firstPath);
    assertFixtureListings(firstPath, [candidateA, laterExplicitA]);

    const secondPath = merged.find(
      ({ origin }) => origin?.repo === REPO && origin.path === "shared",
    );
    assert.ok(secondPath);
    assertFixtureListings(secondPath, [candidateB]);

    const content = merged.find(({ foundOn }) =>
      foundOn.includes("content-site"),
    );
    assert.ok(content);
    assert.equal(content.origin, null);
    assertFixtureListings(content, [contentOnly]);

    const other = merged.find(({ origin }) => origin?.repo === OTHER_REPO);
    assert.ok(other);
    assertFixtureListings(other, [namesake]);
  }
});
