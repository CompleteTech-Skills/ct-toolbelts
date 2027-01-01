import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  groupTrustCoverageByUniqueSkill,
  trustCoverageUniqueSkillsView,
} from "../packages/picker/src/trust-coverage-unique-skills.ts";

function listing(overrides = {}) {
  return {
    listingId: "listing-1",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint",
    version: "1.0.0",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    commitOnDefaultBranch: true,
    sources: ["skills.sh"],
    scan: "passed",
    ...overrides,
  };
}

test("two listings for the same skill with different sources count as one distinct skill with some listings in scope", () => {
  const proposal = {
    reviewId: "review-source-two-listings",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  const onSelected = listing({
    listingId: "lint-skills-sh",
    sources: ["skills.sh"],
    scan: "passed",
  });
  const onOther = listing({
    listingId: "lint-skillsmp",
    sources: ["skillsmp"],
    scan: "passed",
  });
  const listings = [onSelected, onOther];
  const before = structuredClone(listings);

  const result = groupTrustCoverageByUniqueSkill(proposal, listings);
  assert.deepEqual(listings, before);
  assert.deepEqual(result.warning, {
    level: "strong",
    text: "Anyone can be listed on skills.sh.",
  });
  assert.equal(result.counts.totalListings, 2);
  assert.equal(result.counts.withinScopeListings, 1);
  assert.equal(result.counts.coveredListings, 1);
  assert.equal(result.counts.outsideScopeListings, 1);
  assert.equal(result.counts.distinctSkills, 1);
  assert.equal(result.counts.allInScopeSkills, 0);
  assert.equal(result.counts.someInScopeSkills, 1);
  assert.equal(result.counts.noneInScopeSkills, 0);
  assert.equal(result.counts.duplicateListingGap, 1);
  assert.equal(result.counts.withinScopeListingGap, 0);
  assert.equal(result.counts.skillsWithMultipleListings, 1);
  assert.equal(result.counts.allPaused, false);

  assert.equal(result.skills.length, 1);
  const skill = result.skills[0];
  assert.equal(skill.skillId, "github.com/acme/tools:skills/lint/SKILL.md");
  assert.equal(skill.scopeCoverage, "some");
  assert.equal(skill.listingCount, 2);
  assert.equal(skill.withinScopeCount, 1);
  assert.equal(skill.outsideScopeCount, 1);
  assert.equal(skill.pausedCount, 0);
  assert.deepEqual(skill.pausedVersions, []);
  assert.deepEqual(skill.sources, ["skills.sh", "skillsmp"]);
  assert.deepEqual(skill.matchedSources, ["skills.sh"]);
  assert.equal(skill.hasMultipleListings, true);
  assert.equal(skill.hasSharedDisplayName, false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.skills), true);
  assert.equal(Object.isFrozen(skill), true);

  const view = trustCoverageUniqueSkillsView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /class="error"/);
  assert.match(html, /Read-only/i);
  assert.match(html, /No trust has been saved/i);
  assert.match(html, /Some listings within scope/);
  assert.match(html, /2 listings represent 1 distinct skill/i);
  assert.match(html, /skills\.sh/);
  assert.match(html, /skillsmp/);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("different folders sharing the same display name remain distinct skills", () => {
  const proposal = {
    reviewId: "review-skill-same-name",
    scope: "skill",
    subjectId: "github.com/acme/tools:skills/lint-v1/SKILL.md",
    subjectName: "Lint helper",
  };
  const firstFolder = listing({
    listingId: "acme-lint-v1",
    skillId: "github.com/acme/tools:skills/lint-v1/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint-v1",
    sources: ["skills.sh"],
  });
  const secondFolder = listing({
    listingId: "acme-lint-v2",
    skillId: "github.com/acme/tools:skills/lint-v2/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint-v2",
    sources: ["skills.sh"],
  });
  const thirdOtherRepo = listing({
    listingId: "other-lint",
    skillId: "github.com/other/tools:skills/lint/SKILL.md",
    skillName: "lint helper",
    repo: "github.com/other/tools",
    path: "skills/lint",
    publisher: { status: "unknown" },
    sources: ["skillsmp"],
  });

  const result = groupTrustCoverageByUniqueSkill(proposal, [
    firstFolder,
    secondFolder,
    thirdOtherRepo,
  ]);
  assert.deepEqual(result.warning, { level: "none", text: null });
  assert.equal(result.counts.totalListings, 3);
  assert.equal(result.counts.distinctSkills, 3);
  assert.equal(result.counts.duplicateListingGap, 0);
  assert.equal(result.counts.allInScopeSkills, 1);
  assert.equal(result.counts.someInScopeSkills, 0);
  assert.equal(result.counts.noneInScopeSkills, 2);
  assert.equal(result.counts.sharedDisplayNameSkills, 3);
  assert.equal(result.counts.unknownProviderSkills, 1);

  assert.equal(result.skills[0].scopeCoverage, "all");
  assert.equal(result.skills[0].hasSharedDisplayName, true);
  assert.equal(result.skills[1].scopeCoverage, "none");
  assert.equal(result.skills[1].hasSharedDisplayName, true);
  assert.equal(result.skills[2].scopeCoverage, "none");
  assert.equal(result.skills[2].hasSharedDisplayName, true);
  assert.equal(result.skills[2].hasUnknownProvider, true);

  const view = trustCoverageUniqueSkillsView(proposal, [
    firstFolder,
    secondFolder,
    thirdOtherRepo,
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /Skill trust has no extra scope warning/);
  assert.match(html, /Shared display name/);
  assert.match(html, /skills\/lint-v1/);
  assert.match(html, /skills\/lint-v2/);
  assert.match(html, /github\.com\/other\/tools/);
  assert.match(html, /Unknown provider/);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("mixed versions report which listed versions would still pause while keeping provider warning", () => {
  const proposal = {
    reviewId: "review-provider-mixed-versions",
    scope: "provider",
    subjectId: "acme",
    subjectName: "Acme",
  };
  const v1Passed = listing({
    listingId: "deploy-v1-a",
    skillId: "github.com/acme/tools:skills/deploy/SKILL.md",
    skillName: "Deploy helper",
    path: "skills/deploy",
    version: "1.0.0",
    sources: ["skills.sh"],
    scan: "passed",
  });
  const v1Duplicate = listing({
    listingId: "deploy-v1-b",
    skillId: "github.com/acme/tools:skills/deploy/SKILL.md",
    skillName: "Deploy helper",
    path: "skills/deploy",
    version: "1.0.0",
    sources: ["skillsmp"],
    scan: "passed",
  });
  const v2Paused = listing({
    listingId: "deploy-v2",
    skillId: "github.com/acme/tools:skills/deploy/SKILL.md",
    skillName: "Deploy helper",
    path: "skills/deploy",
    version: "2.0.0",
    sources: ["skills.sh"],
    scan: "failed",
  });
  const v3OutsidePaused = listing({
    listingId: "deploy-v3-branch",
    skillId: "github.com/acme/tools:skills/deploy/SKILL.md",
    skillName: "Deploy helper",
    path: "skills/deploy",
    version: "3.0.0",
    commitOnDefaultBranch: false,
    sources: ["skills.sh"],
    scan: "failed",
  });
  const otherPassed = listing({
    listingId: "lint-v1",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    path: "skills/lint",
    version: "1.2.0",
    sources: ["skills.sh"],
    scan: "passed",
  });

  const listings = [
    v1Passed,
    v1Duplicate,
    v2Paused,
    v3OutsidePaused,
    otherPassed,
  ];
  const result = groupTrustCoverageByUniqueSkill(proposal, listings);
  assert.deepEqual(result.warning, {
    level: "confirm",
    text: "Confirm that you trust provider Acme.",
  });
  assert.equal(result.counts.totalListings, 5);
  assert.equal(result.counts.distinctSkills, 2);
  assert.equal(result.counts.duplicateListingGap, 3);
  assert.equal(result.counts.withinScopeListings, 4);
  assert.equal(result.counts.coveredListings, 3);
  assert.equal(result.counts.coveredPausedListings, 1);
  assert.equal(result.counts.outsideScopePausedListings, 1);
  assert.equal(result.counts.pausedListings, 2);
  assert.equal(result.counts.withinScopeListingGap, 2);
  assert.equal(result.counts.allInScopeSkills, 1);
  assert.equal(result.counts.someInScopeSkills, 1);
  assert.equal(result.counts.noneInScopeSkills, 0);
  assert.equal(result.counts.skillsWithPausedVersions, 1);
  assert.equal(result.counts.entirelyPausedSkills, 0);

  const deploy = result.skills[0];
  assert.equal(deploy.scopeCoverage, "some");
  assert.equal(deploy.listingCount, 4);
  assert.equal(deploy.withinScopeCount, 3);
  assert.equal(deploy.withinScopeUnpausedCount, 2);
  assert.equal(deploy.withinScopePausedCount, 1);
  assert.equal(deploy.outsideScopePausedCount, 1);
  assert.equal(deploy.allPaused, false);
  assert.deepEqual(deploy.versions, ["1.0.0", "2.0.0", "3.0.0"]);
  assert.deepEqual(deploy.coveredVersions, ["1.0.0"]);
  assert.deepEqual(deploy.pausedVersions, ["2.0.0", "3.0.0"]);
  assert.deepEqual(deploy.withinScopePausedVersions, ["2.0.0"]);
  assert.deepEqual(deploy.outsideScopePausedVersions, ["3.0.0"]);
  assert.equal(deploy.entries[2].decision?.outcome, "paused");
  assert.equal(deploy.entries[3].decision?.outcome, "paused");

  const lint = result.skills[1];
  assert.equal(lint.scopeCoverage, "all");
  assert.deepEqual(lint.pausedVersions, []);
  assert.deepEqual(lint.coveredVersions, ["1.2.0"]);

  const view = trustCoverageUniqueSkillsView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Confirm that you trust provider Acme\./);
  assert.match(html, /2\.0\.0/);
  assert.match(html, /3\.0\.0/);
  assert.match(html, /coverage alone cannot clear a paused item/i);
  assert.match(html, /Within-scope listings: 4 \(covering 2 distinct skills/i);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("entirely paused selection keeps every listing paused and never reports cleared coverage", () => {
  const proposal = {
    reviewId: "review-source-all-paused",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  const a1 = listing({
    listingId: "a1",
    skillId: "github.com/acme/tools:skills/alpha/SKILL.md",
    skillName: "Alpha",
    path: "skills/alpha",
    version: "1.0.0",
    sources: ["skills.sh"],
    scan: "failed",
  });
  const a2 = listing({
    listingId: "a2",
    skillId: "github.com/acme/tools:skills/alpha/SKILL.md",
    skillName: "Alpha",
    path: "skills/alpha",
    version: "1.1.0",
    sources: ["skills.sh", "skillsmp"],
    scan: "failed",
  });
  const b1 = listing({
    listingId: "b1",
    skillId: "github.com/acme/tools:skills/beta/SKILL.md",
    skillName: "Beta",
    path: "skills/beta",
    version: "2.0.0",
    sources: ["skillsmp"],
    scan: "failed",
  });

  const listings = [a1, a2, b1];
  const result = groupTrustCoverageByUniqueSkill(proposal, listings);
  assert.deepEqual(result.warning, {
    level: "strong",
    text: "Anyone can be listed on skills.sh.",
  });
  assert.equal(result.counts.totalListings, 3);
  assert.equal(result.counts.distinctSkills, 2);
  assert.equal(result.counts.coveredListings, 0);
  assert.equal(result.counts.coveredPausedListings, 2);
  assert.equal(result.counts.outsideScopePausedListings, 1);
  assert.equal(result.counts.pausedListings, 3);
  assert.equal(result.counts.allPaused, true);
  assert.equal(result.counts.entirelyPausedSkills, 2);
  assert.equal(result.counts.allInScopeSkills, 1);
  assert.equal(result.counts.noneInScopeSkills, 1);

  assert.equal(result.skills[0].scopeCoverage, "all");
  assert.equal(result.skills[0].allPaused, true);
  assert.deepEqual(result.skills[0].coveredVersions, []);
  assert.deepEqual(result.skills[0].pausedVersions, ["1.0.0", "1.1.0"]);
  assert.deepEqual(result.skills[0].withinScopePausedVersions, [
    "1.0.0",
    "1.1.0",
  ]);
  assert.equal(result.skills[1].scopeCoverage, "none");
  assert.equal(result.skills[1].allPaused, true);
  assert.deepEqual(result.skills[1].outsideScopePausedVersions, ["2.0.0"]);

  const view = trustCoverageUniqueSkillsView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /All listings paused/);
  assert.match(html, /0 unpaused/);
  assert.match(html, /1\.0\.0, 1\.1\.0/);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("rejects invalid proposals and duplicate listing IDs without side effects", () => {
  const validProposal = {
    reviewId: "review-invalid",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  assert.throws(
    () =>
      groupTrustCoverageByUniqueSkill({ ...validProposal, scope: "belt" }, [
        listing(),
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      groupTrustCoverageByUniqueSkill(validProposal, [listing(), listing()]),
    TypeError,
  );
  assert.throws(
    () =>
      trustCoverageUniqueSkillsView(validProposal, [
        listing({ sources: ["skills.sh", "skills.sh"] }),
      ]),
    TypeError,
  );
});

test("handles an empty shortlist cleanly", () => {
  const proposal = {
    reviewId: "review-empty",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  const result = groupTrustCoverageByUniqueSkill(proposal, []);
  assert.equal(result.counts.totalListings, 0);
  assert.equal(result.counts.distinctSkills, 0);
  assert.equal(result.counts.duplicateListingGap, 0);
  assert.equal(result.counts.allPaused, false);
  assert.deepEqual(result.skills, []);

  const view = trustCoverageUniqueSkillsView(proposal, []);
  const html = renderNodes(view.body);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /No listings to group/i);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});
