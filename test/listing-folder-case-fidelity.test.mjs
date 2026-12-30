import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_NAME = "shared-audit";
const SHARED_DESCRIPTION = "Review project files before release.";

const makeListing = (source, slug, overrides = {}) => ({
  source,
  name: SHARED_NAME,
  listingUrl: `https://${source}.example/${slug}`,
  description: SHARED_DESCRIPTION,
  scores: [{ label: "rank", value: 1 }],
  ...overrides,
});

function seededShuffle(items, seed) {
  const copy = [...items];
  let state = seed >>> 0;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const target = state % (index + 1);
    [copy[index], copy[target]] = [copy[target], copy[index]];
  }
  return copy;
}

function groupBySourceAndPath(results, source, path) {
  return results.find(
    (entry) =>
      entry.foundOn.includes(source) &&
      (entry.origin?.path ?? undefined) === path,
  );
}

function toSearchResult(listings, skipped = []) {
  const bySource = new Map();
  for (const item of listings) {
    const bucket = bySource.get(item.source) ?? [];
    bucket.push(item);
    bySource.set(item.source, bucket);
  }
  return {
    found: [...bySource.entries()].map(([source, results]) => ({
      source,
      results,
      more: false,
    })),
    skipped,
  };
}

test("checkListing preserves exact folder case and root path while omitting mixed-case repos", () => {
  const upperFolder = checkListing(
    makeListing("alpha", "audit-upper", {
      repo: "github.com/acme-org/toolkit",
      path: "skills/Audit",
    }),
  );
  const lowerFolder = checkListing(
    makeListing("beta", "audit-lower", {
      repo: "github.com/acme-org/toolkit",
      path: "skills/audit",
    }),
  );
  const rootSkill = checkListing(
    makeListing("root", "audit-root", {
      repo: "github.com/acme-org/toolkit",
      path: ".",
    }),
  );
  const mixedOwner = checkListing(
    makeListing("mixed-owner", "audit-mixed-owner", {
      repo: "github.com/Acme-Org/toolkit",
      path: "skills/Audit",
    }),
  );
  const mixedRepo = checkListing(
    makeListing("mixed-repo", "audit-mixed-repo", {
      repo: "github.com/acme-org/Toolkit",
      path: "skills/Audit",
    }),
  );

  assert.equal(upperFolder.repo, "github.com/acme-org/toolkit");
  assert.equal(upperFolder.path, "skills/Audit");
  assert.equal(lowerFolder.repo, "github.com/acme-org/toolkit");
  assert.equal(lowerFolder.path, "skills/audit");
  assert.equal(rootSkill.repo, "github.com/acme-org/toolkit");
  assert.equal(rootSkill.path, ".");

  // Connector validation rejects uppercase repo names instead of lowercasing them,
  // while keeping the exact folder spelling on the validated listing.
  assert.equal(Object.hasOwn(mixedOwner, "repo"), false);
  assert.equal(mixedOwner.path, "skills/Audit");
  assert.equal(Object.hasOwn(mixedRepo, "repo"), false);
  assert.equal(mixedRepo.path, "skills/Audit");

  // Combined search results keep the validated distinct-case folders separate and
  // do not merge repo-less listings onto them by name, description, or path alone.
  const combined = combineSearchResults(
    toSearchResult([
      upperFolder,
      lowerFolder,
      rootSkill,
      mixedOwner,
      mixedRepo,
    ]),
  );
  assert.equal(combined.results.length, 5);
  assert.deepEqual(
    combined.results.map((entry) => [entry.foundOn, entry.origin]),
    [
      [
        ["alpha"],
        { repo: "github.com/acme-org/toolkit", path: "skills/Audit" },
      ],
      [["beta"], { repo: "github.com/acme-org/toolkit", path: "skills/audit" }],
      [["mixed-owner"], null],
      [["mixed-repo"], null],
      [["root"], { repo: "github.com/acme-org/toolkit", path: "." }],
    ],
  );
});

test("mergeListings converges owner/repo case while keeping distinct-case folders and root separate", () => {
  const listings = [
    // Three sources reporting the same precise folder with differing owner/repo case.
    makeListing("alpha", "audit-upper", {
      repo: "github.com/Acme-Org/Toolkit",
      path: "skills/Audit",
    }),
    makeListing("beta", "audit-upper", {
      repo: "github.com/acme-org/Toolkit",
      path: "skills/Audit",
    }),
    makeListing("gamma", "audit-upper", {
      repo: "github.com/acme-org/toolkit",
      path: "skills/Audit",
    }),
    // A single source listing both folders that differ only by case.
    makeListing("dual", "audit-upper", {
      repo: "github.com/ACME-ORG/toolkit",
      path: "skills/Audit",
    }),
    makeListing("dual", "audit-lower", {
      repo: "github.com/acme-org/TOOLKIT",
      path: "skills/audit",
    }),
    // A root skill sharing the exact same display name and description as a control.
    makeListing("root-site", "audit-root", {
      repo: "github.com/Acme-Org/TOOLKIT",
      path: ".",
    }),
    // A listing with repo evidence only and no path or refAndPath to choose a folder.
    makeListing("ambiguous", "audit-no-path", {
      repo: "github.com/ACME-ORG/TOOLKIT",
    }),
  ];

  const merged = mergeListings(listings);
  assert.equal(merged.length, 4);

  const upperGroup = groupBySourceAndPath(merged, "alpha", "skills/Audit");
  const lowerGroup = groupBySourceAndPath(merged, "dual", "skills/audit");
  const rootGroup = groupBySourceAndPath(merged, "root-site", ".");
  const ambiguousGroup = groupBySourceAndPath(merged, "ambiguous", undefined);

  assert.ok(upperGroup);
  assert.ok(lowerGroup);
  assert.ok(rootGroup);
  assert.ok(ambiguousGroup);

  assert.deepEqual(upperGroup.origin, {
    repo: "github.com/acme-org/toolkit",
    path: "skills/Audit",
  });
  assert.deepEqual(upperGroup.foundOn, ["alpha", "beta", "dual", "gamma"]);
  assert.equal(upperGroup.listings.length, 4);
  assert.deepEqual(
    upperGroup.listings.map((item) => [
      item.source,
      item.repo,
      item.path,
      item.listingUrl,
    ]),
    [
      [
        "alpha",
        "github.com/Acme-Org/Toolkit",
        "skills/Audit",
        "https://alpha.example/audit-upper",
      ],
      [
        "beta",
        "github.com/acme-org/Toolkit",
        "skills/Audit",
        "https://beta.example/audit-upper",
      ],
      [
        "dual",
        "github.com/ACME-ORG/toolkit",
        "skills/Audit",
        "https://dual.example/audit-upper",
      ],
      [
        "gamma",
        "github.com/acme-org/toolkit",
        "skills/Audit",
        "https://gamma.example/audit-upper",
      ],
    ],
  );

  assert.deepEqual(lowerGroup.origin, {
    repo: "github.com/acme-org/toolkit",
    path: "skills/audit",
  });
  assert.deepEqual(lowerGroup.foundOn, ["dual"]);
  assert.deepEqual(lowerGroup.listings, [
    makeListing("dual", "audit-lower", {
      repo: "github.com/acme-org/TOOLKIT",
      path: "skills/audit",
    }),
  ]);

  assert.deepEqual(rootGroup.origin, {
    repo: "github.com/acme-org/toolkit",
    path: ".",
  });
  assert.deepEqual(rootGroup.foundOn, ["root-site"]);
  assert.deepEqual(rootGroup.listings, [
    makeListing("root-site", "audit-root", {
      repo: "github.com/Acme-Org/TOOLKIT",
      path: ".",
    }),
  ]);

  assert.deepEqual(ambiguousGroup.origin, {
    repo: "github.com/acme-org/toolkit",
  });
  assert.deepEqual(ambiguousGroup.foundOn, ["ambiguous"]);
  assert.deepEqual(ambiguousGroup.listings, [
    makeListing("ambiguous", "audit-no-path", {
      repo: "github.com/ACME-ORG/TOOLKIT",
    }),
  ]);

  // All four identities are distinct even when display names and descriptions agree.
  const ids = merged.map((entry) => entry.id);
  assert.equal(new Set(ids).size, 4);
  for (const entry of merged) {
    assert.equal(entry.name, SHARED_NAME);
    for (const original of entry.listings) {
      assert.equal(original.description, SHARED_DESCRIPTION);
    }
  }
});

test("combined search results preserve attribution and stable IDs under shuffled inputs", () => {
  const canonical = [
    makeListing("alpha", "audit-upper", {
      repo: "github.com/Acme-Org/Toolkit",
      path: "skills/Audit",
    }),
    makeListing("beta", "audit-upper", {
      repo: "github.com/acme-org/Toolkit",
      path: "skills/Audit",
    }),
    makeListing("gamma", "audit-upper", {
      repo: "github.com/acme-org/toolkit",
      path: "skills/Audit",
    }),
    makeListing("dual", "audit-upper", {
      repo: "github.com/ACME-ORG/toolkit",
      path: "skills/Audit",
    }),
    makeListing("dual", "audit-lower", {
      repo: "github.com/acme-org/TOOLKIT",
      path: "skills/audit",
    }),
    makeListing("root-site", "audit-root", {
      repo: "github.com/Acme-Org/TOOLKIT",
      path: ".",
    }),
    makeListing("ambiguous", "audit-no-path", {
      repo: "github.com/ACME-ORG/TOOLKIT",
    }),
  ];

  const baseline = combineSearchResults(toSearchResult(canonical));
  assert.equal(baseline.results.length, 4);
  assert.deepEqual(baseline.moreSources, []);
  assert.deepEqual(baseline.skipped, []);

  // Verify the exact same output and IDs across reversed and deterministically shuffled orders.
  const permutations = [
    [...canonical].reverse(),
    seededShuffle(canonical, 1),
    seededShuffle(canonical, 42),
    seededShuffle(canonical, 2026),
  ];
  for (const order of permutations) {
    assert.deepEqual(combineSearchResults(toSearchResult(order)), baseline);
    assert.deepEqual(mergeListings(order), baseline.results);
  }
});
