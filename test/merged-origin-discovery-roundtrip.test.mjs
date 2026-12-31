import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import {
  listingOriginSourceKey,
  listingOriginToSourceLookup,
} from "../packages/core/src/listing-origin-to-source-lookup.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/original-skills";
const HASH = "sha256:identical-folder-content";
const COMMIT = "a".repeat(40);

function listing(source, listingUrl, name, path, overrides = {}) {
  return {
    source,
    listingUrl,
    name,
    ...(path === undefined ? {} : { repo: REPO, path }),
    ...overrides,
  };
}

function batch(results, more = false) {
  return {
    found: [{ source: "catalog", results, more }],
    skipped: [],
  };
}

function project(merged) {
  const discovery = mergeOriginToBeltDiscovery(merged, COMMIT);
  assert.equal(discovery.status, "converted");
  return discovery.item;
}

function reverse(merged) {
  return listingOriginToSourceLookup(merged);
}

test("cross-page discovery round trip keeps exact folders and their listing contributors", () => {
  const sharedUrl = "https://catalog.example/search/same";
  const firstFolder = [
    listing("catalog", sharedUrl, "same", "skills/one", {
      contentHash: HASH,
    }),
    listing("catalog", sharedUrl, "alias-one", "skills/one"),
    listing("catalog", sharedUrl, "same", undefined, {
      contentHash: HASH,
    }),
  ];
  const secondFolder = [
    listing("catalog", sharedUrl, "same", "skills/two", {
      contentHash: HASH,
    }),
  ];

  const accumulator = new CrossPageListings();
  const first = accumulator.add(batch(firstFolder));
  assert.equal(first.results.length, 1);
  const firstProjection = project(first.results[0]);
  assert.equal(firstProjection.repo, REPO);
  assert.equal(firstProjection.path, "skills/one");
  assert.equal(firstProjection.name, "alias-one");
  const firstLookup = reverse(first.results);
  const firstEntry = firstLookup.get(
    listingOriginSourceKey("catalog", sharedUrl),
  );
  assert.ok(firstEntry);
  assert.equal(firstEntry.candidates.length, 1);
  assert.equal(firstEntry.candidates[0].origin.status, "resolved");
  assert.equal(firstEntry.candidates[0].origin.repo, REPO);
  assert.equal(firstEntry.candidates[0].origin.path, "skills/one");

  const allPages = accumulator.add(batch([...firstFolder, ...secondFolder]));
  assert.equal(allPages.results.length, 3);
  const resolvedGroups = allPages.results.filter(
    (group) => group.origin?.path !== undefined,
  );
  const unresolvedHidden = allPages.results.find(
    (group) =>
      group.listings.length === 1 && group.listings[0].path === undefined,
  );
  assert.ok(unresolvedHidden);
  assert.deepEqual(mergeOriginToBeltDiscovery(unresolvedHidden, COMMIT), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });
  const projected = resolvedGroups
    .map(project)
    .sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(
    projected.map(({ repo, path }) => ({ repo, path })),
    [
      { repo: REPO, path: "skills/one" },
      { repo: REPO, path: "skills/two" },
    ],
  );

  // Same-site URL contributes to both exact folders and reverse lookup retains
  // both candidates without conflating their original repository coordinates.
  const fullLookup = reverse(allPages.results);
  const fullEntry = fullLookup.get(
    listingOriginSourceKey("catalog", sharedUrl),
  );
  assert.ok(fullEntry);
  assert.equal(fullEntry.candidates.length, 3);
  assert.deepEqual(
    fullEntry.candidates
      .map(({ origin }) => ({
        status: origin.status,
        ...(origin.status === "resolved"
          ? { repo: origin.repo, path: origin.path }
          : { reason: origin.reason }),
      }))
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
    [
      { status: "resolved", repo: REPO, path: "skills/one" },
      { status: "resolved", repo: REPO, path: "skills/two" },
      { status: "unresolved", reason: "no-original-repository" },
    ],
  );

  // A single merge of the same ordered pages has the same discovery and reverse
  // projections as the cross-page accumulator.
  const singlePass = mergeListings([...firstFolder, ...secondFolder]);
  assert.deepEqual(singlePass, allPages.results);
  assert.deepEqual(
    singlePass.filter((group) => group.origin?.path !== undefined).map(project),
    resolvedGroups.map(project),
  );
  assert.deepEqual([...reverse(singlePass)], [...fullLookup]);

  // Removing the competing folder makes the hidden hash contributor uniquely
  // attributable again, while preserving the explicit original repository.
  const withoutAmbiguousContributor = accumulator.add(batch(firstFolder));
  assert.equal(withoutAmbiguousContributor.results.length, 1);
  const restored = withoutAmbiguousContributor.results[0];
  assert.equal(project(restored).repo, REPO);
  assert.equal(project(restored).path, "skills/one");
  assert.ok(restored.listings.some((item) => item.path === undefined));
  assert.deepEqual(
    reverse(withoutAmbiguousContributor.results)
      .get(listingOriginSourceKey("catalog", sharedUrl))
      .candidates.map(({ origin }) => origin.path),
    ["skills/one"],
  );
});
