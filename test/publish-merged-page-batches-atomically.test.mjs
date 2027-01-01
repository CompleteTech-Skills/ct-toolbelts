import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";

const original = { repo: "github.com/example/skills", path: "skills/check" };
const moved = { ...original, path: "tools/check" };
const namesake = { repo: "github.com/other/skills", path: "skills/check" };
const contentHash = "a".repeat(64);

function page(source, identity, stars, more) {
  return {
    source,
    more,
    results: [
      {
        source,
        name: "check",
        listingUrl: `https://${source}.example/check`,
        ...identity,
        scores: [{ label: "stars", value: stars }],
        tags: ["testing"],
      },
    ],
  };
}

function initialBatch() {
  return {
    found: [
      page("alpha", { ...original, contentHash }, 11, true),
      page("beta", original, 22, false),
      page("gamma", { contentHash }, 33, true),
      page("delta", namesake, 44, false),
    ],
    skipped: [
      {
        source: "alpha",
        reason: "limit-reached",
        message: "Rate limit reached.",
        retryAt: 120,
      },
      { source: "echo", reason: "offline", message: "Source is offline." },
    ],
  };
}

function refreshBatch() {
  return {
    found: [
      // Moving alpha alone takes the hash-only gamma match away from beta.
      page("alpha", { ...moved, contentHash }, 55, false),
      page("beta", moved, 66, true),
    ],
    skipped: [
      { source: "beta", reason: "timeout", message: "Next page timed out." },
    ],
  };
}

function assertMatches({ results }, origin, stars) {
  assert.equal(results.length, 2);
  const [match, other] = results;
  assert.deepEqual(match.origin, origin);
  assert.deepEqual(match.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(
    match.listings.map((item) => item.scores[0].value),
    stars,
  );
  assert.equal(other.name, match.name);
  assert.deepEqual(other.origin, namesake);
  assert.deepEqual(other.foundOn, ["delta"]);
}

test("a failed second page copy leaves the last batch visible until a successful retry", () => {
  const query = new CrossPageListings();
  const initial = initialBatch();
  const before = structuredClone(query.add(initial));
  assertMatches(before, original, [11, 22, 33]);
  assert.deepEqual(before.moreSources, ["alpha", "gamma"]);
  assert.deepEqual(before.skipped, initial.skipped);

  const broken = refreshBatch();
  const failure = new Error("Cannot read score");
  let duringCopy;
  broken.found[1].results[0].scores[0] = {
    label: "stars",
    get value() {
      duringCopy = query.snapshot();
      throw failure;
    },
  };
  assert.throws(() => query.add(broken), failure);
  assert.deepEqual(query.snapshot(), before);
  assert.deepEqual(duringCopy, before);

  const replay = new CrossPageListings();
  replay.add(initialBatch());
  const expected = replay.add(refreshBatch());
  const retry = refreshBatch();
  const updated = query.add(retry);
  assert.deepEqual(updated, expected);
  assertMatches(updated, moved, [55, 66, 33]);
  assert.deepEqual(updated.moreSources, ["beta", "gamma"]);
  assert.deepEqual(updated.skipped, [retry.skipped[0], initial.skipped[1]]);

  retry.found[0].results[0].scores[0].value = 0;
  updated.results[0].listings[1].tags.push("changed");
  updated.skipped[0].message = "changed";
  assert.deepEqual(query.snapshot(), expected);
});

test("a merge failure after copying pages and skips preserves both", () => {
  const query = new CrossPageListings();
  const before = query.add(initialBatch());
  const broken = refreshBatch();
  // A cycle survives structuredClone but is rejected when merging listings.
  const tags = broken.found[1].results[0].tags;
  tags.push(tags);
  assert.throws(() => query.add(broken), /Circular listing data/);
  assert.deepEqual(query.snapshot(), before);
});
