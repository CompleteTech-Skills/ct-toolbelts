import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainPathlessListings } from "../packages/core/src/merge-pathless-listing-explanation.ts";

const makeListing = (source, overrides = {}) => ({
  source,
  name: "helper-skill",
  listingUrl: `https://${source}.example/${overrides.name ?? "helper-skill"}`,
  ...overrides,
});

const repo = "github.com/example/skills";
const otherRepo = "github.com/unrelated/skills";

function findGroupBySource(groups, source) {
  const match = groups.find((group) => group.foundOn.includes(source));
  assert.ok(match, `missing group containing source ${source}`);
  return match;
}

test("empty merged results return empty explanation collections", () => {
  const result = explainPathlessListings([]);

  assert.deepEqual(result, {
    groups: [],
    unresolvedOccurrences: [],
    separateSameRepoSameName: [],
  });
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.groups));
  assert.ok(Object.isFrozen(result.unresolvedOccurrences));
  assert.ok(Object.isFrozen(result.separateSameRepoSameName));
});

test("distinguishes root path '.' from an absent path", () => {
  const merged = mergeListings([
    makeListing("root-site", { repo, path: "." }),
    makeListing("sub-site", { repo, path: "skills/helper-skill" }),
    makeListing("pathless-site", { repo }),
  ]);
  const snapshot = structuredClone(merged);
  const result = explainPathlessListings(merged);

  assert.deepEqual(merged, snapshot);
  assert.equal(result.groups.length, 3);

  const rootGroup = findGroupBySource(result.groups, "root-site");
  assert.equal(rootGroup.hasUnresolvedFolder, false);
  assert.equal(rootGroup.occurrences[0].status, "explicit-path");
  assert.equal(rootGroup.occurrences[0].path, ".");
  assert.equal(rootGroup.occurrences[0].selectedCandidate, null);
  assert.equal(rootGroup.occurrences[0].contextOnly, true);

  const subGroup = findGroupBySource(result.groups, "sub-site");
  assert.equal(subGroup.hasUnresolvedFolder, false);
  assert.equal(subGroup.occurrences[0].status, "explicit-path");
  assert.equal(subGroup.occurrences[0].path, "skills/helper-skill");

  const pathlessGroup = findGroupBySource(result.groups, "pathless-site");
  assert.equal(pathlessGroup.hasUnresolvedFolder, true);
  assert.equal(pathlessGroup.occurrences[0].status, "no-resolved-folder");
  assert.equal(pathlessGroup.occurrences[0].path, null);
  assert.equal(pathlessGroup.occurrences[0].resolvedOrigin, null);
  assert.deepEqual(pathlessGroup.occurrences[0].knownFoldersForRepo, [
    ".",
    "skills/helper-skill",
  ]);
  assert.equal(pathlessGroup.occurrences[0].contextOnly, true);
  assert.equal(pathlessGroup.occurrences[0].selectedCandidate, null);

  assert.equal(result.unresolvedOccurrences.length, 1);
  assert.equal(result.unresolvedOccurrences[0].source, "pathless-site");

  assert.equal(result.separateSameRepoSameName.length, 1);
  const pair = result.separateSameRepoSameName[0];
  assert.equal(pair.repo, repo);
  assert.equal(pair.name, "helper-skill");
  assert.deepEqual(pair.foundOn, ["pathless-site", "root-site", "sub-site"]);
  assert.equal(pair.reason, "pathless-listing-with-multiple-known-folders");
  assert.deepEqual(pair.knownFoldersForRepo, [".", "skills/helper-skill"]);
  assert.deepEqual(pair.unresolvedGroupIds, [pathlessGroup.id]);
  assert.equal(pair.contextOnly, true);
  assert.equal(pair.selectedCandidate, null);
});

test("keeps case-distinct folders separate and lists both as context only", () => {
  const merged = mergeListings([
    makeListing("upper-site", { repo, path: "skills/Helper" }),
    makeListing("lower-site", { repo, path: "skills/helper" }),
    makeListing("missing-folder", { repo: repo.toUpperCase() }),
  ]);
  const result = explainPathlessListings(merged);

  assert.equal(result.groups.length, 3);
  const unresolved = findGroupBySource(result.groups, "missing-folder");
  assert.equal(unresolved.occurrences[0].status, "no-resolved-folder");
  assert.deepEqual(unresolved.occurrences[0].knownFoldersForRepo, [
    "skills/Helper",
    "skills/helper",
  ]);
  assert.equal(unresolved.occurrences[0].selectedCandidate, null);
  assert.equal(unresolved.occurrences[0].contextOnly, true);

  assert.equal(result.separateSameRepoSameName.length, 1);
  assert.deepEqual(result.separateSameRepoSameName[0].knownFoldersForRepo, [
    "skills/Helper",
    "skills/helper",
  ]);
  assert.deepEqual(result.separateSameRepoSameName[0].foundOn, [
    "lower-site",
    "missing-folder",
    "upper-site",
  ]);
  assert.equal(
    result.separateSameRepoSameName[0].reason,
    "pathless-listing-with-multiple-known-folders",
  );
});

test("classifies a listing resolved by content hash without explicit path", () => {
  const merged = mergeListings([
    makeListing("origin-site", {
      repo,
      path: "skills/helper-skill",
      contentHash: "sha256:abc123",
    }),
    makeListing("mirror-site", {
      contentHash: "sha256:abc123",
    }),
  ]);
  const result = explainPathlessListings(merged);

  assert.equal(result.groups.length, 1);
  const group = result.groups[0];
  assert.deepEqual(group.foundOn, ["mirror-site", "origin-site"]);
  assert.equal(group.hasUnresolvedFolder, false);
  assert.equal(result.unresolvedOccurrences.length, 0);
  assert.equal(result.separateSameRepoSameName.length, 0);

  const originRow = group.occurrences.find((o) => o.source === "origin-site");
  const mirrorRow = group.occurrences.find((o) => o.source === "mirror-site");
  assert.ok(originRow);
  assert.ok(mirrorRow);

  assert.equal(originRow.status, "explicit-path");
  assert.equal(originRow.repo, repo);
  assert.equal(originRow.path, "skills/helper-skill");
  assert.deepEqual(originRow.resolvedOrigin, {
    repo,
    path: "skills/helper-skill",
  });

  assert.equal(mirrorRow.status, "resolved-by-other-evidence");
  assert.equal(mirrorRow.repo, null);
  assert.equal(mirrorRow.path, null);
  assert.equal(mirrorRow.contentHash, "sha256:abc123");
  assert.deepEqual(mirrorRow.resolvedOrigin, {
    repo,
    path: "skills/helper-skill",
  });
});

test("lists all distinct folders for the repository when several candidates exist", () => {
  const merged = mergeListings([
    makeListing("alpha", { repo, path: "one/helper-skill" }),
    makeListing("beta", { repo, path: "two/helper-skill" }),
    makeListing("gamma", { repo, path: "three/other-skill", name: "other" }),
    makeListing("delta", { repo }),
    makeListing("delta", {
      repo,
      listingUrl: "https://delta.example/helper-skill-dup",
    }),
  ]);
  const result = explainPathlessListings(merged);

  const deltaGroups = result.groups.filter((g) => g.foundOn.includes("delta"));
  assert.equal(deltaGroups.length, 2);
  for (const deltaGroup of deltaGroups) {
    assert.equal(deltaGroup.hasUnresolvedFolder, true);
    assert.equal(deltaGroup.occurrences.length, 1);
    const occ = deltaGroup.occurrences[0];
    assert.equal(occ.status, "no-resolved-folder");
    assert.equal(occ.source, "delta");
    assert.deepEqual(occ.knownFoldersForRepo, [
      "one/helper-skill",
      "three/other-skill",
      "two/helper-skill",
    ]);
    assert.equal(occ.selectedCandidate, null);
    assert.equal(occ.contextOnly, true);
  }
  assert.deepEqual(
    result.unresolvedOccurrences.map((o) => o.listingUrl),
    [
      "https://delta.example/helper-skill",
      "https://delta.example/helper-skill-dup",
    ],
  );
  assert.equal(result.unresolvedOccurrences.length, 2);

  assert.equal(result.separateSameRepoSameName.length, 1);
  assert.deepEqual(result.separateSameRepoSameName[0].foundOn, [
    "alpha",
    "beta",
    "delta",
  ]);
  assert.deepEqual(
    result.separateSameRepoSameName[0].unresolvedGroupIds,
    deltaGroups.map((g) => g.id).sort(),
  );
  assert.deepEqual(result.separateSameRepoSameName[0].knownFoldersForRepo, [
    "one/helper-skill",
    "three/other-skill",
    "two/helper-skill",
  ]);
});

test("does not leak folders from an unrelated repository using the same name", () => {
  const merged = mergeListings([
    makeListing("same-repo-missing", { repo }),
    makeListing("unrelated-site", {
      repo: otherRepo,
      path: "vendor/helper-skill",
    }),
    makeListing("unrelated-second", {
      repo: otherRepo,
      path: "alt/helper-skill",
    }),
  ]);
  const result = explainPathlessListings(merged);

  const targetGroup = findGroupBySource(result.groups, "same-repo-missing");
  assert.equal(targetGroup.hasUnresolvedFolder, true);
  assert.equal(targetGroup.occurrences[0].status, "no-resolved-folder");
  assert.deepEqual(targetGroup.occurrences[0].knownFoldersForRepo, []);
  assert.equal(targetGroup.occurrences[0].selectedCandidate, null);

  assert.equal(result.separateSameRepoSameName.length, 1);
  const unrelatedCase = result.separateSameRepoSameName[0];
  assert.equal(unrelatedCase.repo, otherRepo);
  assert.equal(unrelatedCase.reason, "distinct-explicit-folders");
  assert.deepEqual(unrelatedCase.unresolvedGroupIds, []);
  assert.deepEqual(unrelatedCase.knownFoldersForRepo, [
    "alt/helper-skill",
    "vendor/helper-skill",
  ]);
});

test("reports ambiguous refAndPath as separate without selecting a candidate", () => {
  const merged = mergeListings([
    makeListing("root-site", { repo, path: "." }),
    makeListing("sub-site", { repo, path: "sub/helper-skill" }),
    makeListing("ref-site", { repo, refAndPath: "main/sub/helper-skill" }),
  ]);
  const result = explainPathlessListings(merged);

  const refGroup = findGroupBySource(result.groups, "ref-site");
  assert.equal(refGroup.hasUnresolvedFolder, true);
  assert.equal(refGroup.occurrences[0].status, "no-resolved-folder");
  assert.equal(refGroup.occurrences[0].refAndPath, "main/sub/helper-skill");
  assert.deepEqual(refGroup.occurrences[0].knownFoldersForRepo, [
    ".",
    "sub/helper-skill",
  ]);
  assert.equal(refGroup.occurrences[0].selectedCandidate, null);

  assert.equal(result.separateSameRepoSameName.length, 1);
  assert.equal(
    result.separateSameRepoSameName[0].reason,
    "pathless-listing-with-ambiguous-ref-or-content",
  );
  assert.deepEqual(result.separateSameRepoSameName[0].foundOn, [
    "ref-site",
    "root-site",
    "sub-site",
  ]);
});

test("leaves repo-less unresolved listings with empty knownFoldersForRepo", () => {
  const merged = mergeListings([
    makeListing("orphan-site", { contentHash: "sha256:orphan" }),
    makeListing("known-site", {
      repo,
      path: "skills/helper-skill",
      contentHash: "sha256:different",
    }),
  ]);
  const result = explainPathlessListings(merged);

  const orphan = findGroupBySource(result.groups, "orphan-site");
  assert.equal(orphan.hasUnresolvedFolder, true);
  assert.equal(orphan.occurrences[0].status, "no-resolved-folder");
  assert.deepEqual(orphan.occurrences[0].knownFoldersForRepo, []);
  assert.equal(orphan.occurrences[0].selectedCandidate, null);
  assert.equal(result.separateSameRepoSameName.length, 0);
});

test("preserves site attribution and resolves single-candidate pathless listing merged by mergeListings", () => {
  const merged = mergeListings([
    makeListing("explicit-site", { repo, path: "skills/helper-skill" }),
    makeListing("pathless-site", { repo: repo.toUpperCase() }),
  ]);
  const result = explainPathlessListings(merged);

  assert.equal(result.groups.length, 1);
  const group = result.groups[0];
  assert.deepEqual(group.foundOn, ["explicit-site", "pathless-site"]);
  assert.equal(group.hasUnresolvedFolder, false);
  assert.equal(result.unresolvedOccurrences.length, 0);
  assert.equal(result.separateSameRepoSameName.length, 0);

  const pathless = group.occurrences.find((o) => o.source === "pathless-site");
  assert.ok(pathless);
  assert.equal(pathless.status, "resolved-by-other-evidence");
  assert.deepEqual(pathless.resolvedOrigin, {
    repo,
    path: "skills/helper-skill",
  });
});

test("produces identical context and separation records regardless of input order", () => {
  const merged = mergeListings([
    makeListing("a", { repo, path: "z/helper-skill" }),
    makeListing("b", { repo, path: "a/helper-skill" }),
    makeListing("c", { repo }),
  ]);
  const forward = explainPathlessListings(merged);
  const reversed = explainPathlessListings([...merged].reverse());

  assert.deepEqual(reversed.unresolvedOccurrences.length, 1);
  assert.deepEqual(
    reversed.separateSameRepoSameName,
    forward.separateSameRepoSameName,
  );
  assert.deepEqual(
    reversed.unresolvedOccurrences[0].knownFoldersForRepo,
    forward.unresolvedOccurrences[0].knownFoldersForRepo,
  );
});

test("does not mutate input groups and freezes returned explanation", () => {
  const merged = mergeListings([
    makeListing("a", { repo, path: "one/helper-skill" }),
    makeListing("b", { repo, path: "two/helper-skill" }),
    makeListing("c", { repo }),
  ]);
  const before = structuredClone(merged);
  const result = explainPathlessListings(merged);

  assert.deepEqual(merged, before);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.groups));
  assert.ok(Object.isFrozen(result.groups[0]));
  assert.ok(Object.isFrozen(result.groups[0].foundOn));
  assert.ok(Object.isFrozen(result.groups[0].occurrences));
  assert.ok(Object.isFrozen(result.groups[0].occurrences[0]));
  assert.ok(
    Object.isFrozen(result.groups[0].occurrences[0].knownFoldersForRepo),
  );
  assert.ok(Object.isFrozen(result.separateSameRepoSameName));
  assert.ok(Object.isFrozen(result.separateSameRepoSameName[0]));
  assert.ok(
    Object.isFrozen(result.separateSameRepoSameName[0].knownFoldersForRepo),
  );
});
