import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  trustMergedSourceWalkthrough,
  trustMergedSourceWalkthroughView,
} from "../packages/picker/src/trust-merged-source-walkthrough.ts";

const selectedSource = "skills.sh";
const proposal = {
  reviewId: "review-unattributed-survivors",
  scope: "source",
  subjectId: selectedSource,
  subjectName: selectedSource,
};

function listing(overrides = {}) {
  return {
    listingId: "listing-default",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint",
    version: "1.0.0",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    commitOnDefaultBranch: true,
    sources: [selectedSource, "skillsmp"],
    scan: "passed",
    ...overrides,
  };
}

test("separates confirmed alternatives, sole-source losses, and unattributed rows in counts, view, and announcement", () => {
  const mergedRemaining = listing({
    listingId: "listing-merged",
    skillId: "github.com/acme/tools:skills/merged/SKILL.md",
    skillName: "Merged skill",
    path: "skills/merged",
    sources: [selectedSource, "skillsmp"],
  });
  const unrelatedSole = listing({
    listingId: "listing-unrelated",
    skillId: "github.com/acme/tools:skills/unrelated/SKILL.md",
    skillName: "Unrelated sole skill",
    path: "skills/unrelated",
    sources: ["agentskill.sh"],
  });
  const soleSelectedLoss = listing({
    listingId: "listing-loss",
    skillId: "github.com/acme/tools:skills/loss/SKILL.md",
    skillName: "Selected only skill",
    path: "skills/loss",
    sources: [selectedSource],
    scan: "failed",
  });
  const emptySources = listing({
    listingId: "listing-empty",
    skillId: "github.com/acme/tools:skills/empty/SKILL.md",
    skillName: "Unattributed skill",
    path: "skills/empty",
    sources: [],
    publisher: { status: "unknown" },
  });

  const input = [
    mergedRemaining,
    unrelatedSole,
    soleSelectedLoss,
    emptySources,
  ];
  const snapshot = structuredClone(input);

  const result = trustMergedSourceWalkthrough(proposal, input);

  assert.deepEqual(input, snapshot);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.counts), true);
  assert.equal(Object.isFrozen(result.outcomeCounts), true);

  // Compatibility counts stay intact for callers
  assert.equal(result.counts.total, 4);
  assert.equal(result.counts.survivingCopies, 3);
  assert.equal(result.counts.withoutSurvivingCopy, 1);
  assert.equal(result.counts.currentlyCoveredBySelectedSource, 2);
  assert.equal(result.counts.paused, 1);
  assert.equal(result.counts.unknownProvider, 1);

  // Specific breakdown separates confirmed alternatives from unattributed rows
  assert.deepEqual(result.outcomeCounts, {
    confirmedAlternatives: 2,
    soleSourceLosses: 1,
    unattributed: 1,
  });

  assert.equal(result.items[0].survivalStatus, "confirmed-alternative");
  assert.equal(result.items[0].survivingCopy, true);
  assert.deepEqual(result.items[0].sourcesAfterRemoval, ["skillsmp"]);
  assert.equal(result.items[0].currentlyCoveredBySelectedSource, true);
  assert.equal(result.items[0].coveredBySelectedSourceAfterRemoval, false);

  assert.equal(result.items[1].survivalStatus, "confirmed-alternative");
  assert.equal(result.items[1].survivingCopy, true);
  assert.deepEqual(result.items[1].sourcesAfterRemoval, ["agentskill.sh"]);
  assert.equal(result.items[1].currentlyCoveredBySelectedSource, false);

  assert.equal(result.items[2].survivalStatus, "sole-source-loss");
  assert.equal(result.items[2].survivingCopy, false);
  assert.deepEqual(result.items[2].sourcesAfterRemoval, []);
  assert.equal(result.items[2].paused, true);

  assert.equal(result.items[3].survivalStatus, "unattributed");
  assert.equal(result.items[3].survivingCopy, true);
  assert.deepEqual(result.items[3].currentSources, []);
  assert.deepEqual(result.items[3].sourcesAfterRemoval, []);
  assert.equal(result.items[3].providerIdentity, "unknown");

  const view = trustMergedSourceWalkthroughView(proposal, input);
  const html = renderNodes(view.body);

  // Announcement includes the three distinct outcome counts
  assert.match(
    view.announcement,
    /2 confirmed alternatives, 1 sole-source loss, 1 unattributed \(unknown\)/,
  );
  assert.match(view.announcement, /No trust has been saved\./);

  // Visible totals show the breakdown and label compatibility totals separately
  assert.match(html, /Removal outcome breakdown/);
  assert.match(html, /Confirmed alternative sources: 2/);
  assert.match(html, /Sole-source losses: 1/);
  assert.match(html, /Unattributed \(unknown outcome\): 1/);
  assert.match(
    html,
    /Compatibility totals: 3 surviving copies \(includes unattributed rows\), 1 without surviving copy\./,
  );

  // Strong warning, paused note, and paused badge stay visible
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /A failed security scan still pauses any item\./);
  assert.match(html, /Paused/);

  // Item badges and explanations distinguish outcomes
  assert.match(html, /Confirmed alternative source/);
  assert.match(html, /Sole-source loss/);
  assert.match(html, /Unattributed \(unknown outcome\)/);
  assert.match(html, /cannot be treated as a verified alternative/);

  // Read-only and accessible
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("handles an empty source list as unattributed without reporting a confirmed alternative", () => {
  const unattributed = listing({
    listingId: "listing-only-empty",
    sources: [],
  });
  const result = trustMergedSourceWalkthrough(proposal, [unattributed]);

  assert.equal(result.items[0].survivalStatus, "unattributed");
  assert.equal(result.items[0].survivingCopy, true);
  assert.deepEqual(result.outcomeCounts, {
    confirmedAlternatives: 0,
    soleSourceLosses: 0,
    unattributed: 1,
  });
  assert.equal(result.counts.survivingCopies, 1);
  assert.equal(result.counts.withoutSurvivingCopy, 0);

  const view = trustMergedSourceWalkthroughView(proposal, [unattributed]);
  const html = renderNodes(view.body);
  assert.match(
    view.announcement,
    /0 confirmed alternatives, 0 sole-source losses, 1 unattributed \(unknown\)/,
  );
  assert.match(html, /Confirmed alternative sources: 0/);
  assert.match(html, /Unattributed \(unknown outcome\): 1/);
  assert.match(html, /Surviving copy/);
  assert.doesNotMatch(html, /No surviving copy/);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
});

test("rejects a repeated selected source in a single listing", () => {
  const repeated = listing({
    listingId: "listing-repeated-source",
    sources: [selectedSource, selectedSource],
  });
  assert.throws(
    () => trustMergedSourceWalkthrough(proposal, [repeated]),
    /distinct non-empty strings/,
  );
});

test("handles an unrelated sole source as a confirmed alternative not covered by the selected source", () => {
  const unrelated = listing({
    listingId: "listing-unrelated-only",
    sources: ["skillsmp"],
  });
  const result = trustMergedSourceWalkthrough(proposal, [unrelated]);

  assert.equal(result.items[0].survivalStatus, "confirmed-alternative");
  assert.equal(result.items[0].survivingCopy, true);
  assert.equal(result.items[0].currentlyCoveredBySelectedSource, false);
  assert.equal(result.items[0].coveredBySelectedSourceAfterRemoval, false);
  assert.deepEqual(result.outcomeCounts, {
    confirmedAlternatives: 1,
    soleSourceLosses: 0,
    unattributed: 0,
  });

  const view = trustMergedSourceWalkthroughView(proposal, [unrelated]);
  assert.match(
    view.announcement,
    /1 confirmed alternative, 0 sole-source losses, 0 unattributed \(unknown\)/,
  );
  assert.match(renderNodes(view.body), /Anyone can be listed on skills\.sh\./);
});

test("handles a paused merged listing with a remaining source while keeping warning and paused status visible", () => {
  const pausedMerged = listing({
    listingId: "listing-paused-merged",
    sources: [selectedSource, "agentskill.sh"],
    scan: "failed",
  });
  const result = trustMergedSourceWalkthrough(proposal, [pausedMerged]);

  assert.equal(result.items[0].survivalStatus, "confirmed-alternative");
  assert.equal(result.items[0].paused, true);
  assert.equal(result.counts.paused, 1);
  assert.deepEqual(result.outcomeCounts, {
    confirmedAlternatives: 1,
    soleSourceLosses: 0,
    unattributed: 0,
  });

  const view = trustMergedSourceWalkthroughView(proposal, [pausedMerged]);
  const html = renderNodes(view.body);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /Paused/);
  assert.match(html, /A failed security scan still pauses any item\./);
  assert.match(html, /Confirmed alternative source/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("rejects non-source proposals without side effects", () => {
  assert.throws(
    () =>
      trustMergedSourceWalkthrough({ ...proposal, scope: "provider" }, [
        listing(),
      ]),
    /valid source proposal/,
  );
});
