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
  reviewId: "review-merged",
  scope: "source",
  subjectId: selectedSource,
  subjectName: selectedSource,
};

function listing(overrides = {}) {
  return {
    listingId: "listing-a",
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

test("shows current source set and a hypothetical removal without conflating copies and selected-source coverage", () => {
  const bothSites = listing();
  const onlySelected = listing({
    listingId: "listing-b",
    skillId: "github.com/acme/tools:skills/format/SKILL.md",
    skillName: "Format helper",
    path: "skills/format",
    sources: [selectedSource],
  });
  const sameNameOtherFolder = listing({
    listingId: "listing-c",
    skillId: "github.com/other/tools:skills/lint/SKILL.md",
    repo: "github.com/other/tools",
    publisher: { status: "unknown" },
    sources: [selectedSource, "agentskill.sh"],
    scan: "failed",
  });
  const before = structuredClone([
    bothSites,
    onlySelected,
    sameNameOtherFolder,
  ]);

  const result = trustMergedSourceWalkthrough(proposal, [
    bothSites,
    onlySelected,
    sameNameOtherFolder,
  ]);

  assert.deepEqual([bothSites, onlySelected, sameNameOtherFolder], before);
  assert.deepEqual(result.warning, {
    level: "strong",
    text: "Anyone can be listed on skills.sh.",
  });
  assert.equal(result.counts.total, 3);
  assert.equal(result.counts.survivingCopies, 2);
  assert.equal(result.counts.withoutSurvivingCopy, 1);
  assert.equal(result.counts.currentlyCoveredBySelectedSource, 3);
  assert.equal(result.counts.paused, 1);

  assert.deepEqual(result.items[0].currentSources, ["skills.sh", "skillsmp"]);
  assert.deepEqual(result.items[0].sourcesAfterRemoval, ["skillsmp"]);
  assert.equal(result.items[0].survivingCopy, true);
  assert.equal(result.items[0].currentlyCoveredBySelectedSource, true);
  assert.equal(result.items[0].coveredBySelectedSourceAfterRemoval, false);

  assert.deepEqual(result.items[1].sourcesAfterRemoval, []);
  assert.equal(result.items[1].survivingCopy, false);
  assert.equal(result.items[1].currentlyCoveredBySelectedSource, true);
  assert.equal(result.items[1].coveredBySelectedSourceAfterRemoval, false);

  assert.equal(result.items[2].listing.skillName, "Lint helper");
  assert.equal(result.items[2].listing.repo, "github.com/other/tools");
  assert.equal(result.items[2].providerIdentity, "unknown");
  assert.equal(result.items[2].paused, true);

  const view = trustMergedSourceWalkthroughView(proposal, [
    bothSites,
    onlySelected,
    sameNameOtherFolder,
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /hypothetical result after removing the selected source/);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /surviving copy/);
  assert.match(html, /Currently covered by selected source/);
  assert.match(html, /Verified provider/);
  assert.match(html, /Unknown provider/);
  assert.match(html, /Paused/);
  assert.match(html, /No trust has been saved/);
  assert.doesNotMatch(html, /<form\b/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("rejects a selected source that is not represented and preserves empty coverage safely", () => {
  const absent = listing({ sources: ["skillsmp"] });
  const result = trustMergedSourceWalkthrough(proposal, [absent]);
  assert.equal(result.items[0].currentlyCoveredBySelectedSource, false);
  assert.equal(result.items[0].survivingCopy, true);
  assert.equal(result.items[0].coveredBySelectedSourceAfterRemoval, false);
  assert.equal(result.counts.currentlyCoveredBySelectedSource, 0);
  assert.throws(
    () => trustMergedSourceWalkthrough(proposal, [absent, absent]),
    /Duplicate listingId/,
  );
});

test("keeps listings with no source attribution out of the removal count", () => {
  const unattributed = listing({ sources: [] });
  const result = trustMergedSourceWalkthrough(proposal, [unattributed]);

  assert.deepEqual(result.items[0].currentSources, []);
  assert.deepEqual(result.items[0].sourcesAfterRemoval, []);
  assert.equal(result.items[0].survivingCopy, true);
  assert.equal(result.counts.survivingCopies, 1);
  assert.equal(result.counts.withoutSurvivingCopy, 0);

  const html = renderNodes(
    trustMergedSourceWalkthroughView(proposal, [unattributed]).body,
  );
  assert.match(html, /Surviving copy/);
  assert.doesNotMatch(html, /No surviving copy/);
});

test("strips bidi and control characters from listing identities and source labels", () => {
  const selectedWithControls = "sk\u202eillsmp\u2066";
  const unsafeProposal = {
    ...proposal,
    subjectId: selectedWithControls,
    subjectName: selectedWithControls,
  };
  const unsafeListing = listing({
    skillName: "Lint\u202e helper\u2066",
    repo: "github.com/acme\u202etools",
    path: "skills/\u2066lint",
    sources: [selectedWithControls, "other\u200fsource"],
  });

  const view = trustMergedSourceWalkthroughView(unsafeProposal, [
    unsafeListing,
  ]);
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /[\u202e\u2066\u200f]/u);
  assert.doesNotMatch(view.announcement, /[\u202e\u2066\u200f]/u);
  assert.match(html, /Lint helper/);
  assert.match(html, /github\.com\/acmetools/);
  assert.match(html, /skills\/lint/);
  assert.match(html, /skillsmp/);
  assert.match(html, /othersource/);
  assert.match(view.announcement, /skillsmp/);
});
