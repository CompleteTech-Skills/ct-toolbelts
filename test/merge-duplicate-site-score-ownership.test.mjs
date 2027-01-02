import assert from "node:assert/strict";
import test from "node:test";
import {
  listingOriginSourceKey,
  listingOriginToSourceLookup,
} from "../packages/core/src/listing-origin-to-source-lookup.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/skills";
const TARGET = "skills/target";
const SIBLING = "skills/sibling";
const COMMIT = "a".repeat(40);

function listing(source, listingUrl, path, score) {
  return {
    source,
    listingUrl,
    name: "same-name",
    repo: REPO,
    path,
    scores: [{ label: "relevance", value: score }],
  };
}

const targetListings = [
  listing("alpha", "https://alpha.example/target-low", TARGET, 41),
  listing("alpha", "https://alpha.example/target-high", TARGET, 97),
  listing("beta", "https://beta.example/target", TARGET, 68),
];
const siblingListing = listing(
  "gamma",
  "https://gamma.example/sibling",
  SIBLING,
  97,
);

function assertCurrentState(current, path, expectedScores, expectedSites) {
  const merged = mergeListings(current);
  const lookup = listingOriginToSourceLookup(merged);
  const group = merged.find((candidate) => candidate.origin?.path === path);
  assert.ok(group, `merged result exists for ${path}`);
  assert.deepEqual(group.foundOn, expectedSites);
  assert.equal(new Set(group.foundOn).size, group.foundOn.length);

  const expectedByUrl = new Map(
    current
      .filter((item) => item.path === path)
      .map((item) => [item.listingUrl, item.scores[0].value]),
  );
  assert.deepEqual(
    group.listings
      .filter((item) => item.scores.length > 0)
      .map((item) => item.scores[0].value)
      .sort((a, b) => a - b),
    expectedScores,
  );

  for (const item of group.listings) {
    const entry = lookup.get(
      listingOriginSourceKey(item.source, item.listingUrl),
    );
    assert.ok(entry, `source lookup contains ${item.listingUrl}`);
    const candidate = entry.candidates.find(({ id }) => id === group.id);
    assert.ok(candidate, `source lookup resolves ${item.listingUrl} to group`);
    if (item.path === path) {
      assert.equal(expectedByUrl.get(item.listingUrl), item.scores[0].value);
      assert.equal(candidate.origin.path, path);
    }
  }

  const discovery = mergeOriginToBeltDiscovery(group, COMMIT);
  assert.equal(discovery.status, "converted");
  assert.deepEqual(discovery.item.found_on, expectedSites);
  return { group, lookup };
}

test("withdrawn duplicate site scores stay with their current listing and folder", () => {
  for (const reverseArrival of [false, true]) {
    const arrival = reverseArrival
      ? [...targetListings, siblingListing].reverse()
      : [...targetListings, siblingListing];
    let current = [...arrival];

    assertCurrentState(current, TARGET, [41, 68, 97], ["alpha", "beta"]);
    assertCurrentState(current, SIBLING, [97], ["gamma"]);

    for (const withdrawn of [targetListings[1], targetListings[2]]) {
      current = current.filter(
        (item) => item.listingUrl !== withdrawn.listingUrl,
      );
      const remainingTargetScores = targetListings
        .filter(
          (item) =>
            item.path === TARGET &&
            current.some((live) => live.listingUrl === item.listingUrl),
        )
        .map((item) => item.scores[0].value)
        .sort((a, b) => a - b);
      assertCurrentState(
        current,
        TARGET,
        remainingTargetScores,
        remainingTargetScores.includes(41)
          ? ["alpha", "beta"].filter((source) =>
              current.some(
                (item) => item.path === TARGET && item.source === source,
              ),
            )
          : ["beta"],
      );

      const { group: sibling, lookup } = assertCurrentState(
        current,
        SIBLING,
        [97],
        ["gamma"],
      );
      assert.deepEqual(
        sibling.listings.flatMap((item) =>
          item.scores.map(({ value }) => value),
        ),
        [97],
        "the withdrawn target score is not evidence for its namesake sibling",
      );
      assert.equal(
        lookup.get(
          listingOriginSourceKey(withdrawn.source, withdrawn.listingUrl),
        ),
        undefined,
      );
    }
  }
});
