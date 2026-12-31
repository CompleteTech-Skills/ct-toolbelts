import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const REPO = "github.com/example-org/synthetic-skills";
const COMMITS = {
  combinedRef: "a".repeat(40),
  explicitPath: "b".repeat(40),
  root: "c".repeat(40),
  siblingOne: "d".repeat(40),
  siblingTwo: "e".repeat(40),
};

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    ...overrides,
  };
}

function portableEntry(merged, commit) {
  const converted = mergeOriginToBeltDiscovery(merged, commit);
  assert.equal(converted.status, "converted");
  const belt = {
    format_version: 1,
    name: "origin-audit",
    version: "1.0.0",
    items: [converted.item],
  };
  const parsed = readBelt(JSON.stringify(belt), "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.belt.items[0], converted.item);
  return parsed.belt.items[0];
}

test("carries combined ref, explicit path, and content-only evidence into one belt skill", () => {
  const merged = mergeListings([
    listing("catalog-ref", "review", {
      repo: REPO,
      refAndPath: "release-2026/skills/review",
      contentHash: "sha256:review-content",
    }),
    listing("catalog-path", "review", {
      repo: REPO,
      path: "skills/review",
      contentHash: "sha256:review-content",
    }),
    listing("catalog-content", "review", {
      contentHash: "sha256:review-content",
    }),
  ]);

  assert.equal(merged.length, 1);
  const item = portableEntry(merged[0], COMMITS.combinedRef);
  assert.deepEqual(item, {
    kind: "skill",
    name: "review",
    repo: REPO,
    path: "skills/review",
    commit: COMMITS.combinedRef,
    found_on: ["catalog-content", "catalog-path", "catalog-ref"],
  });
  assert.deepEqual(
    merged[0].listings.map(({ source, repo, path, refAndPath }) => ({
      source,
      ...(repo === undefined ? {} : { repo }),
      ...(path === undefined ? {} : { path }),
      ...(refAndPath === undefined ? {} : { refAndPath }),
    })),
    [
      { source: "catalog-content" },
      { source: "catalog-path", repo: REPO, path: "skills/review" },
      {
        source: "catalog-ref",
        repo: REPO,
        refAndPath: "release-2026/skills/review",
      },
    ],
  );
});

test("keeps sibling folders with one skill name as separate portable entries", () => {
  const merged = mergeListings([
    listing("folder-one", "shared", {
      repo: REPO,
      path: "skills/one/shared",
      contentHash: "sha256:sibling-one",
    }),
    listing("folder-two", "shared", {
      repo: REPO,
      path: "skills/two/shared",
      contentHash: "sha256:sibling-two",
    }),
  ]);

  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged
      .map((entry, index) =>
        portableEntry(
          entry,
          index === 0 ? COMMITS.siblingOne : COMMITS.siblingTwo,
        ),
      )
      .map(({ repo, path, commit, found_on }) => ({
        repo,
        path,
        commit,
        found_on,
      }))
      .sort((left, right) => left.path.localeCompare(right.path)),
    [
      {
        repo: REPO,
        path: "skills/one/shared",
        commit: COMMITS.siblingOne,
        found_on: ["folder-one"],
      },
      {
        repo: REPO,
        path: "skills/two/shared",
        commit: COMMITS.siblingTwo,
        found_on: ["folder-two"],
      },
    ],
  );
});

test("preserves the repository root path in a portable skill entry", () => {
  const [merged] = mergeListings([
    listing("root-catalog", "root-skill", {
      repo: REPO,
      path: ".",
    }),
  ]);

  assert.deepEqual(portableEntry(merged, COMMITS.root), {
    kind: "skill",
    name: "root-skill",
    repo: REPO,
    path: ".",
    commit: COMMITS.root,
    found_on: ["root-catalog"],
  });
});

test("leaves ambiguous combined refs and content matches unresolved", () => {
  const listings = [
    listing("folder-one", "shared", {
      repo: REPO,
      path: "skills/one/shared",
      contentHash: "sha256:same-content",
    }),
    listing("folder-two", "shared", {
      repo: REPO,
      path: "skills/two/shared",
      contentHash: "sha256:same-content",
    }),
    listing("combined-ref", "shared", {
      repo: REPO,
      refAndPath: "release/skills/shared",
    }),
    listing("content-only", "shared", {
      contentHash: "sha256:same-content",
    }),
  ];
  const merged = mergeListings(listings);

  assert.equal(merged.length, 4);
  const unresolved = merged.filter(
    ({ origin }) => origin === null || origin.path === undefined,
  );
  assert.equal(unresolved.length, 2);
  assert.deepEqual(
    unresolved.map((entry) => mergeOriginToBeltDiscovery(entry, COMMITS.root)),
    [
      {
        status: "unresolved",
        reason: "unresolved-branch-path",
        foundOn: ["combined-ref"],
      },
      {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["content-only"],
      },
    ],
  );
});
