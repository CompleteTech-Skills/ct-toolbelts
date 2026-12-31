import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  previewTrustCoverage,
  trustCoveragePreviewView,
} from "../packages/picker/src/trust-coverage-preview.ts";
import { trustWarning } from "../packages/core/src/trust-levels.ts";

function freezeListing(listing) {
  return Object.freeze({
    ...listing,
    publisher: Object.freeze({ ...listing.publisher }),
    sources: Object.freeze([...listing.sources]),
  });
}

function freezeProposal(proposal) {
  return Object.freeze({ ...proposal });
}

const SELECTED_PROVIDER_ID = "acme";
const SELECTED_PROVIDER_NAME = "Acme";
const TARGET_SKILL_ID = "github.com/acme/suite:skills/helper/SKILL.md";
const SELECTED_SOURCE = "skills.sh";
const OTHER_SOURCE = "skillsmp";

const providerProposal = freezeProposal({
  reviewId: "review-provider-return",
  scope: "provider",
  subjectId: SELECTED_PROVIDER_ID,
  subjectName: SELECTED_PROVIDER_NAME,
});

const skillProposal = freezeProposal({
  reviewId: "review-skill-return",
  scope: "skill",
  subjectId: TARGET_SKILL_ID,
  subjectName: "Helper",
});

const sourceProposal = freezeProposal({
  reviewId: "review-source-return",
  scope: "source",
  subjectId: SELECTED_SOURCE,
  subjectName: SELECTED_SOURCE,
});

const pausedListing = freezeListing({
  listingId: "paused-item",
  skillId: "github.com/acme/suite:skills/deploy/SKILL.md",
  skillName: "Deploy",
  repo: "github.com/acme/suite",
  path: "skills/deploy",
  version: "1.0.0",
  publisher: {
    status: "official",
    providerId: SELECTED_PROVIDER_ID,
    name: SELECTED_PROVIDER_NAME,
  },
  commitOnDefaultBranch: true,
  sources: [SELECTED_SOURCE],
  scan: "failed",
});

const lookalikeListing = freezeListing({
  listingId: "lookalike-provider",
  skillId: "github.com/acme-mirror/suite:skills/helper/SKILL.md",
  skillName: "Helper",
  repo: "github.com/acme-mirror/suite",
  path: "skills/helper",
  version: "1.0.0",
  publisher: {
    status: "official",
    providerId: "acme-mirror",
    name: SELECTED_PROVIDER_NAME,
  },
  commitOnDefaultBranch: true,
  sources: [OTHER_SOURCE],
  scan: "passed",
});

const stages = Object.freeze([
  Object.freeze({
    name: "unknown",
    publisher: Object.freeze({ status: "unknown" }),
    commitOnDefaultBranch: true,
    expectedIdentity: "unknown",
    providerCovered: false,
    providerExplanation:
      /Provider identity is unknown and kept separate from verified providers\./,
    providerViewSection: "Unknown provider identity",
    unknownCount: 1,
  }),
  Object.freeze({
    name: "unofficial",
    publisher: Object.freeze({ status: "unofficial" }),
    commitOnDefaultBranch: true,
    expectedIdentity: "unofficial",
    providerCovered: false,
    providerExplanation:
      /Publisher is unofficial and not covered by provider trust\./,
    providerViewSection: "Outside proposed scope",
    unknownCount: 0,
  }),
  Object.freeze({
    name: "verified",
    publisher: Object.freeze({
      status: "official",
      providerId: SELECTED_PROVIDER_ID,
      name: SELECTED_PROVIDER_NAME,
    }),
    commitOnDefaultBranch: true,
    expectedIdentity: "verified-official",
    providerCovered: true,
    providerExplanation:
      /Matches verified provider Acme on the default branch\./,
    providerViewSection: "Within proposed scope",
    unknownCount: 0,
  }),
  Object.freeze({
    name: "not-default-branch",
    publisher: Object.freeze({
      status: "official",
      providerId: SELECTED_PROVIDER_ID,
      name: SELECTED_PROVIDER_NAME,
    }),
    commitOnDefaultBranch: false,
    expectedIdentity: "official-not-default-branch",
    providerCovered: false,
    providerExplanation: /Commit is not on the default branch\./,
    providerViewSection: "Outside proposed scope",
    unknownCount: 0,
  }),
  Object.freeze({
    name: "restored-verified",
    publisher: Object.freeze({
      status: "official",
      providerId: SELECTED_PROVIDER_ID,
      name: SELECTED_PROVIDER_NAME,
    }),
    commitOnDefaultBranch: true,
    expectedIdentity: "verified-official",
    providerCovered: true,
    providerExplanation:
      /Matches verified provider Acme on the default branch\./,
    providerViewSection: "Within proposed scope",
    unknownCount: 0,
  }),
]);

function shortlistFor(stage) {
  const candidate = freezeListing({
    listingId: "candidate",
    skillId: TARGET_SKILL_ID,
    skillName: "Helper",
    repo: "github.com/acme/suite",
    path: "skills/helper",
    version: "1.0.0",
    publisher: stage.publisher,
    commitOnDefaultBranch: stage.commitOnDefaultBranch,
    sources: [SELECTED_SOURCE, OTHER_SOURCE],
    scan: "passed",
  });
  return Object.freeze([candidate, pausedListing, lookalikeListing]);
}

function assertFrozenPreview(preview) {
  assert.equal(Object.isFrozen(preview), true);
  assert.equal(Object.isFrozen(preview.proposal), true);
  assert.equal(Object.isFrozen(preview.warning), true);
  assert.equal(Object.isFrozen(preview.items), true);
  assert.equal(Object.isFrozen(preview.counts), true);
  for (const entry of preview.items) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.listing), true);
    assert.equal(Object.isFrozen(entry.listing.publisher), true);
    assert.equal(Object.isFrozen(entry.listing.sources), true);
    assert.equal(Object.isFrozen(entry.matchedSources), true);
    assert.equal(Object.isFrozen(entry.otherSources), true);
    if (entry.decision !== null) {
      assert.equal(Object.isFrozen(entry.decision), true);
    }
  }
}

test("provider preview tracks unknown, unofficial, verified, non-default branch, and restored evidence", () => {
  const expectedWarning = trustWarning(
    providerProposal.scope,
    providerProposal.subjectName,
  );
  const snapshots = [];

  for (const stage of stages) {
    const shortlist = shortlistFor(stage);
    const inputBefore = structuredClone(shortlist);
    const preview = previewTrustCoverage(providerProposal, shortlist);
    const view = trustCoveragePreviewView(providerProposal, shortlist);
    const html = renderNodes(view.body);

    assert.deepEqual(shortlist, inputBefore);
    assertFrozenPreview(preview);
    assert.deepEqual(preview.warning, expectedWarning);
    assert.equal(preview.warning.level, "confirm");
    assert.deepEqual(accessibilityProblems(view), []);
    assert.match(html, /Confirm that you trust provider Acme\./);
    assert.doesNotMatch(html, /<form\b/);
    assert.match(html, /No trust has been saved/);

    const [candidate, paused, lookalike] = preview.items;
    assert.equal(candidate.providerIdentity, stage.expectedIdentity);
    assert.equal(candidate.withinScope, stage.providerCovered);
    assert.equal(candidate.paused, false);
    assert.equal(
      candidate.decision?.outcome ?? null,
      stage.providerCovered ? "allowed" : null,
    );
    assert.equal(candidate.sourceAttribution, "multiple");
    assert.deepEqual(
      candidate.matchedSources,
      stage.providerCovered ? [SELECTED_SOURCE, OTHER_SOURCE] : [],
    );
    assert.deepEqual(
      candidate.otherSources,
      stage.providerCovered ? [] : [SELECTED_SOURCE, OTHER_SOURCE],
    );
    assert.match(candidate.explanation, stage.providerExplanation);
    assert.match(
      candidate.explanation,
      /Multiple source attributions \(skills\.sh, skillsmp\)\./,
    );

    assert.equal(paused.withinScope, true);
    assert.equal(paused.paused, true);
    assert.equal(paused.decision?.outcome, "paused");
    assert.equal(paused.decision?.requiresHumanApproval, true);
    assert.equal(paused.sourceAttribution, "single");
    assert.match(
      paused.explanation,
      /Matches verified provider Acme on the default branch\./,
    );
    assert.match(
      paused.explanation,
      /Paused by a failed security scan; coverage alone cannot clear a paused item\./,
    );

    assert.equal(lookalike.withinScope, false);
    assert.equal(lookalike.paused, false);
    assert.equal(lookalike.decision, null);
    assert.equal(lookalike.providerIdentity, "verified-official");
    assert.equal(lookalike.sourceAttribution, "single");
    assert.match(
      lookalike.explanation,
      /Published by a different verified provider\./,
    );

    assert.deepEqual(preview.counts, {
      total: 3,
      covered: stage.providerCovered ? 1 : 0,
      coveredPaused: 1,
      outsideScope: stage.providerCovered ? 1 : 2,
      outsideScopePaused: 0,
      multipleSources: 1,
      lackingSelectedSource: 0,
      unknownProvider: stage.unknownCount,
    });

    assert.match(
      html,
      new RegExp(
        `aria-label="${stage.providerViewSection}"[\\s\\S]*?github\\.com/acme/suite / skills/helper`,
      ),
    );
    assert.match(
      html,
      /aria-label="Within scope, but paused"[\s\S]*?github\.com\/acme\/suite \/ skills\/deploy/,
    );
    assert.match(
      html,
      /aria-label="Outside proposed scope"[\s\S]*?github\.com\/acme-mirror\/suite \/ skills\/helper/,
    );

    snapshots.push({
      stage: stage.name,
      preview,
      previewCopy: structuredClone(preview),
      view,
      html,
      announcement: view.announcement,
    });
  }

  for (const snap of snapshots) {
    assert.deepEqual(snap.preview, snap.previewCopy);
    assert.equal(renderNodes(snap.view.body), snap.html);
    assert.equal(snap.view.announcement, snap.announcement);
  }
});

test("skill and source proposals stay stable in coverage across the same publisher changes", () => {
  const skillWarning = trustWarning(
    skillProposal.scope,
    skillProposal.subjectName,
  );
  const sourceWarning = trustWarning(
    sourceProposal.scope,
    sourceProposal.subjectName,
  );
  const saved = [];

  for (const stage of stages) {
    const shortlist = shortlistFor(stage);
    const inputBefore = structuredClone(shortlist);

    const skillPreview = previewTrustCoverage(skillProposal, shortlist);
    const skillView = trustCoveragePreviewView(skillProposal, shortlist);
    const skillHtml = renderNodes(skillView.body);

    const sourcePreview = previewTrustCoverage(sourceProposal, shortlist);
    const sourceView = trustCoveragePreviewView(sourceProposal, shortlist);
    const sourceHtml = renderNodes(sourceView.body);

    assert.deepEqual(shortlist, inputBefore);
    assertFrozenPreview(skillPreview);
    assertFrozenPreview(sourcePreview);
    assert.deepEqual(accessibilityProblems(skillView), []);
    assert.deepEqual(accessibilityProblems(sourceView), []);

    assert.deepEqual(skillPreview.warning, skillWarning);
    assert.equal(skillPreview.warning.level, "none");
    assert.match(skillHtml, /Skill trust has no extra scope warning\./);

    const [skillCandidate, skillPaused, skillLookalike] = skillPreview.items;
    assert.equal(skillCandidate.withinScope, true);
    assert.equal(skillCandidate.paused, false);
    assert.equal(skillCandidate.decision?.outcome, "allowed");
    assert.equal(skillCandidate.providerIdentity, stage.expectedIdentity);
    assert.equal(skillCandidate.sourceAttribution, "multiple");
    assert.match(
      skillCandidate.explanation,
      /Matches the exact selected skill\./,
    );
    if (stage.name === "unknown") {
      assert.match(
        skillCandidate.explanation,
        /Provider identity is unknown\./,
      );
    } else {
      assert.doesNotMatch(
        skillCandidate.explanation,
        /Provider identity is unknown\./,
      );
    }

    assert.equal(skillPaused.withinScope, false);
    assert.equal(skillPaused.paused, true);
    assert.equal(skillPaused.decision?.outcome, "paused");
    assert.equal(skillPaused.decision?.requiresHumanApproval, true);
    assert.match(
      skillPaused.explanation,
      /Different skill identity from the selected skill\./,
    );
    assert.match(
      skillPaused.explanation,
      /Paused by a failed security scan; coverage alone cannot clear a paused item\./,
    );

    assert.equal(skillLookalike.withinScope, false);
    assert.equal(skillLookalike.paused, false);
    assert.equal(skillLookalike.decision, null);
    assert.equal(skillLookalike.sourceAttribution, "single");
    assert.match(
      skillLookalike.explanation,
      /Different skill identity from the selected skill\./,
    );

    assert.deepEqual(skillPreview.counts, {
      total: 3,
      covered: 1,
      coveredPaused: 0,
      outsideScope: 1,
      outsideScopePaused: 1,
      multipleSources: 1,
      lackingSelectedSource: 0,
      unknownProvider: stage.unknownCount,
    });

    assert.deepEqual(sourcePreview.warning, sourceWarning);
    assert.equal(sourcePreview.warning.level, "strong");
    assert.match(sourceHtml, /Anyone can be listed on skills\.sh\./);

    const [sourceCandidate, sourcePaused, sourceLookalike] =
      sourcePreview.items;
    assert.equal(sourceCandidate.withinScope, true);
    assert.equal(sourceCandidate.paused, false);
    assert.equal(sourceCandidate.decision?.outcome, "allowed");
    assert.equal(sourceCandidate.providerIdentity, stage.expectedIdentity);
    assert.equal(sourceCandidate.sourceAttribution, "multiple-with-selected");
    assert.deepEqual(sourceCandidate.matchedSources, [SELECTED_SOURCE]);
    assert.deepEqual(sourceCandidate.otherSources, [OTHER_SOURCE]);
    assert.match(
      sourceCandidate.explanation,
      /Attributed to selected source skills\.sh\./,
    );
    assert.match(
      sourceCandidate.explanation,
      /Multiple source attributions \(skills\.sh, skillsmp\); includes selected source\./,
    );
    if (stage.name === "unknown") {
      assert.match(
        sourceCandidate.explanation,
        /Provider identity is unknown\./,
      );
    } else {
      assert.doesNotMatch(
        sourceCandidate.explanation,
        /Provider identity is unknown\./,
      );
    }

    assert.equal(sourcePaused.withinScope, true);
    assert.equal(sourcePaused.paused, true);
    assert.equal(sourcePaused.decision?.outcome, "paused");
    assert.equal(sourcePaused.decision?.requiresHumanApproval, true);
    assert.equal(sourcePaused.sourceAttribution, "single-selected");
    assert.match(
      sourcePaused.explanation,
      /Attributed to selected source skills\.sh\./,
    );
    assert.match(
      sourcePaused.explanation,
      /Paused by a failed security scan; coverage alone cannot clear a paused item\./,
    );

    assert.equal(sourceLookalike.withinScope, false);
    assert.equal(sourceLookalike.paused, false);
    assert.equal(sourceLookalike.decision, null);
    assert.equal(sourceLookalike.sourceAttribution, "missing-selected");
    assert.deepEqual(sourceLookalike.matchedSources, []);
    assert.deepEqual(sourceLookalike.otherSources, [OTHER_SOURCE]);
    assert.match(
      sourceLookalike.explanation,
      /Lacks the selected source skills\.sh\./,
    );
    assert.match(sourceLookalike.explanation, /Listed only on skillsmp\./);

    assert.deepEqual(sourcePreview.counts, {
      total: 3,
      covered: 1,
      coveredPaused: 1,
      outsideScope: 1,
      outsideScopePaused: 0,
      multipleSources: 1,
      lackingSelectedSource: 1,
      unknownProvider: stage.unknownCount,
    });

    saved.push({
      skillPreview,
      skillPreviewCopy: structuredClone(skillPreview),
      skillView,
      skillHtml,
      sourcePreview,
      sourcePreviewCopy: structuredClone(sourcePreview),
      sourceView,
      sourceHtml,
    });
  }

  for (const snap of saved) {
    assert.deepEqual(snap.skillPreview, snap.skillPreviewCopy);
    assert.equal(renderNodes(snap.skillView.body), snap.skillHtml);
    assert.deepEqual(snap.sourcePreview, snap.sourcePreviewCopy);
    assert.equal(renderNodes(snap.sourceView.body), snap.sourceHtml);
  }
});
