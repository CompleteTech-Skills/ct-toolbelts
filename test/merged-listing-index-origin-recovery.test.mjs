import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  mergedSkillToListing,
} from "../packages/core/src/index-search-batches.ts";

const NAME = "release-audit";
const REPO = "github.com/example-org/toolkit";
const PATH = "skills/release-audit";
const OTHER_PATH = "skills/release-audit-docs";
const CONTENT_HASH = "sha256:release-audit-content-v1";
const VERSION = "1.4.2";
const PERMISSIONS = { mayBeSaved: true, private: false };

const listings = {
  alpha: {
    source: "alpha",
    name: NAME,
    listingUrl: "https://alpha.example.test/skills/release-audit",
    repo: REPO,
    path: PATH,
    sourceVersion: VERSION,
    contentHash: CONTENT_HASH,
    description: "Inspect release changes against project policy.",
    scores: [],
  },
  beta: {
    source: "beta",
    name: NAME,
    listingUrl: "https://beta.example.test/skills/release-audit",
    repo: REPO,
    path: PATH,
    sourceVersion: VERSION,
    contentHash: CONTENT_HASH,
    scores: [],
  },
  gamma: {
    source: "gamma",
    name: NAME,
    listingUrl: "https://gamma.example.test/skills/release-audit",
    contentHash: CONTENT_HASH,
    scores: [],
  },
  homonym: {
    source: "beta",
    name: NAME,
    listingUrl: "https://beta.example.test/skills/release-audit-docs",
    repo: REPO,
    path: OTHER_PATH,
    sourceVersion: "9.0.0",
    scores: [],
  },
};

function snapshot(includeAlpha, order) {
  const bySource = {
    alpha: includeAlpha ? [listings.alpha] : [],
    beta: [listings.beta, listings.homonym],
    gamma: [listings.gamma],
  };
  return combineSearchResults({
    found: order.map((source) => ({
      source,
      results: structuredClone(bySource[source]),
      more: false,
    })),
    skipped: [],
  });
}

function inspect(combined) {
  const entries = entriesFromSearchResults(combined, PERMISSIONS);
  assert.equal(entries.length, 2, "both exact folders have index entries");
  const shared = combined.results.find((group) => group.origin?.path === PATH);
  const homonym = combined.results.find(
    (group) => group.origin?.path === OTHER_PATH,
  );
  assert.ok(shared);
  assert.ok(homonym);
  assert.notEqual(shared.id, homonym.id);
  assert.equal(combined.results.length, 2);

  const sharedEntry = entries.find((entry) => entry.id.includes(PATH));
  const homonymEntry = entries.find((entry) => entry.id.includes(OTHER_PATH));
  assert.ok(sharedEntry);
  assert.ok(homonymEntry);
  return { shared, homonym, sharedEntry, homonymEntry };
}

test("merged listing and index origin recover after the informative listing returns", () => {
  const before = inspect(snapshot(true, ["alpha", "beta", "gamma"]));
  const during = inspect(snapshot(false, ["gamma", "beta"]));
  const after = inspect(snapshot(true, ["gamma", "beta", "alpha"]));

  for (const [state, sites] of [
    [before, ["alpha", "beta", "gamma"]],
    [during, ["beta", "gamma"]],
    [after, ["alpha", "beta", "gamma"]],
  ]) {
    assert.deepEqual(state.shared.origin, { repo: REPO, path: PATH });
    assert.deepEqual(state.shared.foundOn, sites);
    assert.deepEqual(
      state.shared.listings.map((item) => item.source).sort(),
      sites,
    );
    assert.deepEqual(mergedSkillToListing(state.shared).sources, sites);
    assert.equal(mergedSkillToListing(state.shared).repo, REPO);
    assert.equal(mergedSkillToListing(state.shared).path, PATH);
    assert.equal(mergedSkillToListing(state.shared).version, VERSION);
    assert.equal(
      state.sharedEntry.id,
      `skill:${JSON.stringify(["repo", REPO, PATH])}`,
    );
    assert.deepEqual(state.sharedEntry.sources, {
      value: sites,
      origin: "stated",
    });
    assert.equal(state.sharedEntry.version, VERSION);

    assert.deepEqual(state.homonym.origin, { repo: REPO, path: OTHER_PATH });
    assert.deepEqual(state.homonym.foundOn, ["beta"]);
    assert.equal(
      state.homonymEntry.id,
      `skill:${JSON.stringify(["repo", REPO, OTHER_PATH])}`,
    );
    assert.deepEqual(state.homonymEntry.sources, {
      value: ["beta"],
      origin: "stated",
    });
    assert.equal(state.homonymEntry.version, "9.0.0");
  }

  assert.deepEqual(after.shared, before.shared);
  assert.deepEqual(after.homonym, before.homonym);
  assert.deepEqual(after.sharedEntry, before.sharedEntry);
  assert.deepEqual(after.homonymEntry, before.homonymEntry);
  assert.equal(
    before.shared.listings.find((item) => item.source === "alpha")
      .sourceVersion,
    VERSION,
  );
  assert.equal(
    during.shared.listings.some((item) => item.source === "alpha"),
    false,
  );
  assert.equal(
    during.shared.listings.find((item) => item.source === "beta").sourceVersion,
    VERSION,
  );
});
