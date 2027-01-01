import assert from "node:assert/strict";
import test from "node:test";
import { explainMergedSkillOrigins } from "../packages/core/src/merge-origin-partition-explanation.ts";

const listing = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/shared-skill`,
  ...overrides,
});

const sharedRepo = "github.com/example/skills";
const folder = "skills/shared-skill";

function bySource(explanations, source) {
  const result = explanations.find((item) => item.foundOn.includes(source));
  assert.ok(result, `missing explanation for ${source}`);
  return result;
}

test("partitions a three-site origin and preserves foundOn with duplicate rows", () => {
  const input = [
    listing("alpha", { repo: sharedRepo, path: folder, contentHash: "same" }),
    listing("beta", {
      repo: sharedRepo.toUpperCase(),
      path: folder,
      contentHash: "same",
    }),
    listing("gamma", { contentHash: "same" }),
    listing("gamma", {
      contentHash: "same",
      listingUrl: "https://gamma.example/duplicate",
    }),
  ];
  const explanation = bySource(explainMergedSkillOrigins(input), "alpha");

  assert.deepEqual(explanation.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(explanation.origin, {
    status: "resolved",
    repo: sharedRepo,
    path: folder,
    foundOn: ["alpha", "beta", "gamma"],
  });
  assert.deepEqual(explanation.evidence.chosenOriginSites, ["alpha", "beta"]);
  assert.deepEqual(explanation.evidence.contentMatchSites, ["gamma"]);
  assert.deepEqual(explanation.evidence.refAndPathMatches, []);
});

test("keeps an unrelated same-name skill and ambiguous content visibly separate", () => {
  const input = [
    listing("origin-a", {
      repo: "github.com/a/skills",
      path: folder,
      contentHash: "ambiguous",
    }),
    listing("origin-b", {
      repo: "github.com/b/skills",
      path: folder,
      contentHash: "ambiguous",
    }),
    listing("catalog", { contentHash: "ambiguous" }),
    listing("unrelated", {
      repo: "github.com/elsewhere/skills",
      path: "other/shared-skill",
      contentHash: "different",
    }),
  ];
  const explanations = explainMergedSkillOrigins(input);

  assert.deepEqual(bySource(explanations, "catalog").foundOn, ["catalog"]);
  assert.equal(bySource(explanations, "catalog").origin.status, "unresolved");
  assert.deepEqual(
    bySource(explanations, "catalog").evidence.contentMatchSites,
    ["catalog"],
  );
  assert.deepEqual(
    bySource(explanations, "unrelated").evidence.chosenOriginSites,
    ["unrelated"],
  );
  assert.deepEqual(
    bySource(explanations, "unrelated").evidence.contentMatchSites,
    [],
  );
  assert.equal(explanations.length, 4);
});

test("reports refAndPath matches separately from explicit folder reports", () => {
  const explanation = bySource(
    explainMergedSkillOrigins([
      listing("explicit", { repo: sharedRepo, path: folder }),
      listing("branch", { repo: sharedRepo, refAndPath: `main/${folder}` }),
    ]),
    "branch",
  );

  assert.deepEqual(explanation.evidence.chosenOriginSites, ["explicit"]);
  assert.deepEqual(explanation.evidence.refAndPathMatches, [
    { repo: sharedRepo, refAndPath: `main/${folder}`, sites: ["branch"] },
  ]);
  assert.deepEqual(explanation.evidence.contentMatchSites, []);
});

test("keeps conflicting explicit folders distinct and reports unresolved origin", () => {
  const explanation = bySource(
    explainMergedSkillOrigins([
      listing("one", {
        repo: sharedRepo,
        path: "one/shared-skill",
        contentHash: "same",
      }),
      listing("two", {
        repo: sharedRepo,
        path: "two/shared-skill",
        contentHash: "same",
      }),
      listing("catalog", { contentHash: "same" }),
    ]),
    "catalog",
  );

  assert.equal(explanation.origin.status, "unresolved");
  assert.equal(explanation.origin.reason, "no-original-repository");
  assert.deepEqual(explanation.evidence.contentMatchSites, ["catalog"]);
  assert.deepEqual(explanation.evidence.explicitOrigins, []);
  const explanations = explainMergedSkillOrigins([
    listing("one", {
      repo: sharedRepo,
      path: "one/shared-skill",
      contentHash: "same",
    }),
    listing("two", {
      repo: sharedRepo,
      path: "two/shared-skill",
      contentHash: "same",
    }),
    listing("catalog", { contentHash: "same" }),
  ]);
  assert.deepEqual(bySource(explanations, "one").evidence.explicitOrigins, [
    { repo: sharedRepo, path: "one/shared-skill", sites: ["one"] },
  ]);
  assert.deepEqual(bySource(explanations, "two").evidence.explicitOrigins, [
    { repo: sharedRepo, path: "two/shared-skill", sites: ["two"] },
  ]);
});

test("recomputes explanations after a late explicit folder and ignores input order", () => {
  const initial = [
    listing("repo", { repo: sharedRepo, contentHash: "same" }),
    listing("hash", { contentHash: "same" }),
  ];
  const completed = [
    ...initial,
    listing("folder", { repo: sharedRepo, path: folder }),
  ];
  const explanation = bySource(explainMergedSkillOrigins(completed), "hash");

  assert.deepEqual(explanation.foundOn, ["folder", "hash", "repo"]);
  assert.deepEqual(explanation.origin, {
    status: "resolved",
    repo: sharedRepo,
    path: folder,
    foundOn: ["folder", "hash", "repo"],
  });
  assert.deepEqual(explanation.evidence.chosenOriginSites, ["folder"]);
  assert.deepEqual(explanation.evidence.contentMatchSites, ["hash"]);
  assert.deepEqual(
    explainMergedSkillOrigins([...completed].reverse()),
    explainMergedSkillOrigins(completed),
  );
});

test("scopes content match evidence to each merged listing group", () => {
  const explanations = explainMergedSkillOrigins([
    listing("alpha", {
      repo: sharedRepo,
      path: folder,
      contentHash: "h1",
    }),
    listing("beta", {
      repo: sharedRepo,
      path: "other/thing",
      contentHash: "h2",
      name: "other-skill",
    }),
    listing("beta", { contentHash: "h1" }),
    listing("beta", { contentHash: "h3", name: "unmatched-skill" }),
  ]);
  const matched = bySource(explanations, "alpha");
  const unmatched = explanations.find(
    (item) => item.name === "unmatched-skill",
  );

  assert.deepEqual(matched.foundOn, ["alpha", "beta"]);
  assert.deepEqual(matched.evidence.chosenOriginSites, ["alpha"]);
  assert.deepEqual(matched.evidence.contentMatchSites, ["beta"]);
  assert.ok(unmatched);
  assert.deepEqual(unmatched.evidence.contentMatchSites, []);
});

test("keeps a repo-less matching row when its site also has a repository row", () => {
  const explanation = bySource(
    explainMergedSkillOrigins([
      listing("origin", {
        repo: sharedRepo,
        path: folder,
        contentHash: "same-content",
      }),
      listing("catalog", { contentHash: "same-content" }),
      listing("catalog", {
        repo: sharedRepo,
        contentHash: "different-content",
      }),
    ]),
    "catalog",
  );

  assert.deepEqual(explanation.foundOn, ["catalog", "origin"]);
  assert.deepEqual(explanation.evidence.chosenOriginSites, ["origin"]);
  assert.deepEqual(explanation.evidence.contentMatchSites, ["catalog"]);
  assert.deepEqual(explanation.evidence.explicitOrigins, [
    { repo: sharedRepo, path: folder, sites: ["origin"] },
  ]);
});
