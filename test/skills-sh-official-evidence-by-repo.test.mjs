import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const OFFICIAL_BASIS = "skills.sh official list";
const SCORE_LABEL = "skills.sh installs";
const SKILL_NAME = "Shared-Tool";

const OFFICIAL_REPO_LOWER = "github.com/example-org/alpha-skills";
const SIBLING_REPO_LOWER = "github.com/example-org/beta-skills";

const FORWARD_ROWS = [
  {
    name: SKILL_NAME,
    source: "Example-Org/Alpha-Skills@Shared-Tool",
    installs: 420,
  },
  {
    name: SKILL_NAME,
    source: "eXaMpLe-OrG/bEtA-sKiLlS@Shared-Tool",
    installs: 85,
  },
  {
    name: SKILL_NAME,
    source: "Docs.Example-Org.Test",
    installs: 12,
  },
];

const REVERSED_ROWS = [...FORWARD_ROWS].reverse().map((row) => ({ ...row }));

function createSecondSourceListings() {
  return [
    {
      source: "catalog-two",
      name: SKILL_NAME,
      listingUrl: "https://catalog.example/alpha/shared-tool",
      repo: "github.com/EXAMPLE-ORG/ALPHA-SKILLS",
      path: "skills/shared-tool",
      scores: [],
    },
    {
      source: "catalog-two",
      name: SKILL_NAME,
      listingUrl: "https://catalog.example/beta/shared-tool",
      repo: "github.com/example-org/BETA-SKILLS",
      path: "skills/shared-tool",
      scores: [],
      official: { basis: "catalog-two fixture claim" },
    },
    {
      source: "catalog-two",
      name: SKILL_NAME,
      listingUrl: "https://catalog.example/domain/shared-tool",
      scores: [],
    },
  ];
}

async function runConnector(rows, official) {
  const calls = [];
  const connector = createSkillsShConnector({
    official,
    loadSearch: async () => async (query, options) => {
      calls.push({ query, options });
      return rows.map((row) => ({ ...row }));
    },
  });
  const result = await connector.search({ text: "shared", limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.more, false);
  assert.deepEqual(calls, [{ query: "shared", options: { limit: 10 } }]);
  return result.results;
}

function findSkillsShByKind(results) {
  const officialRepo = results.find(
    (item) => item.repo === OFFICIAL_REPO_LOWER,
  );
  const siblingRepo = results.find((item) => item.repo === SIBLING_REPO_LOWER);
  const domainOnly = results.find((item) => item.repo === undefined);
  assert.ok(officialRepo, "expected official-repo skills.sh listing");
  assert.ok(siblingRepo, "expected sibling-repo skills.sh listing");
  assert.ok(domainOnly, "expected domain-only skills.sh listing");
  return { officialRepo, siblingRepo, domainOnly };
}

function assertNoManufacturedSkillsShFields(listing) {
  assert.equal(Object.hasOwn(listing, "description"), false);
  assert.equal(Object.hasOwn(listing, "path"), false);
  assert.equal(Object.hasOwn(listing, "commit"), false);
  assert.deepEqual(listing.scores[0]?.label, SCORE_LABEL);
}

function assertDomainListingHasNoProviderData(listing) {
  assert.equal(listing.listingUrl, "https://skills.sh/");
  assert.equal(Object.hasOwn(listing, "provider"), false);
  assert.equal(Object.hasOwn(listing, "repo"), false);
  assert.equal(Object.hasOwn(listing, "official"), false);
  assertNoManufacturedSkillsShFields(listing);
}

function assertMergedGroupAttribution(
  merged,
  preMergeSkills,
  expectedSkillsShOfficial,
) {
  assert.equal(merged.length, 4);

  const alphaGroup = merged.find(
    (group) => group.origin?.repo === OFFICIAL_REPO_LOWER,
  );
  const betaGroup = merged.find(
    (group) => group.origin?.repo === SIBLING_REPO_LOWER,
  );
  const domainGroup = merged.find(
    (group) =>
      group.origin === null &&
      group.listings.some((listing) => listing.source === "skills.sh"),
  );
  const secondDomainGroup = merged.find(
    (group) =>
      group.origin === null &&
      group.listings.some((listing) => listing.source === "catalog-two"),
  );

  assert.ok(alphaGroup, "expected merged group for alpha-skills");
  assert.ok(betaGroup, "expected merged group for beta-skills");
  assert.ok(domainGroup, "expected merged group for skills.sh domain row");
  assert.ok(
    secondDomainGroup,
    "expected separate merged group for repo-less catalog-two row",
  );

  assert.deepEqual(alphaGroup.origin, {
    repo: OFFICIAL_REPO_LOWER,
    path: "skills/shared-tool",
  });
  assert.deepEqual(alphaGroup.foundOn, ["catalog-two", "skills.sh"]);
  assert.equal(Object.hasOwn(alphaGroup, "official"), false);

  assert.deepEqual(betaGroup.origin, {
    repo: SIBLING_REPO_LOWER,
    path: "skills/shared-tool",
  });
  assert.deepEqual(betaGroup.foundOn, ["catalog-two", "skills.sh"]);
  assert.equal(Object.hasOwn(betaGroup, "official"), false);

  assert.equal(domainGroup.origin, null);
  assert.deepEqual(domainGroup.foundOn, ["skills.sh"]);
  assert.equal(domainGroup.listings.length, 1);
  assert.equal(Object.hasOwn(domainGroup, "official"), false);

  assert.equal(secondDomainGroup.origin, null);
  assert.deepEqual(secondDomainGroup.foundOn, ["catalog-two"]);
  assert.equal(secondDomainGroup.listings.length, 1);

  const alphaSkills = alphaGroup.listings.find(
    (listing) => listing.source === "skills.sh",
  );
  const alphaSecond = alphaGroup.listings.find(
    (listing) => listing.source === "catalog-two",
  );
  const betaSkills = betaGroup.listings.find(
    (listing) => listing.source === "skills.sh",
  );
  const betaSecond = betaGroup.listings.find(
    (listing) => listing.source === "catalog-two",
  );
  const mergedDomain = domainGroup.listings[0];

  // Each originating skills.sh listing is preserved unchanged through merge.
  assert.deepEqual(alphaSkills, preMergeSkills.officialRepo);
  assert.deepEqual(betaSkills, preMergeSkills.siblingRepo);
  assert.deepEqual(mergedDomain, preMergeSkills.domainOnly);

  // Official evidence stays attributable only to its originating listing.
  if (expectedSkillsShOfficial.alpha) {
    assert.deepEqual(alphaSkills.official, { basis: OFFICIAL_BASIS });
  } else {
    assert.equal(Object.hasOwn(alphaSkills, "official"), false);
  }
  assert.equal(Object.hasOwn(alphaSecond, "official"), false);

  if (expectedSkillsShOfficial.beta) {
    assert.deepEqual(betaSkills.official, { basis: OFFICIAL_BASIS });
  } else {
    assert.equal(Object.hasOwn(betaSkills, "official"), false);
  }
  assert.deepEqual(betaSecond.official, { basis: "catalog-two fixture claim" });

  // Domain result never acquires provider, repo, or official data.
  assertDomainListingHasNoProviderData(mergedDomain);
}

test("explicit repository list marks only the listed repo across both row orders and preserves attribution on merge", async () => {
  const repoOnlyOfficial = {
    owners: [],
    repos: ["  GITHUB.COM/example-org/ALPHA-SKILLS  ", "docs.example-org.test"],
  };

  const forwardRaw = await runConnector(FORWARD_ROWS, repoOnlyOfficial);
  const reversedRaw = await runConnector(REVERSED_ROWS, repoOnlyOfficial);

  const forwardSnapshot = structuredClone(findSkillsShByKind(forwardRaw));
  const reversedSnapshot = structuredClone(findSkillsShByKind(reversedRaw));

  for (const snapshot of [forwardSnapshot, reversedSnapshot]) {
    assert.equal(snapshot.officialRepo.provider, "Example-Org");
    assert.equal(snapshot.officialRepo.repo, OFFICIAL_REPO_LOWER);
    assert.deepEqual(snapshot.officialRepo.official, { basis: OFFICIAL_BASIS });
    assertNoManufacturedSkillsShFields(snapshot.officialRepo);

    assert.equal(snapshot.siblingRepo.provider, "eXaMpLe-OrG");
    assert.equal(snapshot.siblingRepo.repo, SIBLING_REPO_LOWER);
    assert.equal(Object.hasOwn(snapshot.siblingRepo, "official"), false);
    assertNoManufacturedSkillsShFields(snapshot.siblingRepo);

    assertDomainListingHasNoProviderData(snapshot.domainOnly);
  }

  const secondSource = createSecondSourceListings();
  const mergedForward = mergeListings([...forwardRaw, ...secondSource]);
  const mergedReversed = mergeListings([...secondSource, ...reversedRaw]);

  assert.deepEqual(mergedForward, mergedReversed);

  assertMergedGroupAttribution(mergedForward, forwardSnapshot, {
    alpha: true,
    beta: false,
  });
  assertMergedGroupAttribution(mergedReversed, reversedSnapshot, {
    alpha: true,
    beta: false,
  });
});

test("owner-level official list marks both sibling repos across both row orders while keeping domain row unattributed", async () => {
  const ownerOfficial = {
    owners: ["  EXAMPLE-ORG  ", "docs.example-org.test"],
    repos: [],
  };

  const forwardRaw = await runConnector(FORWARD_ROWS, ownerOfficial);
  const reversedRaw = await runConnector(REVERSED_ROWS, ownerOfficial);

  const forwardSnapshot = structuredClone(findSkillsShByKind(forwardRaw));
  const reversedSnapshot = structuredClone(findSkillsShByKind(reversedRaw));

  for (const snapshot of [forwardSnapshot, reversedSnapshot]) {
    assert.equal(snapshot.officialRepo.provider, "Example-Org");
    assert.equal(snapshot.officialRepo.repo, OFFICIAL_REPO_LOWER);
    assert.deepEqual(snapshot.officialRepo.official, { basis: OFFICIAL_BASIS });
    assertNoManufacturedSkillsShFields(snapshot.officialRepo);

    assert.equal(snapshot.siblingRepo.provider, "eXaMpLe-OrG");
    assert.equal(snapshot.siblingRepo.repo, SIBLING_REPO_LOWER);
    assert.deepEqual(snapshot.siblingRepo.official, { basis: OFFICIAL_BASIS });
    assertNoManufacturedSkillsShFields(snapshot.siblingRepo);

    assertDomainListingHasNoProviderData(snapshot.domainOnly);
  }

  const secondSource = createSecondSourceListings();
  const mergedForward = mergeListings([...forwardRaw, ...secondSource]);
  const mergedReversed = mergeListings([...secondSource, ...reversedRaw]);

  assert.deepEqual(mergedForward, mergedReversed);

  assertMergedGroupAttribution(mergedForward, forwardSnapshot, {
    alpha: true,
    beta: true,
  });
  assertMergedGroupAttribution(mergedReversed, reversedSnapshot, {
    alpha: true,
    beta: true,
  });
});
