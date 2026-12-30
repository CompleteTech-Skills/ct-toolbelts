import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  previewTrustCoverage,
  trustCoveragePreviewView,
} from "../packages/picker/src/trust-coverage-preview.ts";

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

test("skill trust shows no extra warning and separates matching names with different owners", () => {
  const proposal = {
    reviewId: "review-skill-1",
    scope: "skill",
    subjectId: "github.com/acme/tools:skills/lint/SKILL.md",
    subjectName: "Lint helper",
  };
  const acme = listing({
    listingId: "acme-lint",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    sources: ["skills.sh"],
  });
  const otherOwner = listing({
    listingId: "other-lint",
    skillId: "github.com/other/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/other/tools",
    publisher: { status: "official", providerId: "other", name: "Other Org" },
    sources: ["skills.sh"],
  });
  const unknownOwner = listing({
    listingId: "unknown-lint",
    skillId: "github.com/mystery/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/mystery/tools",
    publisher: { status: "unknown" },
    sources: ["skills.sh"],
  });

  const preview = previewTrustCoverage(proposal, [
    acme,
    otherOwner,
    unknownOwner,
  ]);
  assert.deepEqual(preview.warning, { level: "none", text: null });
  assert.equal(preview.counts.covered, 1);
  assert.equal(preview.counts.outsideScope, 2);
  assert.equal(preview.counts.unknownProvider, 1);
  assert.equal(preview.items[0].withinScope, true);
  assert.equal(preview.items[1].withinScope, false);
  assert.equal(preview.items[2].withinScope, false);
  assert.equal(preview.items[2].providerIdentity, "unknown");

  const view = trustCoveragePreviewView(proposal, [
    acme,
    otherOwner,
    unknownOwner,
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /Read-only preview/);
  assert.match(html, /No trust has been saved/);
  assert.match(html, /Skill trust has no extra scope warning/);
  assert.match(html, /github\.com\/acme\/tools/);
  assert.match(html, /github\.com\/other\/tools/);
  assert.match(html, /Unknown provider identity/);
  assert.match(html, /coverage alone cannot clear a paused item/i);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("same skill on two sites distinguishes multiple source attributions from lacking the selected source", () => {
  const proposal = {
    reviewId: "review-source-1",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  const bothSites = listing({
    listingId: "both-sites",
    sources: ["skills.sh", "skillsmp"],
  });
  const onlySelected = listing({
    listingId: "only-selected",
    skillId: "github.com/acme/tools:skills/format/SKILL.md",
    skillName: "Format helper",
    path: "skills/format",
    sources: ["skills.sh"],
  });
  const onlyOther = listing({
    listingId: "only-other",
    skillId: "github.com/acme/tools:skills/check/SKILL.md",
    skillName: "Check helper",
    path: "skills/check",
    sources: ["skillsmp"],
  });
  const multipleOther = listing({
    listingId: "multiple-other",
    skillId: "github.com/acme/tools:skills/audit/SKILL.md",
    skillName: "Audit helper",
    path: "skills/audit",
    sources: ["skillsmp", "agentskill.sh"],
  });
  const noSource = listing({
    listingId: "no-source",
    skillId: "github.com/acme/tools:skills/docs/SKILL.md",
    skillName: "Docs helper",
    path: "skills/docs",
    sources: [],
  });

  const listings = [
    bothSites,
    onlySelected,
    onlyOther,
    multipleOther,
    noSource,
  ];
  const preview = previewTrustCoverage(proposal, listings);
  assert.deepEqual(preview.warning, {
    level: "strong",
    text: "Anyone can be listed on skills.sh.",
  });
  assert.equal(preview.counts.covered, 2);
  assert.equal(preview.counts.outsideScope, 3);
  assert.equal(preview.counts.multipleSources, 2);
  assert.equal(preview.counts.lackingSelectedSource, 3);
  assert.equal(preview.items[0].sourceAttribution, "multiple-with-selected");
  assert.equal(preview.items[1].sourceAttribution, "single-selected");
  assert.equal(preview.items[2].sourceAttribution, "missing-selected");
  assert.equal(preview.items[3].sourceAttribution, "multiple-without-selected");
  assert.equal(preview.items[4].sourceAttribution, "missing-selected");

  const view = trustCoveragePreviewView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /Multiple sources \(includes selected\)/);
  assert.match(html, /Multiple sources \(lacks selected\)/);
  assert.match(html, /Lacks selected source/);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("provider trust shows confirm warning, keeps unknown providers separate, and mixed shortlist keeps paused item paused", () => {
  const proposal = {
    reviewId: "review-provider-1",
    scope: "provider",
    subjectId: "acme",
    subjectName: "Acme",
  };
  const verifiedOk = listing({
    listingId: "verified-ok",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    scan: "passed",
  });
  const verifiedPaused = listing({
    listingId: "verified-paused",
    skillId: "github.com/acme/tools:skills/deploy/SKILL.md",
    skillName: "Deploy helper",
    path: "skills/deploy",
    scan: "failed",
  });
  const unofficial = listing({
    listingId: "unofficial",
    skillId: "github.com/fork/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/fork/tools",
    publisher: { status: "unofficial" },
    scan: "passed",
  });
  const nonDefaultBranch = listing({
    listingId: "non-default",
    skillId: "github.com/acme/tools:skills/beta/SKILL.md",
    skillName: "Beta helper",
    path: "skills/beta",
    commitOnDefaultBranch: false,
    scan: "passed",
  });
  const unknownProvider = listing({
    listingId: "unknown-provider",
    skillId: "github.com/anon/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/anon/tools",
    publisher: { status: "unknown" },
    scan: "passed",
  });
  const outsidePaused = listing({
    listingId: "outside-paused",
    skillId: "github.com/other/tools:skills/run/SKILL.md",
    skillName: "Run helper",
    repo: "github.com/other/tools",
    publisher: { status: "official", providerId: "other", name: "Other" },
    scan: "failed",
  });

  const listings = [
    verifiedOk,
    verifiedPaused,
    unofficial,
    nonDefaultBranch,
    unknownProvider,
    outsidePaused,
  ];
  const before = structuredClone(listings);
  const preview = previewTrustCoverage(proposal, listings);

  assert.deepEqual(listings, before);
  assert.deepEqual(preview.warning, {
    level: "confirm",
    text: "Confirm that you trust provider Acme.",
  });
  assert.equal(preview.counts.total, 6);
  assert.equal(preview.counts.covered, 1);
  assert.equal(preview.counts.coveredPaused, 1);
  assert.equal(preview.counts.outsideScope, 3);
  assert.equal(preview.counts.outsideScopePaused, 1);
  assert.equal(preview.counts.unknownProvider, 1);

  assert.equal(preview.items[1].withinScope, true);
  assert.equal(preview.items[1].paused, true);
  assert.equal(preview.items[1].decision?.outcome, "paused");
  assert.match(
    preview.items[1].explanation,
    /coverage alone cannot clear a paused item/i,
  );

  assert.equal(preview.items[4].withinScope, false);
  assert.equal(preview.items[4].providerIdentity, "unknown");

  const view = trustCoveragePreviewView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Confirm that you trust provider Acme\./);
  assert.match(html, /Within scope, but paused/);
  assert.match(html, /Unknown provider identity/);
  assert.match(html, /Deploy helper/);
  assert.match(html, /coverage alone cannot clear a paused item/i);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("rejects invalid proposals, duplicate listing IDs, and duplicate sources without side effects", () => {
  const validProposal = {
    reviewId: "review-1",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  assert.throws(
    () =>
      previewTrustCoverage({ ...validProposal, scope: "belt" }, [listing()]),
    TypeError,
  );
  assert.throws(
    () => previewTrustCoverage(validProposal, [listing(), listing()]),
    TypeError,
  );
  assert.throws(
    () =>
      previewTrustCoverage(validProposal, [
        listing({ sources: ["skills.sh", "skills.sh"] }),
      ]),
    TypeError,
  );
});

test("disabled scan under source or provider scope stays approval-required", () => {
  const proposal = {
    reviewId: "review-source-disabled",
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
  };
  const unscanned = listing({ scan: "disabled" });
  const preview = previewTrustCoverage(proposal, [unscanned]);
  assert.equal(preview.items[0].withinScope, true);
  assert.equal(preview.items[0].paused, false);
  assert.equal(preview.items[0].decision?.outcome, "approval-required");
  assert.match(preview.items[0].explanation, /explicit approval/i);
});
