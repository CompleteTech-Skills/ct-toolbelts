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

const sourceProposal = {
  reviewId: "rev-verify",
  scope: "source",
  subjectId: "site-alpha",
  subjectName: "site-alpha",
};

test("repeated version labels stay separate by site without claiming a shared commit", () => {
  for (const version of ["1.0.0", "abcdef0", "z".repeat(40)]) {
    const listings = [
      listing({ listingId: "alpha", version }),
      listing({ listingId: "beta", version, sources: ["site-beta"] }),
    ];
    const split = groupTrustPreviewByVersion(sourceProposal, listings);
    const [group] = split.groups;
    const [summary] = group.versions;
    assert.equal(summary.sharedCommit, false);
    assert.equal(group.hasSharedCommit, false);
    assert.equal(split.counts.sharedCommitGroups, 0);
    assert.deepEqual(summary.coveredListingIds, ["alpha"]);
    assert.deepEqual(summary.uncoveredListingIds, ["beta"]);

    const html = renderNodes(
      trustPreviewVersionSplitView(sourceProposal, listings).body,
    );
    assert.match(html, /Shared version/);
    assert.match(html, /shared by 2 listings \(separate by source\)/);
    assert.doesNotMatch(html, /Shared commit/);
    assert.match(html, /Groups with shared commits: 0/);
  }
});

test("a folder can have both a repeated label and a shared full 64-digit commit", () => {
  const listings = ["1.0.0", "ab".repeat(32)].flatMap((version) =>
    ["site-alpha", "site-beta"].map((site) =>
      listing({ listingId: version + site, version, sources: [site] }),
    ),
  );
  const split = groupTrustPreviewByVersion(sourceProposal, listings);
  assert.deepEqual(
    split.groups[0].versions.map((v) => v.sharedCommit),
    [false, true],
  );
  assert.equal(split.counts.sharedCommitGroups, 1);
  const html = renderNodes(
    trustPreviewVersionSplitView(sourceProposal, listings).body,
  );
  assert.match(html, /Shared version/);
  assert.match(html, /Shared commit/);
});

function verificationFixture() {
  const listings = [
    listing({ listingId: "covered" }),
    listing({
      listingId: "paused",
      scan: "failed",
      publisher: { status: "unknown" },
    }),
    listing({ listingId: "uncovered", sources: ["site-beta"] }),
  ];
  const split = groupTrustPreviewByVersion(sourceProposal, listings);
  const [group] = split.groups;
  const [covered, paused, uncovered] = group.rows;
  return { split, group, covered, paused, uncovered };
}

test("the displayed buckets must contain each preview listing once under its own status", () => {
  const { split, group, covered, paused, uncovered } = verificationFixture();
  for (const [reason, changes] of [
    ["moved failed scan", { coveredRows: [covered, paused], pausedRows: [] }],
    ["swapped statuses", { coveredRows: [paused], pausedRows: [covered] }],
    [
      "duplicate replacing a failed scan",
      { coveredRows: [covered, covered], pausedRows: [] },
    ],
    ["missing failed scan", { pausedRows: [] }],
    ["uncovered replaced", { uncoveredRows: [covered] }],
    ["duplicate in all rows", { rows: [paused, paused, uncovered] }],
  ]) {
    const check = verifyVersionSplitAgainstPreview({
      ...split,
      groups: [{ ...group, ...changes }],
    });
    assert.equal(check.ok, false, reason);
    assert.ok(check.mismatches.length > 0, reason);
  }
});

test("a duplicate cannot hide a missing listing within the same status bucket", () => {
  const split = groupTrustPreviewByVersion(sourceProposal, [
    listing({ listingId: "first" }),
    listing({ listingId: "second" }),
  ]);
  const [group] = split.groups;
  const [first] = group.coveredRows;
  const check = verifyVersionSplitAgainstPreview({
    ...split,
    groups: [{ ...group, coveredRows: [first, first] }],
  });
  assert.equal(check.ok, false);
  assert.match(check.mismatches.join(" "), /first/);
  assert.match(check.mismatches.join(" "), /second/);
});

test("unknown providers must also appear exactly once in their own overlapping set", () => {
  const { split, group, covered, paused } = verificationFixture();
  assert.deepEqual(group.unknownProviderRows, [paused]);
  assert.equal(
    verifyVersionSplitAgainstPreview(structuredClone(split), split.preview).ok,
    true,
  );
  for (const changes of [
    { unknownProviderRows: [] },
    { unknownProviderRows: [covered] },
    { unknownProviderRows: [paused, paused] },
    { unknownProviderRows: [{ ...paused, paused: false }] },
    { hasUnknownProvider: false },
  ]) {
    assert.equal(
      verifyVersionSplitAgainstPreview({
        ...split,
        groups: [{ ...group, ...changes }],
      }).ok,
      false,
    );
  }
});

test("verifies displayed fields even when the original group rows are unchanged", () => {
  const { split, group, covered } = verificationFixture();
  const { entry } = covered;
  for (const changes of [
    { status: "paused" },
    { withinScope: false },
    { paused: true },
    { version: "2.0.0" },
    { sources: ["site-beta"] },
    { matchedSources: [] },
    { providerIdentity: "unknown" },
    { entry: { ...entry, explanation: "Different explanation" } },
    { entry: { ...entry, decision: null } },
  ]) {
    const coveredRows = [{ ...covered, ...changes }];
    const check = verifyVersionSplitAgainstPreview({
      ...split,
      groups: [{ ...group, coveredRows }],
    });
    assert.equal(check.ok, false, JSON.stringify(changes));
    assert.match(check.mismatches.join(" "), /covered/);
  }
});

test("reusing a listing ID and outcome cannot substitute another skill or publisher", () => {
  const split = groupTrustPreviewByVersion(sourceProposal, [listing()]);
  for (const changes of [
    {
      path: "skills/format",
      skillId: "github.com/acme/tools:skills/format/SKILL.md",
    },
    { skillId: "github.com/acme/tools:skills/lint/ALT.md" },
    { repo: "github.com/acme/other" },
    { skillName: "Another helper" },
    { publisher: { status: "official", providerId: "other", name: "Other" } },
  ]) {
    const preview = previewTrustCoverage(sourceProposal, [listing(changes)]);
    assert.equal(
      verifyVersionSplitAgainstPreview(split, preview).ok,
      false,
      JSON.stringify(changes),
    );
  }
});

test("each displayed entry must identify the listing and skill from the preview", () => {
  const { split, group, covered } = verificationFixture();
  for (const changes of [
    { listingId: "other" },
    { skillId: "different-skill" },
    { skillName: "Different name" },
    { repo: "github.com/acme/other" },
    { path: "skills/format" },
    { publisher: { ...covered.entry.listing.publisher, name: "Other" } },
  ]) {
    const entry = {
      ...covered.entry,
      listing: { ...covered.entry.listing, ...changes },
    };
    const coveredRows = [{ ...covered, entry }];
    assert.equal(
      verifyVersionSplitAgainstPreview({
        ...split,
        groups: [{ ...group, coveredRows }],
      }).ok,
      false,
      JSON.stringify(changes),
    );
  }
});

test("group keys, headings and bucket membership must agree with the preview folder", () => {
  const split = groupTrustPreviewByVersion(sourceProposal, [
    listing(),
    listing({
      listingId: "other",
      path: "skills/format",
      skillId: "github.com/acme/tools:skills/format/SKILL.md",
    }),
  ]);
  const [lint, format] = split.groups;
  for (const changes of [
    { groupKey: format.groupKey },
    { repo: "github.com/acme/other" },
    { path: format.path },
    { groupKey: format.groupKey, path: format.path },
  ]) {
    const groups = [{ ...lint, ...changes }, format];
    assert.equal(
      verifyVersionSplitAgainstPreview({ ...split, groups }).ok,
      false,
      JSON.stringify(changes),
    );
  }
  const groups = [
    { ...lint, coveredRows: format.coveredRows },
    { ...format, coveredRows: lint.coveredRows },
  ];
  assert.equal(
    verifyVersionSplitAgainstPreview({ ...split, groups }).ok,
    false,
  );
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
  assert.equal(verifyVersionSplitAgainstPreview(split).ok, true);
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
