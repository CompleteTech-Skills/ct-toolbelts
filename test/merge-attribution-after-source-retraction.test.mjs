import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import {
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SITE_ALPHA = "alpha-index";
const SITE_BETA = "beta-catalog";
const SITE_GAMMA = "gamma-mirror";

const REPO_A = "github.com/org-one/toolkit";
const REPO_B = "github.com/org-two/mirrors";
const REPO_C = "github.com/org-three/unverified";
const REPO_UNRELATED = "github.com/other-org/unrelated";

const PATH_A = "skills/check-links";
const PATH_B = "packages/check-links";
const PATH_C = "alt/check-links";
const PATH_UNRELATED = "skills/unrelated-check-links";

const SHARED_HASH =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const UNRELATED_HASH =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

function hiddenBetaListing() {
  return {
    source: SITE_BETA,
    name: "check-links",
    listingUrl: "https://beta-catalog.example/skills/check-links",
    contentHash: SHARED_HASH,
  };
}

function originAListing() {
  return {
    source: SITE_ALPHA,
    name: "check-links",
    listingUrl: "https://alpha-index.example/org-one/check-links",
    repo: REPO_A,
    path: PATH_A,
    contentHash: SHARED_HASH,
  };
}

function originBListing() {
  return {
    source: SITE_GAMMA,
    name: "check-links",
    listingUrl: "https://gamma-mirror.example/org-two/check-links",
    repo: REPO_B,
    path: PATH_B,
    contentHash: SHARED_HASH,
  };
}

function originCListing() {
  return {
    source: SITE_GAMMA,
    name: "check-links",
    listingUrl: "https://gamma-mirror.example/org-three/check-links",
    repo: REPO_C,
    path: PATH_C,
    contentHash: SHARED_HASH,
  };
}

function unrelatedSameNameListing() {
  return {
    source: SITE_GAMMA,
    name: "check-links",
    listingUrl: "https://gamma-mirror.example/other-org/check-links",
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
    contentHash: UNRELATED_HASH,
  };
}

function buildSnapshot(id, version, listings, repositoryVisibility) {
  const merged = mergeListings(listings);
  const conversions = merged.map((group) =>
    mergeOriginToBeltDiscovery(group, COMMIT),
  );
  const items = conversions.flatMap((result) =>
    result.status === "converted" ? [result.item] : [],
  );
  const unresolved = conversions.filter(
    (result) => result.status === "unresolved",
  );
  const entry = {
    id,
    origin: "local",
    name: "attribution-snapshot",
    version,
    storedAt: "2027-01-01T00:00:00.000Z",
    belt: {
      format_version: 1,
      name: "attribution-snapshot",
      version,
      description: "Offline merge attribution snapshot.",
      license: "CC-BY-4.0",
      tasks: ["verify source attribution after retraction"],
      category: "testing-and-quality",
      items,
    },
  };
  const review = reviewExportPortability({ entry, repositoryVisibility });
  return { merged, conversions, items, unresolved, entry, review };
}

test("hidden listing loses retracted repo and picks up replacement visibility warning", () => {
  const visibility = {
    [REPO_A]: "public",
    [REPO_B]: "private",
    [REPO_UNRELATED]: "public",
  };

  // Snapshot 1: hidden listing joins unambiguous Repo A; unrelated same-name stays separate.
  const snap1 = buildSnapshot(
    "snap-1",
    "1.0.0",
    [hiddenBetaListing(), originAListing(), unrelatedSameNameListing()],
    visibility,
  );
  const snap1Clone = structuredClone({
    merged: snap1.merged,
    conversions: snap1.conversions,
    items: snap1.items,
    unresolved: snap1.unresolved,
    review: snap1.review,
  });

  assert.equal(snap1.merged.length, 2);
  assert.equal(snap1.unresolved.length, 0);
  const snap1Shared = snap1.items.find((item) => item.repo === REPO_A);
  const snap1Unrelated = snap1.items.find(
    (item) => item.repo === REPO_UNRELATED,
  );
  assert.deepEqual(snap1Shared, {
    kind: "skill",
    name: "check-links",
    repo: REPO_A,
    path: PATH_A,
    commit: COMMIT,
    found_on: [SITE_ALPHA, SITE_BETA],
  });
  assert.deepEqual(snap1Unrelated, {
    kind: "skill",
    name: "check-links",
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
    commit: COMMIT,
    found_on: [SITE_GAMMA],
  });
  assert.equal(snap1.review.status, "clear");
  assert.equal(snap1.review.hasWarnings, false);
  assert.equal(snap1.review.exported, false);
  assert.deepEqual(snap1.review.warnings, []);
  assert.equal(snap1.review.skills.length, 2);

  // Snapshot 2: Repo A leaves; hidden listing becomes unresolved with no exportable skill.
  const snap2 = buildSnapshot(
    "snap-2",
    "1.1.0",
    [hiddenBetaListing(), unrelatedSameNameListing()],
    visibility,
  );
  const snap2Clone = structuredClone({
    merged: snap2.merged,
    conversions: snap2.conversions,
    items: snap2.items,
    unresolved: snap2.unresolved,
    review: snap2.review,
  });

  assert.equal(snap2.merged.length, 2);
  const hiddenGroup = snap2.merged.find((group) => group.origin === null);
  assert.ok(hiddenGroup);
  assert.deepEqual(hiddenGroup.foundOn, [SITE_BETA]);
  assert.deepEqual(snap2.unresolved, [
    {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: [SITE_BETA],
    },
  ]);
  assert.equal(snap2.items.length, 1);
  assert.equal(snap2.items[0].repo, REPO_UNRELATED);
  assert.deepEqual(snap2.items[0].found_on, [SITE_GAMMA]);
  assert.equal(
    snap2.items.some((item) => item.repo === REPO_A),
    false,
  );
  assert.equal(snap2.review.status, "clear");
  assert.equal(snap2.review.skills.length, 1);
  assert.equal(snap2.review.skills[0].repo, REPO_UNRELATED);
  assert.equal(snap2.review.exported, false);

  // Snapshot 3: unambiguous private Repo B arrives; hidden listing re-attaches to Repo B.
  const snap3 = buildSnapshot(
    "snap-3",
    "1.2.0",
    [hiddenBetaListing(), originBListing(), unrelatedSameNameListing()],
    visibility,
  );

  assert.equal(snap3.merged.length, 2);
  assert.equal(snap3.unresolved.length, 0);
  const snap3Shared = snap3.items.find((item) => item.repo === REPO_B);
  const snap3Unrelated = snap3.items.find(
    (item) => item.repo === REPO_UNRELATED,
  );
  assert.deepEqual(snap3Shared, {
    kind: "skill",
    name: "check-links",
    repo: REPO_B,
    path: PATH_B,
    commit: COMMIT,
    found_on: [SITE_BETA, SITE_GAMMA],
  });
  assert.deepEqual(snap3Unrelated, {
    kind: "skill",
    name: "check-links",
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
    commit: COMMIT,
    found_on: [SITE_GAMMA],
  });
  assert.equal(
    snap3.items.some((item) => item.repo === REPO_A),
    false,
  );
  assert.equal(snap3.review.status, "warnings");
  assert.equal(snap3.review.hasWarnings, true);
  assert.equal(snap3.review.exported, false);
  assert.equal(snap3.review.privateSkills.length, 1);
  assert.equal(snap3.review.privateSkills[0].repo, REPO_B);
  assert.equal(snap3.review.unknownVisibilitySkills.length, 0);
  assert.equal(snap3.review.warnings.length, 1);
  assert.equal(snap3.review.warnings[0].code, "private_repository_skill");
  assert.equal(snap3.review.warnings[0].repo, REPO_B);
  assert.equal(snap3.review.warnings[0].path, PATH_B);
  assert.equal(snap3.review.warnings[0].visibility, "private");
  assert.equal(snap3.review.warnings[0].skillName, "check-links");

  // Earlier projections remain unchanged and stale revision checks reject replacement.
  assert.deepEqual(snap1.merged, snap1Clone.merged);
  assert.deepEqual(snap1.conversions, snap1Clone.conversions);
  assert.deepEqual(snap1.items, snap1Clone.items);
  assert.deepEqual(snap1.unresolved, snap1Clone.unresolved);
  assert.deepEqual(snap1.review, snap1Clone.review);
  assert.deepEqual(snap2.merged, snap2Clone.merged);
  assert.deepEqual(snap2.conversions, snap2Clone.conversions);
  assert.deepEqual(snap2.items, snap2Clone.items);
  assert.deepEqual(snap2.unresolved, snap2Clone.unresolved);
  assert.deepEqual(snap2.review, snap2Clone.review);
  assert.equal(Object.isFrozen(snap1.review), true);
  assert.equal(Object.isFrozen(snap2.review), true);
  assert.equal(Object.isFrozen(snap3.review), true);
  assert.equal(
    verifyExportPreflightRevision(snap1.review, snap3.entry).ok,
    false,
  );
  assert.equal(
    verifyExportPreflightRevision(snap1.review, snap3.entry).reason,
    "entry_replaced",
  );
});

test("ambiguous competing repos sharing content leave hidden listing unresolved", () => {
  const visibility = {
    [REPO_A]: "public",
    [REPO_B]: "private",
    [REPO_UNRELATED]: "public",
  };

  const snap = buildSnapshot(
    "snap-ambiguous-repos",
    "1.0.0",
    [
      hiddenBetaListing(),
      originAListing(),
      originBListing(),
      unrelatedSameNameListing(),
    ],
    visibility,
  );

  // Two explicit repos with two folders share SHARED_HASH, so the hidden listing stays isolated.
  assert.equal(snap.merged.length, 4);
  const hiddenGroup = snap.merged.find((group) => group.origin === null);
  assert.ok(hiddenGroup);
  assert.deepEqual(hiddenGroup.foundOn, [SITE_BETA]);
  assert.deepEqual(snap.unresolved, [
    {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: [SITE_BETA],
    },
  ]);

  assert.equal(snap.items.length, 3);
  assert.deepEqual(
    snap.items.map((item) => ({ repo: item.repo, found_on: item.found_on })),
    [
      { repo: REPO_A, found_on: [SITE_ALPHA] },
      { repo: REPO_B, found_on: [SITE_GAMMA] },
      { repo: REPO_UNRELATED, found_on: [SITE_GAMMA] },
    ],
  );
  assert.equal(snap.review.status, "warnings");
  assert.equal(snap.review.warnings.length, 1);
  assert.equal(snap.review.warnings[0].code, "private_repository_skill");
  assert.equal(snap.review.warnings[0].repo, REPO_B);
});

test("replacement repo with unknown visibility emits unknown_repository_visibility warning", () => {
  const visibility = new Map([
    [REPO_A, "public"],
    [REPO_UNRELATED, "public"],
  ]);

  const before = buildSnapshot(
    "snap-before-unknown",
    "1.0.0",
    [hiddenBetaListing(), originAListing(), unrelatedSameNameListing()],
    visibility,
  );
  const beforeReviewCopy = structuredClone(before.review);

  const after = buildSnapshot(
    "snap-after-unknown",
    "1.1.0",
    [hiddenBetaListing(), originCListing(), unrelatedSameNameListing()],
    visibility,
  );

  assert.equal(after.unresolved.length, 0);
  const replaced = after.items.find((item) => item.repo === REPO_C);
  assert.deepEqual(replaced, {
    kind: "skill",
    name: "check-links",
    repo: REPO_C,
    path: PATH_C,
    commit: COMMIT,
    found_on: [SITE_BETA, SITE_GAMMA],
  });
  assert.equal(
    after.items.some((item) => item.repo === REPO_A),
    false,
  );
  assert.equal(after.review.status, "warnings");
  assert.equal(after.review.privateSkills.length, 0);
  assert.equal(after.review.unknownVisibilitySkills.length, 1);
  assert.equal(after.review.unknownVisibilitySkills[0].repo, REPO_C);
  assert.equal(after.review.warnings.length, 1);
  assert.equal(after.review.warnings[0].code, "unknown_repository_visibility");
  assert.equal(after.review.warnings[0].repo, REPO_C);
  assert.equal(after.review.warnings[0].visibility, "unknown");
  assert.deepEqual(before.review, beforeReviewCopy);
});

test("same skill across all three sites merges once while unrelated same-name stays separate", () => {
  const visibility = {
    [REPO_A]: "public",
    [REPO_UNRELATED]: "public",
  };

  const hiddenGammaListing = {
    source: SITE_GAMMA,
    name: "check-links",
    listingUrl: "https://gamma-mirror.example/hidden/check-links",
    contentHash: SHARED_HASH,
  };

  const forward = buildSnapshot(
    "snap-three-sites-fwd",
    "1.0.0",
    [
      originAListing(),
      hiddenBetaListing(),
      hiddenGammaListing,
      unrelatedSameNameListing(),
    ],
    visibility,
  );
  const reversed = buildSnapshot(
    "snap-three-sites-rev",
    "1.0.0",
    [
      unrelatedSameNameListing(),
      hiddenGammaListing,
      hiddenBetaListing(),
      originAListing(),
    ],
    visibility,
  );

  assert.equal(forward.merged.length, 2);
  assert.equal(forward.unresolved.length, 0);
  assert.deepEqual(
    forward.items.find((item) => item.repo === REPO_A),
    {
      kind: "skill",
      name: "check-links",
      repo: REPO_A,
      path: PATH_A,
      commit: COMMIT,
      found_on: [SITE_ALPHA, SITE_BETA, SITE_GAMMA],
    },
  );
  assert.deepEqual(
    forward.items.find((item) => item.repo === REPO_UNRELATED),
    {
      kind: "skill",
      name: "check-links",
      repo: REPO_UNRELATED,
      path: PATH_UNRELATED,
      commit: COMMIT,
      found_on: [SITE_GAMMA],
    },
  );
  assert.equal(forward.review.status, "clear");
  assert.deepEqual(reversed.merged, forward.merged);
  assert.deepEqual(reversed.items, forward.items);
});
