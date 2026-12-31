import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareTrustScopesSideBySide,
  trustScopeSideBySideView,
} from "../packages/picker/src/trust-scope-side-by-side.ts";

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

function proposals(overrides = {}) {
  return {
    skill: {
      reviewId: "review-side-by-side",
      scope: "skill",
      subjectId: "github.com/acme/tools:skills/lint/SKILL.md",
      subjectName: "Lint helper",
    },
    provider: {
      reviewId: "review-side-by-side",
      scope: "provider",
      subjectId: "acme",
      subjectName: "Acme",
    },
    source: {
      reviewId: "review-side-by-side",
      scope: "source",
      subjectId: "skills.sh",
      subjectName: "skills.sh",
    },
    ...overrides,
  };
}

test("separates unique and shared coverage, retains warnings, and compares stable listing IDs across matching names", () => {
  const sharedAllThree = listing({
    listingId: "acme-lint-main",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    sources: ["skills.sh"],
  });
  const sameNameSourceOnly = listing({
    listingId: "fork-lint-mirror",
    skillId: "github.com/fork/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/fork/tools",
    publisher: { status: "unofficial" },
    sources: ["skills.sh"],
  });
  const providerOnly = listing({
    listingId: "acme-format-other-source",
    skillId: "github.com/acme/tools:skills/format/SKILL.md",
    skillName: "Format helper",
    path: "skills/format",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    sources: ["skillsmp"],
  });
  const skillOnly = listing({
    listingId: "acme-lint-branch",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    path: "skills/lint",
    commitOnDefaultBranch: false,
    sources: ["skillsmp"],
  });

  const shortlist = [
    sharedAllThree,
    sameNameSourceOnly,
    providerOnly,
    skillOnly,
  ];
  const before = structuredClone(shortlist);
  const result = compareTrustScopesSideBySide(proposals(), shortlist);

  assert.deepEqual(shortlist, before);
  assert.deepEqual(result.warnings.skill, { level: "none", text: null });
  assert.deepEqual(result.warnings.provider, {
    level: "confirm",
    text: "Confirm that you trust provider Acme.",
  });
  assert.deepEqual(result.warnings.source, {
    level: "strong",
    text: "Anyone can be listed on skills.sh.",
  });

  assert.equal(result.counts.total, 4);
  assert.equal(result.counts.ordinary.shared, 1);
  assert.equal(result.counts.ordinary.sourceOnly, 1);
  assert.equal(result.counts.ordinary.providerOnly, 1);
  assert.equal(result.counts.ordinary.skillOnly, 1);
  assert.equal(result.counts.ordinary.none, 0);
  assert.equal(result.counts.pausedTotal, 0);

  assert.deepEqual(
    result.ordinary.shared.map((item) => item.listingId),
    ["acme-lint-main"],
  );
  assert.deepEqual(result.ordinary.shared[0].coveredByScopes, [
    "skill",
    "provider",
    "source",
  ]);
  assert.deepEqual(
    result.ordinary.sourceOnly.map((item) => item.listingId),
    ["fork-lint-mirror"],
  );
  assert.deepEqual(
    result.ordinary.providerOnly.map((item) => item.listingId),
    ["acme-format-other-source"],
  );
  assert.deepEqual(
    result.ordinary.skillOnly.map((item) => item.listingId),
    ["acme-lint-branch"],
  );

  const view = trustScopeSideBySideView(proposals(), shortlist);
  const html = renderNodes(view.body);
  assert.match(html, /Read-only preview/);
  assert.match(html, /No trust has been saved/);
  assert.match(html, /Skill trust has no extra scope warning/);
  assert.match(html, /Confirm that you trust provider Acme\./);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /acme-lint-main/);
  assert.match(html, /fork-lint-mirror/);
  assert.match(html, /acme-lint-branch/);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("handles a listing from several sources, an unknown publisher, and a paused fixture separately", () => {
  const multiSource = listing({
    listingId: "multi-source-item",
    skillId: "github.com/other/tools:skills/check/SKILL.md",
    skillName: "Check helper",
    repo: "github.com/other/tools",
    publisher: { status: "official", providerId: "other", name: "Other Org" },
    sources: ["skills.sh", "skillsmp"],
    scan: "passed",
  });
  const unknownPublisher = listing({
    listingId: "unknown-publisher-item",
    skillId: "github.com/anon/tools:skills/run/SKILL.md",
    skillName: "Run helper",
    repo: "github.com/anon/tools",
    publisher: { status: "unknown" },
    sources: ["skillsmp"],
    scan: "passed",
  });
  const pausedFixture = listing({
    listingId: "paused-item",
    skillId: "github.com/acme/tools:skills/deploy/SKILL.md",
    skillName: "Deploy helper",
    path: "skills/deploy",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    sources: ["skills.sh"],
    scan: "failed",
  });

  const result = compareTrustScopesSideBySide(proposals(), [
    multiSource,
    unknownPublisher,
    pausedFixture,
  ]);

  assert.equal(result.counts.multipleSources, 1);
  assert.equal(result.counts.unknownProvider, 1);
  assert.equal(result.counts.pausedTotal, 1);

  assert.equal(result.ordinary.sourceOnly.length, 1);
  assert.equal(result.ordinary.sourceOnly[0].listingId, "multi-source-item");
  assert.equal(result.ordinary.sourceOnly[0].multipleSources, true);

  assert.equal(result.ordinary.none.length, 1);
  assert.equal(result.ordinary.none[0].listingId, "unknown-publisher-item");
  assert.equal(result.ordinary.none[0].providerIdentity, "unknown");

  assert.equal(result.paused.shared.length, 1);
  assert.equal(result.paused.shared[0].listingId, "paused-item");
  assert.equal(result.paused.shared[0].paused, true);
  assert.deepEqual(result.paused.shared[0].coveredByScopes, [
    "provider",
    "source",
  ]);
  assert.equal(result.ordinary.shared.length, 0);

  const view = trustScopeSideBySideView(proposals(), [
    multiSource,
    unknownPublisher,
    pausedFixture,
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /Multiple sources/);
  assert.match(html, /Unknown provider/);
  assert.match(html, /Paused items within trust scopes/);
  assert.match(html, /paused-item/);
  assert.match(html, /coverage alone cannot clear a paused item/i);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("handles an empty shortlist cleanly without side effects", () => {
  const result = compareTrustScopesSideBySide(proposals(), []);

  assert.equal(result.counts.total, 0);
  assert.equal(result.counts.pausedTotal, 0);
  assert.equal(result.counts.multipleSources, 0);
  assert.equal(result.counts.unknownProvider, 0);
  assert.deepEqual(result.ordinary.skillOnly, []);
  assert.deepEqual(result.ordinary.providerOnly, []);
  assert.deepEqual(result.ordinary.sourceOnly, []);
  assert.deepEqual(result.ordinary.shared, []);
  assert.deepEqual(result.ordinary.none, []);
  assert.deepEqual(result.items, []);

  const view = trustScopeSideBySideView(proposals(), []);
  const html = renderNodes(view.body);
  assert.match(html, /Shortlist listings: 0/);
  assert.match(html, /No ordinary listings are covered only by skill trust/);
  assert.match(html, /Confirm that you trust provider Acme\./);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("rejects mismatched proposal scopes and invalid inputs", () => {
  const badProposals = proposals({
    provider: {
      reviewId: "review-side-by-side",
      scope: "source",
      subjectId: "acme",
      subjectName: "Acme",
    },
  });
  assert.throws(
    () => compareTrustScopesSideBySide(badProposals, []),
    TypeError,
  );
  assert.throws(() => compareTrustScopesSideBySide(null, []), TypeError);
  assert.throws(
    () => compareTrustScopesSideBySide(proposals(), [listing(), listing()]),
    TypeError,
  );
});
