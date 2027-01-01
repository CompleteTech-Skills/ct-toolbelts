import test from "node:test";
import assert from "node:assert/strict";
import {
  decideByTrust,
  trustWarning,
} from "../packages/core/src/trust-levels.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  previewTrustCoverage,
  trustCoveragePreviewView,
} from "../packages/picker/src/trust-coverage-preview.ts";

const SELECTED_SOURCE = "skills.example";
const OTHER_SOURCE = "other.example";
const SELECTED_PROVIDER_ID = "acme";
const SELECTED_PROVIDER_NAME = "Acme";
const OTHER_PROVIDER_ID = "other-org";
const OTHER_PROVIDER_NAME = "Other Org";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeListing(overrides) {
  const { listingId, ...rest } = overrides;
  return {
    listingId,
    skillId: `github.com/example/${listingId}:skills/${listingId}/SKILL.md`,
    skillName: `Skill ${listingId}`,
    repo: `github.com/example/${listingId}`,
    path: `skills/${listingId}`,
    version: "1.0.0",
    publisher: {
      status: "official",
      providerId: SELECTED_PROVIDER_ID,
      name: SELECTED_PROVIDER_NAME,
    },
    commitOnDefaultBranch: true,
    sources: [SELECTED_SOURCE],
    scan: "passed",
    ...rest,
  };
}

function makeShortlist({ bothOverrides = {} } = {}) {
  return deepFreeze([
    makeListing({
      listingId: "both",
      repo: "github.com/acme/both",
      skillId: "github.com/acme/both:skills/both/SKILL.md",
      publisher: {
        status: "official",
        providerId: SELECTED_PROVIDER_ID,
        name: SELECTED_PROVIDER_NAME,
      },
      commitOnDefaultBranch: true,
      sources: [SELECTED_SOURCE],
      ...bothOverrides,
    }),
    makeListing({
      listingId: "source-only",
      repo: "github.com/other-org/source-only",
      skillId: "github.com/other-org/source-only:skills/source-only/SKILL.md",
      publisher: {
        status: "official",
        providerId: OTHER_PROVIDER_ID,
        name: OTHER_PROVIDER_NAME,
      },
      commitOnDefaultBranch: true,
      sources: [SELECTED_SOURCE],
    }),
    makeListing({
      listingId: "provider-only",
      repo: "github.com/acme/provider-only",
      skillId: "github.com/acme/provider-only:skills/provider-only/SKILL.md",
      publisher: {
        status: "official",
        providerId: SELECTED_PROVIDER_ID,
        name: SELECTED_PROVIDER_NAME,
      },
      commitOnDefaultBranch: true,
      sources: [OTHER_SOURCE],
    }),
    makeListing({
      listingId: "neither",
      repo: "github.com/other-org/neither",
      skillId: "github.com/other-org/neither:skills/neither/SKILL.md",
      publisher: {
        status: "official",
        providerId: OTHER_PROVIDER_ID,
        name: OTHER_PROVIDER_NAME,
      },
      commitOnDefaultBranch: true,
      sources: [OTHER_SOURCE],
    }),
    makeListing({
      listingId: "uncertain-branch",
      repo: "github.com/acme/uncertain-branch",
      skillId:
        "github.com/acme/uncertain-branch:skills/uncertain-branch/SKILL.md",
      publisher: {
        status: "official",
        providerId: SELECTED_PROVIDER_ID,
        name: SELECTED_PROVIDER_NAME,
      },
      commitOnDefaultBranch: false,
      sources: [SELECTED_SOURCE],
    }),
  ]);
}

const sourceProposal = deepFreeze({
  reviewId: "review-source-crossing",
  scope: "source",
  subjectId: SELECTED_SOURCE,
  subjectName: SELECTED_SOURCE,
});

const providerProposal = deepFreeze({
  reviewId: "review-provider-crossing",
  scope: "provider",
  subjectId: SELECTED_PROVIDER_ID,
  subjectName: SELECTED_PROVIDER_NAME,
});

const sourceGrant = deepFreeze({
  valid: true,
  scope: "source",
  scopeId: SELECTED_SOURCE,
  setting: "never-ask",
  operations: ["download", "load"],
});

const providerGrant = deepFreeze({
  valid: true,
  scope: "provider",
  scopeId: SELECTED_PROVIDER_ID,
  setting: "never-ask",
  operations: ["download", "load"],
});

function toTrustedItem(listing, sourceOverride = undefined) {
  const source =
    sourceOverride !== undefined
      ? sourceOverride
      : (listing.sources[0] ?? null);
  return {
    itemId: listing.skillId,
    version: listing.version,
    operation: "load",
    isNewItem: true,
    scan: listing.scan,
    source,
    publisher:
      listing.publisher.status === "official"
        ? { status: "official", providerId: listing.publisher.providerId }
        : { status: listing.publisher.status },
    commitOnDefaultBranch: listing.commitOnDefaultBranch,
  };
}

function idsWhere(preview, predicate) {
  return preview.items
    .filter(predicate)
    .map((entry) => entry.listing.listingId);
}

test("overlapping source and provider selections cover exact distinct identity sets", () => {
  const shortlist = makeShortlist();
  const shortlistBefore = structuredClone(shortlist);
  const sourceProposalBefore = structuredClone(sourceProposal);
  const providerProposalBefore = structuredClone(providerProposal);
  const sourceGrantBefore = structuredClone(sourceGrant);
  const providerGrantBefore = structuredClone(providerGrant);

  const sourcePreview = previewTrustCoverage(sourceProposal, shortlist);
  const providerPreview = previewTrustCoverage(providerProposal, shortlist);

  assert.deepEqual(
    idsWhere(sourcePreview, (entry) => entry.withinScope),
    ["both", "source-only", "uncertain-branch"],
  );
  assert.deepEqual(
    idsWhere(sourcePreview, (entry) => !entry.withinScope),
    ["provider-only", "neither"],
  );
  assert.equal(sourcePreview.counts.total, 5);
  assert.equal(sourcePreview.counts.covered, 3);
  assert.equal(sourcePreview.counts.coveredPaused, 0);
  assert.equal(sourcePreview.counts.outsideScope, 2);
  assert.equal(sourcePreview.counts.lackingSelectedSource, 2);

  assert.deepEqual(
    idsWhere(providerPreview, (entry) => entry.withinScope),
    ["both", "provider-only"],
  );
  assert.deepEqual(
    idsWhere(providerPreview, (entry) => !entry.withinScope),
    ["source-only", "neither", "uncertain-branch"],
  );
  assert.equal(providerPreview.counts.total, 5);
  assert.equal(providerPreview.counts.covered, 2);
  assert.equal(providerPreview.counts.coveredPaused, 0);
  assert.equal(providerPreview.counts.outsideScope, 3);

  const uncertainUnderSource = sourcePreview.items.find(
    (entry) => entry.listing.listingId === "uncertain-branch",
  );
  const uncertainUnderProvider = providerPreview.items.find(
    (entry) => entry.listing.listingId === "uncertain-branch",
  );
  assert.equal(uncertainUnderSource.withinScope, true);
  assert.equal(
    uncertainUnderSource.providerIdentity,
    "official-not-default-branch",
  );
  assert.equal(uncertainUnderProvider.withinScope, false);
  assert.equal(
    uncertainUnderProvider.providerIdentity,
    "official-not-default-branch",
  );
  assert.match(
    uncertainUnderProvider.explanation,
    /not on the default branch/i,
  );

  const sourceDecisions = shortlist.map((listing) => ({
    listingId: listing.listingId,
    outcome:
      decideByTrust(toTrustedItem(listing), [sourceGrant])?.outcome ?? null,
  }));
  const providerDecisions = shortlist.map((listing) => ({
    listingId: listing.listingId,
    outcome:
      decideByTrust(toTrustedItem(listing), [providerGrant])?.outcome ?? null,
  }));

  assert.deepEqual(sourceDecisions, [
    { listingId: "both", outcome: "allowed" },
    { listingId: "source-only", outcome: "allowed" },
    { listingId: "provider-only", outcome: null },
    { listingId: "neither", outcome: null },
    { listingId: "uncertain-branch", outcome: "allowed" },
  ]);
  assert.deepEqual(providerDecisions, [
    { listingId: "both", outcome: "allowed" },
    { listingId: "source-only", outcome: null },
    { listingId: "provider-only", outcome: "allowed" },
    { listingId: "neither", outcome: null },
    { listingId: "uncertain-branch", outcome: null },
  ]);

  assert.deepEqual(shortlist, shortlistBefore);
  assert.deepEqual(sourceProposal, sourceProposalBefore);
  assert.deepEqual(providerProposal, providerProposalBefore);
  assert.deepEqual(sourceGrant, sourceGrantBefore);
  assert.deepEqual(providerGrant, providerGrantBefore);
});

test("source and provider selections show visibly different warnings and remain read-only", () => {
  const shortlist = makeShortlist();
  const sourcePreview = previewTrustCoverage(sourceProposal, shortlist);
  const providerPreview = previewTrustCoverage(providerProposal, shortlist);

  assert.deepEqual(
    sourcePreview.warning,
    trustWarning("source", SELECTED_SOURCE),
  );
  assert.deepEqual(sourcePreview.warning, {
    level: "strong",
    text: `Anyone can be listed on ${SELECTED_SOURCE}.`,
  });
  assert.deepEqual(
    providerPreview.warning,
    trustWarning("provider", SELECTED_PROVIDER_NAME),
  );
  assert.deepEqual(providerPreview.warning, {
    level: "confirm",
    text: `Confirm that you trust provider ${SELECTED_PROVIDER_NAME}.`,
  });
  assert.notEqual(sourcePreview.warning.level, providerPreview.warning.level);
  assert.notEqual(sourcePreview.warning.text, providerPreview.warning.text);

  assert.match(sourcePreview.readOnlyNote, /No trust has been saved/i);
  assert.match(sourcePreview.readOnlyNote, /no providers have been contacted/i);
  assert.match(providerPreview.readOnlyNote, /No trust has been saved/i);
  assert.match(
    providerPreview.readOnlyNote,
    /no providers have been contacted/i,
  );

  const sourceView = trustCoveragePreviewView(sourceProposal, shortlist);
  const providerView = trustCoveragePreviewView(providerProposal, shortlist);
  const sourceHtml = renderNodes(sourceView.body);
  const providerHtml = renderNodes(providerView.body);

  assert.match(
    sourceHtml,
    /<p class="error"><strong>Anyone can be listed on skills\.example\.<\/strong><\/p>/,
  );
  assert.doesNotMatch(sourceHtml, /Confirm that you trust provider Acme\./);
  assert.doesNotMatch(sourceHtml, /<form\b/);

  assert.match(
    providerHtml,
    /<p><strong>Confirm that you trust provider Acme\.<\/strong><\/p>/,
  );
  assert.doesNotMatch(
    providerHtml,
    /Anyone can be listed on skills\.example\./,
  );
  assert.doesNotMatch(providerHtml, /class="error"/);
  assert.doesNotMatch(providerHtml, /<form\b/);

  assert.deepEqual(accessibilityProblems(sourceView), []);
  assert.deepEqual(accessibilityProblems(providerView), []);
});

test("a failed check in the intersection pauses the listing under both selections", () => {
  const shortlist = makeShortlist({ bothOverrides: { scan: "failed" } });
  const shortlistBefore = structuredClone(shortlist);

  const sourcePreview = previewTrustCoverage(sourceProposal, shortlist);
  const providerPreview = previewTrustCoverage(providerProposal, shortlist);

  assert.equal(sourcePreview.counts.covered, 2);
  assert.equal(sourcePreview.counts.coveredPaused, 1);
  assert.equal(providerPreview.counts.covered, 1);
  assert.equal(providerPreview.counts.coveredPaused, 1);

  assert.deepEqual(
    idsWhere(sourcePreview, (entry) => entry.withinScope && !entry.paused),
    ["source-only", "uncertain-branch"],
  );
  assert.deepEqual(
    idsWhere(sourcePreview, (entry) => entry.withinScope && entry.paused),
    ["both"],
  );
  assert.deepEqual(
    idsWhere(providerPreview, (entry) => entry.withinScope && !entry.paused),
    ["provider-only"],
  );
  assert.deepEqual(
    idsWhere(providerPreview, (entry) => entry.withinScope && entry.paused),
    ["both"],
  );

  const bothUnderSource = sourcePreview.items[0];
  const bothUnderProvider = providerPreview.items[0];
  assert.equal(bothUnderSource.decision?.outcome, "paused");
  assert.equal(bothUnderProvider.decision?.outcome, "paused");
  assert.match(
    sourcePreview.pausedNote,
    /failed security scan still pauses any item/i,
  );
  assert.match(
    providerPreview.pausedNote,
    /failed security scan still pauses any item/i,
  );

  const bothListing = shortlist[0];
  for (const grants of [
    [sourceGrant],
    [providerGrant],
    [sourceGrant, providerGrant],
    [],
  ]) {
    assert.equal(
      decideByTrust(toTrustedItem(bothListing), grants)?.outcome,
      "paused",
    );
  }

  assert.deepEqual(shortlist, shortlistBefore);
});

test("losing source attribution while keeping the publisher removes only source coverage", () => {
  const originalShortlist = makeShortlist();
  const originalBefore = structuredClone(originalShortlist);
  const updatedShortlist = makeShortlist({ bothOverrides: { sources: [] } });
  const updatedBefore = structuredClone(updatedShortlist);

  const sourcePreview = previewTrustCoverage(sourceProposal, updatedShortlist);
  const providerPreview = previewTrustCoverage(
    providerProposal,
    updatedShortlist,
  );

  assert.deepEqual(
    idsWhere(sourcePreview, (entry) => entry.withinScope),
    ["source-only", "uncertain-branch"],
  );
  assert.deepEqual(
    idsWhere(sourcePreview, (entry) => !entry.withinScope),
    ["both", "provider-only", "neither"],
  );
  assert.equal(sourcePreview.counts.covered, 2);
  assert.equal(sourcePreview.counts.lackingSelectedSource, 3);

  const bothUnderSource = sourcePreview.items[0];
  assert.equal(bothUnderSource.withinScope, false);
  assert.equal(bothUnderSource.sourceAttribution, "missing-selected");
  assert.deepEqual(bothUnderSource.matchedSources, []);
  assert.equal(bothUnderSource.decision, null);
  assert.match(bothUnderSource.explanation, /No listing source attribution/i);

  assert.deepEqual(
    idsWhere(providerPreview, (entry) => entry.withinScope),
    ["both", "provider-only"],
  );
  assert.equal(providerPreview.counts.covered, 2);

  const bothUnderProvider = providerPreview.items[0];
  assert.equal(bothUnderProvider.withinScope, true);
  assert.equal(bothUnderProvider.sourceAttribution, "none");
  assert.equal(bothUnderProvider.providerIdentity, "verified-official");
  assert.equal(bothUnderProvider.decision?.outcome, "allowed");

  const bothWithoutSource = updatedShortlist[0];
  assert.equal(
    decideByTrust(toTrustedItem(bothWithoutSource, null), [sourceGrant]),
    null,
  );
  assert.equal(
    decideByTrust(toTrustedItem(bothWithoutSource, null), [providerGrant])
      ?.outcome,
    "allowed",
  );

  assert.deepEqual(originalShortlist, originalBefore);
  assert.deepEqual(updatedShortlist, updatedBefore);
});

test("uncertain branch membership blocks provider trust with or without source attribution", () => {
  const shortlist = makeShortlist();
  const uncertain = shortlist.find(
    (listing) => listing.listingId === "uncertain-branch",
  );

  assert.equal(
    decideByTrust(toTrustedItem(uncertain, SELECTED_SOURCE), [providerGrant]),
    null,
  );
  assert.equal(
    decideByTrust(toTrustedItem(uncertain, null), [providerGrant]),
    null,
  );
  assert.equal(
    decideByTrust(toTrustedItem(uncertain, SELECTED_SOURCE), [sourceGrant])
      ?.outcome,
    "allowed",
  );
  assert.equal(
    decideByTrust(toTrustedItem(uncertain, null), [sourceGrant]),
    null,
  );
});
