import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  makeEvidenceLossStages,
  membershipByFixturePosition,
} from "../packages/core/src/merge-origin-evidence-loss.ts";

const REPO = "github.com/example-org/guides";
const SHARED_HASH = "sha256:synthetic-identical-content";
const listings = [
  {
    fixturePosition: 0,
    source: "site-a",
    name: "guide",
    listingUrl: "https://site-a.example/guide",
    repo: REPO,
    path: "skills/guide",
    contentHash: SHARED_HASH,
  },
  {
    fixturePosition: 1,
    source: "site-b",
    name: "guide",
    listingUrl: "https://site-b.example/guide",
    repo: REPO,
    path: "skills/guide",
    contentHash: SHARED_HASH,
  },
  {
    fixturePosition: 2,
    source: "site-c",
    name: "guide",
    listingUrl: "https://site-c.example/guide",
    repo: REPO,
    path: "skills/guide",
    contentHash: SHARED_HASH,
  },
  {
    fixturePosition: 3,
    source: "second-folder",
    name: "guide",
    listingUrl: "https://second-folder.example/guide",
    repo: REPO,
    path: "templates/guide",
    contentHash: SHARED_HASH,
  },
  {
    fixturePosition: 4,
    source: "pathless-mirror",
    name: "guide",
    listingUrl: "https://mirror.example/guide",
    contentHash: SHARED_HASH,
  },
  {
    fixturePosition: 5,
    source: "unrelated-namesake",
    name: "guide",
    listingUrl: "https://unrelated.example/guide",
    repo: "github.com/example-org/other-guides",
    path: "skills/guide",
    contentHash: "sha256:unrelated-content",
  },
];

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (rest) => [value, ...rest],
    ),
  );
}

function orderWithTargetPermutation(targetOrder) {
  const positions = [...targetOrder, 3, 4, 5];
  return positions.map((position) => listings[position]);
}

test("single-listing repository evidence loss is replayable from fresh merges", () => {
  for (const targetOrder of permutations([0, 1, 2])) {
    const ordered = orderWithTargetPermutation(targetOrder);
    for (const changedPosition of [0, 1, 2]) {
      const stages = makeEvidenceLossStages(ordered, changedPosition);
      const memberships = stages.map((stage) =>
        membershipByFixturePosition(mergeListings(stage.listings)),
      );

      // The other two site records keep the original group intact while one
      // listing loses its path; losing its repo then isolates that listing.
      const unchangedPair = [0, 1, 2].filter(
        (position) => position !== changedPosition,
      );
      assert.ok(
        memberships[1].some(
          (group) =>
            group.length === 2 &&
            unchangedPair.every((position) => group.includes(position)),
        ),
        `${targetOrder}/${changedPosition}: remaining site pair stays merged`,
      );
      assert.ok(
        memberships[2].some(
          (group) => group.length === 1 && group[0] === changedPosition,
        ),
        `${targetOrder}/${changedPosition}: repository loss leaves no unique match`,
      );
      assert.deepEqual(
        memberships[3],
        memberships[0],
        `${targetOrder}/${changedPosition}: restoration recovers original groups`,
      );

      const initialGroups = mergeListings(stages[0].listings);
      const mirror = initialGroups.find((group) =>
        group.listings.some((item) => item.fixturePosition === 4),
      );
      assert.ok(mirror);
      assert.deepEqual(
        mirror.listings.map((item) => item.fixturePosition),
        [4],
      );
      assert.equal(
        mirror.origin,
        null,
        "ambiguous content leaves mirror unattributed",
      );
      assert.ok(
        initialGroups.some((group) =>
          group.listings.some((item) => item.fixturePosition === 5),
        ),
        "unrelated same-name listing remains represented independently",
      );
    }
  }
});
