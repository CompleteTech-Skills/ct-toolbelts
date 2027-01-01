import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainPathlessListings } from "../packages/core/src/merge-pathless-listing-explanation.ts";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";

const NAME = "helper-skill";
const REPO_A = "github.com/example-org/skills";
const REPO_B = "github.com/unrelated-org/skills";
const PATH_ALPHA = "teams/alpha/helper-skill";
const PATH_BETA = "teams/beta/helper-skill";
const PATH_GAMMA = "teams/gamma/helper-skill";
const HASH_ALPHA = "sha256:alpha-content";
const HASH_BETA = "sha256:beta-content";
const HASH_SHARED = "sha256:shared-content";

function makeListing(source, overrides = {}) {
  return {
    source,
    name: NAME,
    listingUrl: `https://${source}.example/${NAME}`,
    ...overrides,
  };
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

function runPipeline(listings) {
  const inputSnapshot = structuredClone(listings);
  const merged = mergeListings(listings);
  assert.deepEqual(listings, inputSnapshot, "mergeListings mutated input");
  const mergedSnapshot = structuredClone(merged);
  const explanation = explainPathlessListings(merged);
  assert.deepEqual(
    merged,
    mergedSnapshot,
    "explainPathlessListings mutated merged results",
  );
  const disambiguated = disambiguateMergedListingNames(merged);
  assert.deepEqual(
    merged,
    mergedSnapshot,
    "disambiguateMergedListingNames mutated merged results",
  );
  return { merged, explanation, disambiguated };
}

function findBySource(items, source) {
  const match = items.find((item) => item.foundOn.includes(source));
  assert.ok(match, `expected group containing source "${source}"`);
  return match;
}

function assertAllPermutationsMatch(listings) {
  const baseline = runPipeline(listings);
  for (const ordered of permutations(listings)) {
    const current = runPipeline(ordered);
    assert.deepEqual(current.merged, baseline.merged);
    assert.deepEqual(current.explanation, baseline.explanation);
    assert.deepEqual(current.disambiguated, baseline.disambiguated);
  }
  return baseline;
}

test("same-repo pathless listing stays unresolved until justified by evidence or explicit folder", () => {
  const alpha = makeListing("site-alpha", {
    repo: REPO_A,
    path: PATH_ALPHA,
    contentHash: HASH_ALPHA,
  });
  const beta = makeListing("site-beta", {
    repo: REPO_A,
    path: PATH_BETA,
    contentHash: HASH_BETA,
  });

  // Stage 1: two folders + third pathless listing in the same repo.
  const stage1 = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { repo: REPO_A }),
  ]);

  assert.equal(stage1.merged.length, 3);
  assert.deepEqual(findBySource(stage1.merged, "site-alpha").foundOn, [
    "site-alpha",
  ]);
  assert.deepEqual(findBySource(stage1.merged, "site-beta").foundOn, [
    "site-beta",
  ]);
  assert.deepEqual(findBySource(stage1.merged, "site-third").foundOn, [
    "site-third",
  ]);

  assert.equal(stage1.explanation.unresolvedOccurrences.length, 1);
  assert.equal(
    stage1.explanation.unresolvedOccurrences[0].source,
    "site-third",
  );
  assert.equal(
    stage1.explanation.unresolvedOccurrences[0].status,
    "no-resolved-folder",
  );
  assert.equal(stage1.explanation.unresolvedOccurrences[0].contextOnly, true);
  assert.equal(
    stage1.explanation.unresolvedOccurrences[0].selectedCandidate,
    null,
  );
  assert.deepEqual(
    stage1.explanation.unresolvedOccurrences[0].knownFoldersForRepo,
    [PATH_ALPHA, PATH_BETA],
  );

  assert.equal(stage1.explanation.separateSameRepoSameName.length, 1);
  const pair1 = stage1.explanation.separateSameRepoSameName[0];
  assert.equal(pair1.repo, REPO_A);
  assert.equal(pair1.name, NAME);
  assert.equal(pair1.reason, "pathless-listing-with-multiple-known-folders");
  assert.deepEqual(pair1.foundOn, ["site-alpha", "site-beta", "site-third"]);
  assert.deepEqual(pair1.unresolvedGroupIds, [
    findBySource(stage1.merged, "site-third").id,
  ]);
  assert.equal(pair1.contextOnly, true);
  assert.equal(pair1.selectedCandidate, null);

  assert.equal(
    findBySource(stage1.disambiguated, "site-alpha").disambiguation,
    "origin",
  );
  assert.equal(
    findBySource(stage1.disambiguated, "site-alpha").label,
    `${NAME} — alpha/${NAME}`,
  );
  assert.equal(
    findBySource(stage1.disambiguated, "site-beta").disambiguation,
    "origin",
  );
  assert.equal(
    findBySource(stage1.disambiguated, "site-beta").label,
    `${NAME} — beta/${NAME}`,
  );
  const third1 = findBySource(stage1.disambiguated, "site-third");
  assert.equal(third1.disambiguation, "uncertain");
  assert.equal(third1.label, `${NAME} — uncertain origin (${third1.id})`);

  // Stage 2a: matching contentHash on a pathless listing that still declares repo
  // is not merged by contentHash, so unresolved evidence remains visible.
  const stage2a = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { repo: REPO_A, contentHash: HASH_ALPHA }),
  ]);

  assert.equal(stage2a.merged.length, 3);
  assert.equal(stage2a.explanation.unresolvedOccurrences.length, 1);
  assert.equal(
    stage2a.explanation.unresolvedOccurrences[0].source,
    "site-third",
  );
  assert.equal(
    stage2a.explanation.unresolvedOccurrences[0].contentHash,
    HASH_ALPHA,
  );
  assert.equal(
    stage2a.explanation.unresolvedOccurrences[0].status,
    "no-resolved-folder",
  );
  assert.equal(
    findBySource(stage2a.disambiguated, "site-third").disambiguation,
    "uncertain",
  );

  // Stage 2b: repo-less listing with matching contentHash uniquely joins alpha.
  const stage2b = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { contentHash: HASH_ALPHA }),
  ]);

  assert.equal(stage2b.merged.length, 2);
  const alphaGroup2b = findBySource(stage2b.merged, "site-alpha");
  assert.deepEqual(alphaGroup2b.foundOn, ["site-alpha", "site-third"]);
  assert.deepEqual(alphaGroup2b.origin, { repo: REPO_A, path: PATH_ALPHA });
  assert.deepEqual(findBySource(stage2b.merged, "site-beta").foundOn, [
    "site-beta",
  ]);

  assert.equal(stage2b.explanation.unresolvedOccurrences.length, 0);
  const alphaExplain2b = findBySource(stage2b.explanation.groups, "site-alpha");
  assert.equal(alphaExplain2b.hasUnresolvedFolder, false);
  const thirdOccurrence2b = alphaExplain2b.occurrences.find(
    (item) => item.source === "site-third",
  );
  assert.ok(thirdOccurrence2b);
  assert.equal(thirdOccurrence2b.status, "resolved-by-other-evidence");
  assert.deepEqual(thirdOccurrence2b.resolvedOrigin, {
    repo: REPO_A,
    path: PATH_ALPHA,
  });
  assert.equal(thirdOccurrence2b.contentHash, HASH_ALPHA);

  assert.equal(stage2b.explanation.separateSameRepoSameName.length, 1);
  assert.equal(
    stage2b.explanation.separateSameRepoSameName[0].reason,
    "distinct-explicit-folders",
  );
  assert.deepEqual(
    stage2b.explanation.separateSameRepoSameName[0].unresolvedGroupIds,
    [],
  );

  assert.equal(
    findBySource(stage2b.disambiguated, "site-alpha").label,
    `${NAME} — alpha/${NAME}`,
  );
  assert.equal(
    findBySource(stage2b.disambiguated, "site-beta").label,
    `${NAME} — beta/${NAME}`,
  );
  assert.ok(
    stage2b.disambiguated.every((item) => item.disambiguation === "origin"),
  );

  // Stage 3a: replace third listing with explicit folder matching alpha.
  const stage3a = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { repo: REPO_A, path: PATH_ALPHA }),
  ]);

  assert.equal(stage3a.merged.length, 2);
  assert.deepEqual(findBySource(stage3a.merged, "site-alpha").foundOn, [
    "site-alpha",
    "site-third",
  ]);
  assert.deepEqual(findBySource(stage3a.merged, "site-beta").foundOn, [
    "site-beta",
  ]);
  assert.equal(stage3a.explanation.unresolvedOccurrences.length, 0);
  for (const group of stage3a.explanation.groups) {
    assert.equal(group.hasUnresolvedFolder, false);
    assert.ok(
      group.occurrences.every((item) => item.status === "explicit-path"),
    );
  }
  assert.equal(
    stage3a.explanation.separateSameRepoSameName[0].reason,
    "distinct-explicit-folders",
  );
  assert.ok(
    stage3a.disambiguated.every((item) => item.disambiguation === "origin"),
  );

  // Stage 3b: replace third listing with a distinct third explicit folder.
  const stage3b = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { repo: REPO_A, path: PATH_GAMMA }),
  ]);

  assert.equal(stage3b.merged.length, 3);
  assert.deepEqual(findBySource(stage3b.merged, "site-alpha").foundOn, [
    "site-alpha",
  ]);
  assert.deepEqual(findBySource(stage3b.merged, "site-beta").foundOn, [
    "site-beta",
  ]);
  assert.deepEqual(findBySource(stage3b.merged, "site-third").foundOn, [
    "site-third",
  ]);
  assert.equal(stage3b.explanation.unresolvedOccurrences.length, 0);
  assert.equal(
    stage3b.explanation.separateSameRepoSameName[0].reason,
    "distinct-explicit-folders",
  );
  assert.equal(
    findBySource(stage3b.disambiguated, "site-third").label,
    `${NAME} — gamma/${NAME}`,
  );
  assert.ok(
    stage3b.disambiguated.every((item) => item.disambiguation === "origin"),
  );
});

test("ambiguous repo-less contentHash matching two folders remains unresolved", () => {
  const result = assertAllPermutationsMatch([
    makeListing("site-alpha", {
      repo: REPO_A,
      path: PATH_ALPHA,
      contentHash: HASH_SHARED,
    }),
    makeListing("site-beta", {
      repo: REPO_A,
      path: PATH_BETA,
      contentHash: HASH_SHARED,
    }),
    makeListing("site-third", { contentHash: HASH_SHARED }),
  ]);

  assert.equal(result.merged.length, 3);
  const third = findBySource(result.merged, "site-third");
  assert.equal(third.origin, null);
  assert.deepEqual(third.foundOn, ["site-third"]);

  assert.equal(result.explanation.unresolvedOccurrences.length, 1);
  assert.equal(
    result.explanation.unresolvedOccurrences[0].source,
    "site-third",
  );
  assert.equal(
    result.explanation.unresolvedOccurrences[0].status,
    "no-resolved-folder",
  );
  assert.equal(result.explanation.unresolvedOccurrences[0].contextOnly, true);
  assert.equal(
    result.explanation.unresolvedOccurrences[0].selectedCandidate,
    null,
  );

  const thirdLabel = findBySource(result.disambiguated, "site-third");
  assert.equal(thirdLabel.disambiguation, "uncertain");
  assert.equal(thirdLabel.label, `${NAME} — uncertain origin (${third.id})`);
});

test("unrelated repository with the same display name stays isolated across all stages and permutations", () => {
  const alpha = makeListing("site-alpha", {
    repo: REPO_A,
    path: PATH_ALPHA,
    contentHash: HASH_ALPHA,
  });
  const beta = makeListing("site-beta", {
    repo: REPO_A,
    path: PATH_BETA,
    contentHash: HASH_BETA,
  });
  const unrelated = makeListing("site-unrelated", {
    repo: REPO_B,
    path: PATH_ALPHA,
    contentHash: "sha256:unrelated-content",
  });

  // Unresolved pathless third listing alongside unrelated namesake.
  const unresolved = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { repo: REPO_A }),
    unrelated,
  ]);

  assert.equal(unresolved.merged.length, 4);
  assert.deepEqual(findBySource(unresolved.merged, "site-unrelated").foundOn, [
    "site-unrelated",
  ]);
  assert.equal(unresolved.explanation.separateSameRepoSameName.length, 1);
  assert.equal(unresolved.explanation.separateSameRepoSameName[0].repo, REPO_A);
  assert.deepEqual(unresolved.explanation.separateSameRepoSameName[0].foundOn, [
    "site-alpha",
    "site-beta",
    "site-third",
  ]);
  assert.deepEqual(
    findBySource(unresolved.explanation.groups, "site-unrelated")
      .knownFoldersForRepo,
    [PATH_ALPHA],
  );
  assert.equal(
    findBySource(unresolved.disambiguated, "site-alpha").label,
    `${NAME} — alpha/${NAME} (${REPO_A})`,
  );
  assert.equal(
    findBySource(unresolved.disambiguated, "site-unrelated").label,
    `${NAME} — alpha/${NAME} (${REPO_B})`,
  );
  assert.equal(
    findBySource(unresolved.disambiguated, "site-beta").label,
    `${NAME} — beta/${NAME}`,
  );
  assert.equal(
    findBySource(unresolved.disambiguated, "site-third").disambiguation,
    "uncertain",
  );

  // Content-matched repo-less third listing joins alpha without pulling in unrelated.
  const contentMatched = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { contentHash: HASH_ALPHA }),
    unrelated,
  ]);

  assert.equal(contentMatched.merged.length, 3);
  assert.deepEqual(findBySource(contentMatched.merged, "site-alpha").foundOn, [
    "site-alpha",
    "site-third",
  ]);
  assert.deepEqual(findBySource(contentMatched.merged, "site-beta").foundOn, [
    "site-beta",
  ]);
  assert.deepEqual(
    findBySource(contentMatched.merged, "site-unrelated").foundOn,
    ["site-unrelated"],
  );
  assert.equal(contentMatched.explanation.unresolvedOccurrences.length, 0);
  assert.equal(
    findBySource(contentMatched.disambiguated, "site-alpha").label,
    `${NAME} — alpha/${NAME} (${REPO_A})`,
  );
  assert.equal(
    findBySource(contentMatched.disambiguated, "site-unrelated").label,
    `${NAME} — alpha/${NAME} (${REPO_B})`,
  );
  assert.equal(
    findBySource(contentMatched.disambiguated, "site-beta").label,
    `${NAME} — beta/${NAME}`,
  );

  // Fully identified replacement folder alongside unrelated namesake.
  const identified = assertAllPermutationsMatch([
    alpha,
    beta,
    makeListing("site-third", { repo: REPO_A, path: PATH_ALPHA }),
    unrelated,
  ]);

  assert.equal(identified.merged.length, 3);
  assert.deepEqual(findBySource(identified.merged, "site-alpha").foundOn, [
    "site-alpha",
    "site-third",
  ]);
  assert.deepEqual(findBySource(identified.merged, "site-beta").foundOn, [
    "site-beta",
  ]);
  assert.deepEqual(findBySource(identified.merged, "site-unrelated").foundOn, [
    "site-unrelated",
  ]);
  assert.equal(identified.explanation.unresolvedOccurrences.length, 0);
  assert.equal(identified.explanation.separateSameRepoSameName.length, 1);
  assert.equal(identified.explanation.separateSameRepoSameName[0].repo, REPO_A);
  assert.equal(
    identified.explanation.separateSameRepoSameName[0].reason,
    "distinct-explicit-folders",
  );
  assert.equal(
    findBySource(identified.disambiguated, "site-alpha").label,
    `${NAME} — alpha/${NAME} (${REPO_A})`,
  );
  assert.equal(
    findBySource(identified.disambiguated, "site-unrelated").label,
    `${NAME} — alpha/${NAME} (${REPO_B})`,
  );
  assert.ok(
    identified.disambiguated.every((item) => item.disambiguation === "origin"),
  );
});
