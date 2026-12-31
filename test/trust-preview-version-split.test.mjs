import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { previewTrustCoverage } from "../packages/picker/src/trust-coverage-preview.ts";
import {
  groupTrustPreviewByVersion,
  trustPreviewVersionSplitView,
  verifyVersionSplitAgainstPreview,
} from "../packages/picker/src/trust-preview-version-split.ts";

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
    sources: ["site-alpha"],
    scan: "passed",
    ...overrides,
  };
}

test("selected source that lists only the older version never treats another site's version as evidence", () => {
  const proposal = {
    reviewId: "rev-source-split",
    scope: "source",
    subjectId: "site-alpha",
    subjectName: "site-alpha",
  };
  const olderOnSelected = listing({
    listingId: "old-alpha",
    version: "1.0.0",
    sources: ["site-alpha"],
  });
  const newerOnOther = listing({
    listingId: "new-beta",
    version: "2.0.0",
    sources: ["site-beta"],
  });
  const snapshot = structuredClone([olderOnSelected, newerOnOther]);

  const preview = previewTrustCoverage(proposal, [
    olderOnSelected,
    newerOnOther,
  ]);
  const split = groupTrustPreviewByVersion(proposal, [
    olderOnSelected,
    newerOnOther,
  ]);

  assert.deepEqual([olderOnSelected, newerOnOther], snapshot);
  assert.deepEqual(verifyVersionSplitAgainstPreview(split, preview), {
    ok: true,
    mismatches: [],
  });
  assert.equal(split.counts.groups, 1);
  assert.equal(split.counts.splitGroups, 1);
  assert.equal(split.counts.covered, 1);
  assert.equal(split.counts.paused, 0);
  assert.equal(split.counts.uncovered, 1);

  const [group] = split.groups;
  assert.equal(group.hasVersionSplit, true);
  assert.equal(group.hasSharedCommit, false);
  assert.deepEqual(
    group.coveredRows.map((row) => row.listingId),
    ["old-alpha"],
  );
  assert.deepEqual(group.pausedRows, []);
  assert.deepEqual(
    group.uncoveredRows.map((row) => row.listingId),
    ["new-beta"],
  );

  const alphaSummary = group.sourceSummaries.find(
    (s) => s.source === "site-alpha",
  );
  const betaSummary = group.sourceSummaries.find(
    (s) => s.source === "site-beta",
  );
  assert.deepEqual(alphaSummary.versions, ["1.0.0"]);
  assert.deepEqual(alphaSummary.coveredVersions, ["1.0.0"]);
  assert.deepEqual(alphaSummary.uncoveredVersions, []);
  assert.deepEqual(betaSummary.versions, ["2.0.0"]);
  assert.deepEqual(betaSummary.coveredVersions, []);
  assert.deepEqual(betaSummary.uncoveredVersions, ["2.0.0"]);

  const view = trustPreviewVersionSplitView(proposal, [
    olderOnSelected,
    newerOnOther,
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /Version split/);
  assert.match(html, /never treated as evidence for another site/);
  assert.match(html, /Anyone can be listed on site-alpha\./);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("keeps paused rows visible and strictly separate from uncovered and covered rows", () => {
  const proposal = {
    reviewId: "rev-paused",
    scope: "source",
    subjectId: "site-alpha",
    subjectName: "site-alpha",
  };
  const coveredRow = listing({
    listingId: "covered-v1",
    version: "1.0.0",
    sources: ["site-alpha"],
    scan: "passed",
  });
  const pausedWithinScope = listing({
    listingId: "paused-in-v2",
    version: "2.0.0",
    sources: ["site-alpha"],
    scan: "failed",
  });
  const pausedOutsideScope = listing({
    listingId: "paused-out-v2",
    version: "2.0.0",
    sources: ["site-beta"],
    scan: "failed",
  });
  const uncoveredRow = listing({
    listingId: "uncovered-v3",
    version: "3.0.0",
    sources: ["site-beta"],
    scan: "passed",
  });

  const listings = [
    coveredRow,
    pausedWithinScope,
    pausedOutsideScope,
    uncoveredRow,
  ];
  const preview = previewTrustCoverage(proposal, listings);
  const split = groupTrustPreviewByVersion(proposal, listings);

  assert.equal(verifyVersionSplitAgainstPreview(split, preview).ok, true);
  assert.equal(split.counts.covered, 1);
  assert.equal(split.counts.paused, 2);
  assert.equal(split.counts.pausedWithinScope, 1);
  assert.equal(split.counts.pausedOutsideScope, 1);
  assert.equal(split.counts.uncovered, 1);

  const [group] = split.groups;
  assert.deepEqual(
    group.coveredRows.map((row) => row.listingId),
    ["covered-v1"],
  );
  assert.deepEqual(
    group.pausedRows.map((row) => row.listingId),
    ["paused-in-v2", "paused-out-v2"],
  );
  assert.deepEqual(
    group.uncoveredRows.map((row) => row.listingId),
    ["uncovered-v3"],
  );

  const view = trustPreviewVersionSplitView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Paused \(separate from uncovered\)/);
  assert.match(html, /Paused \(within scope\)/);
  assert.match(html, /Paused \(outside scope\)/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("keeps a provider whose current evidence is unknown separate from verified coverage", () => {
  const proposal = {
    reviewId: "rev-provider-unknown",
    scope: "provider",
    subjectId: "acme",
    subjectName: "Acme",
  };
  const verifiedV1 = listing({
    listingId: "verified-v1",
    version: "1.0.0",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    sources: ["site-alpha"],
  });
  const unknownV2 = listing({
    listingId: "unknown-v2",
    version: "2.0.0",
    publisher: { status: "unknown" },
    sources: ["site-alpha", "site-beta"],
  });

  const listings = [verifiedV1, unknownV2];
  const preview = previewTrustCoverage(proposal, listings);
  const split = groupTrustPreviewByVersion(proposal, listings);

  assert.equal(verifyVersionSplitAgainstPreview(split, preview).ok, true);
  assert.equal(split.counts.covered, 1);
  assert.equal(split.counts.uncovered, 1);
  assert.equal(split.counts.unknownProvider, 1);

  const [group] = split.groups;
  assert.equal(group.hasUnknownProvider, true);
  assert.deepEqual(
    group.unknownProviderRows.map((row) => row.listingId),
    ["unknown-v2"],
  );
  assert.deepEqual(
    group.coveredRows.map((row) => row.listingId),
    ["verified-v1"],
  );
  assert.deepEqual(
    group.uncoveredRows.map((row) => row.listingId),
    ["unknown-v2"],
  );

  const alphaSummary = group.sourceSummaries.find(
    (s) => s.source === "site-alpha",
  );
  assert.deepEqual(alphaSummary.coveredVersions, ["1.0.0"]);
  assert.deepEqual(alphaSummary.uncoveredVersions, ["2.0.0"]);

  const view = trustPreviewVersionSplitView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Unknown provider/);
  assert.match(html, /unknown provider/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("handles exact skill selection and keeps different skill identities uncovered", () => {
  const proposal = {
    reviewId: "rev-skill",
    scope: "skill",
    subjectId: "github.com/acme/tools:skills/lint/SKILL.md",
    subjectName: "Lint helper",
  };
  const exactV1 = listing({
    listingId: "exact-v1",
    version: "1.0.0",
    sources: ["site-alpha"],
  });
  const exactV2 = listing({
    listingId: "exact-v2",
    version: "2.0.0",
    sources: ["site-beta"],
  });
  const otherSkillSameFolder = listing({
    listingId: "other-skill",
    skillId: "github.com/acme/tools:skills/lint/ALT.md",
    skillName: "Alternate lint",
    version: "2.0.0",
    sources: ["site-alpha"],
  });

  const listings = [exactV1, exactV2, otherSkillSameFolder];
  const preview = previewTrustCoverage(proposal, listings);
  const split = groupTrustPreviewByVersion(proposal, listings);

  assert.equal(verifyVersionSplitAgainstPreview(split, preview).ok, true);
  assert.equal(split.counts.groups, 1);
  assert.equal(split.counts.covered, 2);
  assert.equal(split.counts.uncovered, 1);
  assert.deepEqual(
    split.groups[0].uncoveredRows.map((row) => row.listingId),
    ["other-skill"],
  );

  const view = trustPreviewVersionSplitView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Skill trust has no extra scope warning\./);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("keeps two listings sharing one commit separate by site attribution", () => {
  const sharedCommit = "0123456789abcdef0123456789abcdef01234567";
  const proposal = {
    reviewId: "rev-shared-commit",
    scope: "source",
    subjectId: "site-alpha",
    subjectName: "site-alpha",
  };
  const onAlpha = listing({
    listingId: "shared-alpha",
    version: sharedCommit,
    sources: ["site-alpha"],
  });
  const onBeta = listing({
    listingId: "shared-beta",
    version: sharedCommit,
    sources: ["site-beta"],
  });

  const listings = [onAlpha, onBeta];
  const preview = previewTrustCoverage(proposal, listings);
  const split = groupTrustPreviewByVersion(proposal, listings);

  assert.equal(verifyVersionSplitAgainstPreview(split, preview).ok, true);
  assert.equal(split.counts.groups, 1);
  assert.equal(split.counts.splitGroups, 0);
  assert.equal(split.counts.sharedCommitGroups, 1);
  assert.equal(split.counts.covered, 1);
  assert.equal(split.counts.uncovered, 1);

  const [group] = split.groups;
  assert.equal(group.hasSharedCommit, true);
  assert.equal(group.hasVersionSplit, false);
  assert.equal(group.versions.length, 1);
  assert.equal(group.versions[0].sharedCommit, true);
  assert.equal(group.versions[0].listingCount, 2);
  assert.deepEqual(group.versions[0].coveredSources, ["site-alpha"]);
  assert.deepEqual(group.versions[0].uncoveredSources, ["site-beta"]);

  const view = trustPreviewVersionSplitView(proposal, listings);
  const html = renderNodes(view.body);
  assert.match(html, /Shared commit/);
  assert.match(html, /shared by 2 listings \(separate by source\)/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("detects mismatched outcomes when verifying against an original preview", () => {
  const proposal = {
    reviewId: "rev-mismatch",
    scope: "source",
    subjectId: "site-alpha",
    subjectName: "site-alpha",
  };
  const rowA = listing({
    listingId: "row-a",
    version: "1.0.0",
    sources: ["site-alpha"],
  });
  const rowB = listing({
    listingId: "row-b",
    version: "2.0.0",
    sources: ["site-beta"],
  });
  const split = groupTrustPreviewByVersion(proposal, [rowA, rowB]);
  const alteredPreview = previewTrustCoverage(proposal, [
    { ...rowA, scan: "failed" },
    rowB,
  ]);

  const check = verifyVersionSplitAgainstPreview(split, alteredPreview);
  assert.equal(check.ok, false);
  assert.ok(check.mismatches.length > 0);
  assert.match(check.mismatches.join(" "), /row-a/);
});

test("groups separate repository/folder pairs independently and normalizes trailing slashes", () => {
  const proposal = {
    reviewId: "rev-folders",
    scope: "provider",
    subjectId: "acme",
    subjectName: "Acme",
  };
  const folderASlash = listing({
    listingId: "a-1",
    repo: "github.com/acme/tools",
    path: "skills/lint/",
    version: "1.0.0",
  });
  const folderANoSlash = listing({
    listingId: "a-2",
    repo: "github.com/ACME/tools",
    path: "/skills/lint",
    version: "2.0.0",
  });
  const folderB = listing({
    listingId: "b-1",
    repo: "github.com/acme/tools",
    path: "skills/format",
    skillId: "github.com/acme/tools:skills/format/SKILL.md",
    skillName: "Format helper",
    version: "1.0.0",
  });

  const split = groupTrustPreviewByVersion(proposal, [
    folderASlash,
    folderANoSlash,
    folderB,
  ]);
  assert.equal(split.counts.groups, 2);
  assert.equal(split.counts.splitGroups, 1);
  assert.equal(split.groups[0].rows.length, 2);
  assert.equal(split.groups[1].rows.length, 1);
});

test("strips bidi and control characters from rendered view and rejects duplicate listingIds", () => {
  const proposal = {
    reviewId: "rev-bidi",
    scope: "source",
    subjectId: "site\u202e-alpha",
    subjectName: "site\u202e-alpha",
  };
  const unsafe = listing({
    listingId: "bidi-1",
    skillName: "Lint\u2066 helper",
    repo: "github.com/acme\u200f/tools",
    path: "skills/\u202elint",
    version: "1.0.0\u200e",
    sources: ["site\u202e-alpha"],
  });

  const view = trustPreviewVersionSplitView(proposal, [unsafe]);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /[\u202e\u2066\u200f\u200e]/u);
  assert.doesNotMatch(view.announcement, /[\u202e\u2066\u200f\u200e]/u);
  assert.deepEqual(accessibilityProblems(view), []);

  assert.throws(
    () => groupTrustPreviewByVersion(proposal, [unsafe, unsafe]),
    /Duplicate listingId/,
  );
});
