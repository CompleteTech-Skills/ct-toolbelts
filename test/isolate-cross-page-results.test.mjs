import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";

const makeAlphaListing = (overrides = {}) => ({
  source: "alpha",
  name: "site-check",
  listingUrl: "https://alpha.example/skills/site-check",
  description: "Check a small website before release.",
  repo: "github.com/example-org/sample-skills",
  path: "skills/site-check",
  scores: [{ label: "stars", value: 42, max: 100 }],
  official: { basis: "publisher" },
  tags: ["check", "links"],
  categories: ["testing"],
  ...overrides,
});

const makeBetaListing = (overrides = {}) => ({
  source: "beta",
  name: "site-check",
  listingUrl: "https://beta.example/skills/site-check",
  description: "Mirror of site-check.",
  repo: "github.com/example-org/sample-skills",
  path: "skills/site-check",
  scores: [{ label: "downloads", value: 120 }],
  tags: ["mirror"],
  ...overrides,
});

const batch = (found = [], skipped = []) => ({ found, skipped });
const page = (source, results, more = false) => ({ source, results, more });

test("keeps accepted listing details and identity intact when original and returned fields are mutated", () => {
  const originalListing = makeAlphaListing();
  const originalBatch = batch([page("alpha", [originalListing], true)]);

  const reference = new CrossPageListings();
  const expectedFirst = reference.add(
    batch([page("alpha", [makeAlphaListing()], true)]),
  );
  const expectedCombined = reference.add(
    batch([page("beta", [makeBetaListing()])]),
  );

  const query = new CrossPageListings();
  const first = query.add(originalBatch);
  assert.deepEqual(first, expectedFirst);

  // Mutate the original caller-owned batch and nested listing fields.
  originalListing.name = "mutated-name";
  originalListing.repo = "github.com/mutated/repo";
  originalListing.path = "skills/mutated";
  originalListing.description = "Mutated description.";
  originalListing.tags.push("tampered");
  originalListing.categories.push("tampered");
  originalListing.official.basis = "tampered";
  originalListing.scores[0].value = 999;
  originalListing.scores.push({ label: "fake", value: 1 });
  originalBatch.found[0].more = false;
  originalBatch.found[0].results.push(
    makeBetaListing({ path: "skills/injected" }),
  );

  // Mutate the returned snapshot and its nested listing fields.
  assert.ok(first.results[0].origin);
  first.results[0].origin.repo = "github.com/returned/repo";
  first.results[0].origin.path = "skills/returned";
  first.results[0].foundOn.push("returned-site");
  first.results[0].listings[0].name = "returned-name";
  first.results[0].listings[0].repo = "github.com/returned/repo";
  first.results[0].listings[0].path = "skills/returned";
  first.results[0].listings[0].description = "Returned mutation.";
  first.results[0].listings[0].tags.push("returned-tag");
  first.results[0].listings[0].categories.push("returned-category");
  first.results[0].listings[0].official.basis = "returned";
  first.results[0].listings[0].scores[0].value = 0;
  first.results[0].listings[0].scores.push({ label: "returned", value: 2 });
  first.moreSources.push("fake-more");
  first.skipped.push({
    source: "fake",
    reason: "offline",
    message: "Fake failure.",
  });

  // Snapshot before adding the second source must stay identical to the clean reference.
  assert.deepEqual(query.snapshot(), expectedFirst);

  const combined = query.add(batch([page("beta", [makeBetaListing()])]));
  assert.equal(combined.results.length, 1);
  assert.deepEqual(combined.results[0].foundOn, ["alpha", "beta"]);
  assert.deepEqual(combined.results[0].origin, {
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
  });
  assert.equal(combined.results[0].id, expectedCombined.results[0].id);
  assert.deepEqual(combined, expectedCombined);
});

test("recomputes content-hash merge from original accepted listing after mutations", () => {
  const hash = "c".repeat(64);
  const alphaOriginal = makeAlphaListing({
    repo: undefined,
    path: undefined,
    contentHash: hash,
  });
  const alphaClean = makeAlphaListing({
    repo: undefined,
    path: undefined,
    contentHash: hash,
  });
  const betaClean = makeBetaListing({ contentHash: hash });

  const reference = new CrossPageListings();
  reference.add(batch([page("alpha", [alphaClean])]));
  const expectedCombined = reference.add(batch([page("beta", [betaClean])]));

  const query = new CrossPageListings();
  const first = query.add(batch([page("alpha", [alphaOriginal])]));

  alphaOriginal.contentHash = "d".repeat(64);
  alphaOriginal.tags.push("tampered");
  alphaOriginal.scores[0].value = -1;
  alphaOriginal.official.basis = "tampered";

  first.results[0].listings[0].contentHash = "e".repeat(64);
  first.results[0].listings[0].tags.push("returned-tag");
  first.results[0].listings[0].scores[0].value = 12345;
  first.results[0].listings[0].official.basis = "returned";

  const combined = query.add(
    batch([page("beta", [makeBetaListing({ contentHash: hash })])]),
  );
  assert.equal(combined.results.length, 1);
  assert.deepEqual(combined.results[0].foundOn, ["alpha", "beta"]);
  assert.deepEqual(combined.results[0].origin, {
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
  });
  assert.equal(combined.results[0].id, expectedCombined.results[0].id);
  assert.deepEqual(combined, expectedCombined);
});

test("applies a genuine replacement page and keeps skipped source intact after mutations", () => {
  const initialAlpha = makeAlphaListing();
  const skippedBeta = {
    source: "beta",
    reason: "offline",
    message: "Source is offline.",
    retryAt: 100,
  };
  const replacementAlpha = makeAlphaListing({
    listingUrl: "https://alpha.example/skills/site-check/v2",
    description: "Updated website checker.",
    scores: [{ label: "stars", value: 84, max: 100 }],
    tags: ["check", "links", "v2"],
    categories: ["testing", "web"],
    official: { basis: "verified-publisher" },
  });
  const gammaListing = {
    source: "gamma",
    name: "site-check",
    listingUrl: "https://gamma.example/skills/site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    scores: [{ label: "rating", value: "A" }],
  };

  const reference = new CrossPageListings();
  const expectedFirst = reference.add(
    batch(
      [page("alpha", [makeAlphaListing()], true)],
      [
        {
          source: "beta",
          reason: "offline",
          message: "Source is offline.",
          retryAt: 100,
        },
      ],
    ),
  );
  const expectedAfterReplace = reference.add(
    batch([
      page(
        "alpha",
        [
          makeAlphaListing({
            listingUrl: "https://alpha.example/skills/site-check/v2",
            description: "Updated website checker.",
            scores: [{ label: "stars", value: 84, max: 100 }],
            tags: ["check", "links", "v2"],
            categories: ["testing", "web"],
            official: { basis: "verified-publisher" },
          }),
        ],
        false,
      ),
      page("gamma", [gammaListing]),
    ]),
  );

  const query = new CrossPageListings();
  const first = query.add(
    batch([page("alpha", [initialAlpha], true)], [skippedBeta]),
  );
  assert.deepEqual(first, expectedFirst);

  // Mutate original listing, skipped entry, and returned snapshot.
  initialAlpha.tags.push("tampered");
  initialAlpha.scores[0].value = 0;
  initialAlpha.official.basis = "tampered";
  skippedBeta.reason = "timeout";
  skippedBeta.message = "Mutated message.";
  skippedBeta.retryAt = 999;

  first.results[0].origin.repo = "github.com/mutated/repo";
  first.results[0].listings[0].tags.push("returned-tag");
  first.results[0].listings[0].scores[0].value = 1;
  first.skipped[0].reason = "error";
  first.skipped[0].message = "Returned error.";
  first.skipped[0].retryAt = 555;

  assert.deepEqual(query.snapshot(), expectedFirst);

  const replaced = query.add(
    batch([
      page("alpha", [replacementAlpha], false),
      page("gamma", [gammaListing]),
    ]),
  );
  assert.equal(replaced.results.length, 1);
  assert.deepEqual(replaced.results[0].foundOn, ["alpha", "gamma"]);
  assert.deepEqual(replaced.results[0].origin, {
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
  });
  assert.equal(replaced.results[0].id, expectedAfterReplace.results[0].id);
  assert.deepEqual(replaced.moreSources, []);
  assert.deepEqual(replaced.skipped, [
    {
      source: "beta",
      reason: "offline",
      message: "Source is offline.",
      retryAt: 100,
    },
  ]);
  assert.deepEqual(replaced, expectedAfterReplace);
});

test("returns independent snapshots on repeated calls", () => {
  const query = new CrossPageListings();
  query.add(batch([page("alpha", [makeAlphaListing()])]));

  const first = query.snapshot();
  const expected = structuredClone(first);
  const second = query.snapshot();
  assert.deepEqual(first, second);

  first.results[0].listings[0].tags.push("changed");
  first.results[0].listings[0].scores[0].value = -99;
  first.results[0].listings[0].official.basis = "changed";

  assert.deepEqual(second, expected);
  assert.deepEqual(query.snapshot(), expected);
});
