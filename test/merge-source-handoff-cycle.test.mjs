import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/skills";
const CONTENT_HASH = "sha256:unchanged-synthetic-skill";
const OTHER_HASH = "sha256:other-synthetic-skill";
const PATH = "skills/release-audit";
const OTHER_PATH = "archive/release-audit";

function listing(source, url, name, extra = {}) {
  return { source, name, listingUrl: url, ...extra };
}

const alpha = listing(
  "site-alpha",
  "https://alpha.example.test/skills/release-audit",
  "release-audit",
  { repo: REPO, path: PATH, contentHash: CONTENT_HASH },
);
const beta = listing(
  "site-beta",
  "https://beta.example.test/skills/release-audit",
  "release-audit",
  { repo: REPO, path: PATH, contentHash: CONTENT_HASH },
);
const gamma = listing(
  "site-gamma",
  "https://gamma.example.test/skills/release-audit",
  "release-audit",
  { contentHash: CONTENT_HASH },
);
const delta = listing(
  "site-delta",
  "https://delta.example.test/skills/compliance-audit",
  "compliance-audit",
  { repo: REPO, path: PATH, contentHash: CONTENT_HASH },
);
const sibling = listing(
  "site-epsilon",
  "https://epsilon.example.test/skills/release-audit",
  "release-audit",
  { repo: REPO, path: OTHER_PATH, contentHash: OTHER_HASH },
);

function groupContaining(groups, url) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `expected one group containing ${url}`);
  return matches[0];
}

function checkSnapshot(input, expectedSources) {
  const merged = mergeListings(input);
  assert.deepEqual(mergeListings([...input].reverse()), merged);

  const shared = groupContaining(
    merged,
    input.find((item) => [alpha, beta, gamma, delta].includes(item)).listingUrl,
  );
  assert.deepEqual(shared.foundOn, expectedSources);
  assert.deepEqual(shared.origin, { repo: REPO, path: PATH });
  assert.deepEqual(resolveMergedSkillOrigin(shared), {
    status: "resolved",
    repo: REPO,
    path: PATH,
    foundOn: expectedSources,
  });

  const separate = groupContaining(merged, sibling.listingUrl);
  assert.notEqual(separate.id, shared.id);
  assert.deepEqual(separate.foundOn, ["site-epsilon"]);
  assert.deepEqual(separate.origin, { repo: REPO, path: OTHER_PATH });
  assert.equal(merged.flatMap((group) => group.listings).length, input.length);
  return merged;
}

test("duplicate identity survives a complete listing source handoff and recovery", () => {
  const initial = [alpha, beta, sibling];
  const initialMerged = checkSnapshot(initial, ["site-alpha", "site-beta"]);

  const contentHandoff = [alpha, beta, gamma, sibling];
  checkSnapshot(contentHandoff, ["site-alpha", "site-beta", "site-gamma"]);

  const originHandoff = [gamma, delta, sibling];
  checkSnapshot(originHandoff, ["site-delta", "site-gamma"]);

  const restored = checkSnapshot(initial, ["site-alpha", "site-beta"]);
  assert.deepEqual(restored, initialMerged);
});
